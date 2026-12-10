using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

// The process performs the requested operation once. Capture last-error on the
// calling thread before formatting the message or doing any other file I/O.
internal static class WindowsFileOps {
    private const int FileNotFound = 2, PathNotFound = 3, AccessDenied = 5, NoMoreFiles = 18;
    private const uint InvalidAttributes = 0xffffffff, ReplaceExisting = 1;
    private const uint ReadAttributes = 0x80, ShareReadWrite = 3, OpenExisting = 3;
    private const uint BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool MoveFileExW(string source, string destination, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool DeleteFileW(string file);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool RemoveDirectoryW(string directory);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFileAttributesW(string file);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool SetFileAttributesW(string file, FileAttributes attributes);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string file, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);

    // WIN32_FIND_DATAW, including the fixed-length name buffers from the SDK.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct FindData {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        public uint SizeHigh, SizeLow, Reserved0, Reserved1;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string AlternateName;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindFirstFileW(string pattern, out FindData data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool FindNextFileW(IntPtr search, out FindData data);
    [DllImport("kernel32.dll")]
    private static extern bool FindClose(IntPtr search);

    private sealed class Failure : Win32Exception {
        internal readonly string Api, Syscall, SourcePath;
        internal Failure(int code, string api, string syscall, string path) : base(code) {
            Api = api; Syscall = syscall; SourcePath = path;
        }
    }

    private static bool Missing(int code) { return code == FileNotFound || code == PathNotFound; }

    private static void RemoveChildren(string directory, bool force) {
        FindData data;
        IntPtr search = FindFirstFileW(Path.Combine(directory, "*"), out data);
        if (search == new IntPtr(-1)) {
            int code = Marshal.GetLastWin32Error();
            if (code == FileNotFound) return; // The wildcard matched no entries.
            throw new Failure(code, "FindFirstFileW", "readdir", directory);
        }
        try {
            do {
                if (data.Name != "." && data.Name != "..") Remove(Path.Combine(directory, data.Name), true, force);
            } while (FindNextFileW(search, out data));
            int code = Marshal.GetLastWin32Error();
            if (code != NoMoreFiles) throw new Failure(code, "FindNextFileW", "readdir", directory);
        } finally { FindClose(search); }
    }

    private static void Remove(string path, bool recursive, bool force) {
        uint raw = GetFileAttributesW(path);
        if (raw == InvalidAttributes) {
            int code = Marshal.GetLastWin32Error();
            if (force && Missing(code)) return;
            throw new Failure(code, "GetFileAttributesW", "lstat", path);
        }
        FileAttributes attributes = (FileAttributes)raw;
        bool directory = attributes.HasFlag(FileAttributes.Directory);
        bool link = attributes.HasFlag(FileAttributes.ReparsePoint);
        if (recursive && directory && !link) {
            // Pin this directory while enumerating descendants. Never traverse a
            // junction or symlink (including one swapped in before opening it).
            using (SafeFileHandle handle = CreateFileW(path, ReadAttributes, ShareReadWrite, IntPtr.Zero,
                    OpenExisting, BackupSemantics | OpenReparsePoint, IntPtr.Zero)) {
                if (handle.IsInvalid) {
                    int code = Marshal.GetLastWin32Error();
                    if (force && Missing(code)) return;
                    throw new Failure(code, "CreateFileW", "opendir", path);
                }
                raw = GetFileAttributesW(path);
                if (raw == InvalidAttributes) throw new Failure(Marshal.GetLastWin32Error(), "GetFileAttributesW", "lstat", path);
                attributes = (FileAttributes)raw;
                link = attributes.HasFlag(FileAttributes.ReparsePoint);
                if (!link) RemoveChildren(path, force);
            }
        }
        // A non-recursive file removal must never remove an ordinary directory.
        bool removeDir = directory && (recursive || link);
        string api = removeDir ? "RemoveDirectoryW" : "DeleteFileW";
        string syscall = removeDir ? "rmdir" : "unlink";
        if (removeDir ? RemoveDirectoryW(path) : DeleteFileW(path)) return;
        int failure = Marshal.GetLastWin32Error();
        if (failure == AccessDenied && !link && attributes.HasFlag(FileAttributes.ReadOnly) && (!directory || recursive)) {
            if (!SetFileAttributesW(path, attributes & ~FileAttributes.ReadOnly))
                throw new Failure(Marshal.GetLastWin32Error(), "SetFileAttributesW", "chmod", path);
            if (removeDir ? RemoveDirectoryW(path) : DeleteFileW(path)) return;
            failure = Marshal.GetLastWin32Error();
        }
        if (!force || !Missing(failure)) throw new Failure(failure, api, syscall, path);
    }

    private static int Main(string[] args) {
        AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
        AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
        Console.OutputEncoding = new UTF8Encoding(false);
        string operation = args[0], source = args[1], dest = null;
        try {
            if (operation == "delete") Remove(source, bool.Parse(args[2]), bool.Parse(args[3]));
            else if (operation == "rename" || operation == "move") {
                dest = args[2];
                if (!MoveFileExW(source, dest, ReplaceExisting))
                    throw new Failure(Marshal.GetLastWin32Error(), "MoveFileExW", "rename", source);
            } else return 2;
            return 0;
        } catch (Failure e) {
            Console.Out.WriteLine(new JavaScriptSerializer().Serialize(new {
                operation, syscall = e.Syscall, path = e.SourcePath, dest, win32Api = e.Api,
                win32Code = e.NativeErrorCode, win32Message = e.Message
            }));
            return 1;
        }
    }
}
