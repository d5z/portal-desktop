# Native Windows UI Automation bridge. One JSON request and response per line.
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$ErrorActionPreference = 'Stop'
$script:observations = [ordered]@{}
$script:available = $false
$script:captureAvailable = $false
try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
} catch {
    $script:available = $false
}

try {
    Add-Type -AssemblyName System.Drawing
    Add-Type -ReferencedAssemblies @('System.Drawing', [System.Windows.Automation.AutomationElement].Assembly.Location, [System.Windows.Automation.AutomationIdentifier].Assembly.Location) -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class PortalWindow {
    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
    public static void InitializeAutomation() {
        System.Windows.Automation.ClientSettings.RegisterClientSideProviders(new System.Windows.Automation.ClientSideProviderDescription[0]);
    }
    public static string NormalizeHotkey(string value) {
        if (value==null) return "";
        var parts=value.Split('+');
        for (int index=0; index<parts.Length; index++) {
            parts[index]=parts[index].Trim().ToLowerInvariant();
            if (parts[index]=="control" || parts[index]=="cmdorctrl" || parts[index]=="commandorcontrol" || parts[index]=="commandorctrl") parts[index]="ctrl";
        }
        return String.Join("+",parts);
    }
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct GuiThread { public int Size, Flags; public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret; public Rect CaretRect; }
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr destination, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr window, ref Point point);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GuiThread info);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int length);
    delegate bool WindowCallback(IntPtr window, IntPtr context);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr context);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int length, out int needed);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);

    public static int Integrity(int pid) {
        var process=OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (process==IntPtr.Zero) return -1;
        IntPtr token=IntPtr.Zero, data=IntPtr.Zero;
        try {
            int size;
            if (!OpenProcessToken(process, 8, out token)) return -1;
            GetTokenInformation(token, 25, IntPtr.Zero, 0, out size); // TokenIntegrityLevel
            if (size<=0) return -1;
            data=Marshal.AllocHGlobal(size);
            if (!GetTokenInformation(token,25,data,size,out size)) return -1;
            var sid=Marshal.ReadIntPtr(data);
            int count=Marshal.ReadByte(GetSidSubAuthorityCount(sid));
            return count==0 ? -1 : Marshal.ReadInt32(GetSidSubAuthority(sid,(uint)(count-1)));
        } finally {
            if (data!=IntPtr.Zero) Marshal.FreeHGlobal(data);
            if (token!=IntPtr.Zero) CloseHandle(token);
            CloseHandle(process);
        }
    }

    public static int ProcessId(IntPtr handle) {
        uint pid;
        return GetWindowThreadProcessId(handle,out pid)==0 ? 0 : (int)pid;
    }

    [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, Width, Height, Columns, Rows, Attribute, Flags;
        public short Show, ReservedSize;
        public IntPtr ReservedData, Input, Output, Error;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {
        public IntPtr Process, Thread;
        public int Id, ThreadId;
    }
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool CreateProcess(string path, StringBuilder command, IntPtr processSecurity,
        IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string directory,
        ref StartupInfo startup, out ProcessInfo result);

    // Request SW_SHOWNOACTIVATE for a normal background launch. Application
    // code may still take focus, so the reply measures actual foreground state.
    public static int Start(string path, bool activate) {
        var startup=new StartupInfo { Size=Marshal.SizeOf(typeof(StartupInfo)), Flags=1,
                                      Show=(short)(activate ? 1 : 4) };
        ProcessInfo child;
        if (!CreateProcess(path,new StringBuilder("\""+path+"\""),IntPtr.Zero,IntPtr.Zero,false,0,
                           IntPtr.Zero,Path.GetDirectoryName(path),ref startup,out child))
            throw new InvalidOperationException("app_launch_failed|Windows could not start the signed application.");
        CloseHandle(child.Thread);
        CloseHandle(child.Process);
        return child.Id;
    }

    // Enumerate top-level windows without calling UI Automation on unrelated
    // or hung apps. A file picker can be hosted by another process.
    public sealed class WindowInfo {
        public long Id, OwnerId;
        public int Pid, OwnerPid;
        public bool Minimized, Enabled, Dialog, Hidden;
        public string Title;
        public Rect Frame;
    }
    public static WindowInfo Describe(IntPtr handle, bool discovery = false) {
        bool hidden = !IsWindowVisible(handle);
        if ((hidden && !discovery) || GetAncestor(handle,2)!=handle) return null;
        // Discovery only: a tray app can retain its main window without a
        // taskbar entry. Exclude owned popups, tools and untitled helpers.
        const int mainStyle = 0x00C00000 | 0x00080000 | 0x00020000; // caption, system menu, minimize box
        if (hidden && ((GetWindowLong(handle,-16) & mainStyle)!=mainStyle ||
            (GetWindowLong(handle,-20) & 0x80)!=0 || GetWindow(handle,4)!=IntPtr.Zero)) return null;
        string kind=ControlClass(handle);
        if (kind=="tooltips_class32" || kind=="#32768" || kind=="SysShadow") return null;
        int cloaked;
        if (DwmGetWindowAttribute(handle,14,out cloaked,4)==0 && cloaked!=0) return null;
        Rect rect;
        if (!GetWindowRect(handle,out rect) || rect.Right<=rect.Left || rect.Bottom<=rect.Top) return null;
        var title=new StringBuilder(1024);
        GetWindowText(handle,title,title.Capacity);
        IntPtr owner=GetWindow(handle,4); // GW_OWNER
        // Apply the same notification filter to discovery and observation.
        if (title.Length==0 && owner==IntPtr.Zero &&
            (hidden || (GetWindowLong(handle,-16) & mainStyle)!=mainStyle)) return null;
        return new WindowInfo {
            Id=handle.ToInt64(), Pid=ProcessId(handle), Title=title.ToString(), Frame=rect,
            OwnerId=owner.ToInt64(), OwnerPid=ProcessId(owner), Minimized=IsIconic(handle),
            Enabled=IsWindowEnabled(handle), Dialog=owner!=IntPtr.Zero && kind=="#32770", Hidden=hidden
        };
    }
    public static WindowInfo[] Windows(bool discovery = false) {
        var result=new List<WindowInfo>();
        EnumWindows((handle,unused) => {
            var info=Describe(handle, discovery);
            if (info!=null && info.Pid>0) result.Add(info);
            return true;
        },IntPtr.Zero);
        return result.ToArray();
    }
    public static void CheckResponsive(IntPtr window) {
        // WM_NULL with SMTO_ABORTIFHUNG before UIA, activation or capture.
        IntPtr answer;
        if (SendMessageTimeout(window,0,IntPtr.Zero,IntPtr.Zero,2,5000,out answer)==IntPtr.Zero &&
            (Marshal.GetLastWin32Error()==1460 || IsHungAppWindow(window)))
            throw new InvalidOperationException("window_not_responding|The selected window is not responding.");
    }

    public static void UsePhysicalPixels() { try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {} }
    public static Rect Bounds(IntPtr window, int pid) {
        uint owner; Rect bounds;
        if (!IsWindow(window) || !IsWindowVisible(window) || IsIconic(window) || GetWindowThreadProcessId(window, out owner) == 0 || owner != pid ||
            GetAncestor(window, 2) != window || !GetWindowRect(window, out bounds) || bounds.Right <= bounds.Left || bounds.Bottom <= bounds.Top)
            throw new InvalidOperationException("target_changed|The selected window is unavailable.");
        return bounds;
    }
    static void Message(IntPtr window, uint message, IntPtr argument, IntPtr position) {
        IntPtr answer;
        if (SendMessageTimeout(window, message, argument, position, 2, 1000, out answer) == IntPtr.Zero)
            throw new InvalidOperationException("action_unconfirmed|The target did not acknowledge the window message. Observe before retrying.");
    }
    public static bool IsForeground(IntPtr window) { return GetForegroundWindow() == window; }
    public static bool TryForeground(IntPtr window, int pid, bool restore) {
        var info=Describe(window);
        if (info==null || info.Pid!=pid || !info.Enabled)
            throw new InvalidOperationException("target_changed|Check computer.windows for an enabled window or owned dialog.");
        if (restore && info.Minimized) {
            ShowWindowAsync(window,9); // SW_RESTORE, never unmaximize
            for (int i=0; i<20 && IsIconic(window); ++i) System.Threading.Thread.Sleep(25);
        }
        Bounds(window, pid);
        if (!IsForeground(window)) SetForegroundWindow(window);
        for (int i=0; i<10 && !IsForeground(window); ++i) System.Threading.Thread.Sleep(25);
        return IsForeground(window);
    }
    public static IntPtr FocusedControl(IntPtr root, int pid) {
        Bounds(root, pid);
        uint owner;
        var thread = GetWindowThreadProcessId(root, out owner);
        var info = new GuiThread { Size = Marshal.SizeOf(typeof(GuiThread)) };
        if (!GetGUIThreadInfo(thread, ref info) || info.Focus == IntPtr.Zero || GetAncestor(info.Focus, 2) != root ||
            GetWindowThreadProcessId(info.Focus, out owner) == 0 || owner != pid)
            throw new InvalidOperationException("focus_changed|Keyboard focus is outside the selected window.");
        return info.Focus;
    }
    public static IntPtr Focus(IntPtr root, int pid) {
        if (!IsForeground(root)) throw new InvalidOperationException("focus_changed|The selected window is not foreground.");
        return FocusedControl(root,pid);
    }
    public static bool IsControlClass(string name, string kind) {
        if (name==null) return false;
        if (name.StartsWith("WindowsForms",StringComparison.OrdinalIgnoreCase)) {
            int separator=name.IndexOf('.');
            if (separator<0) return false;
            name=name.Substring(separator+1).Split('.')[0];
        }
        if (kind=="Edit") return name.Equals("Edit",StringComparison.OrdinalIgnoreCase) || name.StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase);
        return name.Equals(kind,StringComparison.OrdinalIgnoreCase);
    }
    static string ControlClass(IntPtr target) { var name=new StringBuilder(256); GetClassName(target,name,name.Capacity); return name.ToString(); }
    static void CheckControl(IntPtr root, int pid, IntPtr target) {
        Bounds(root,pid); uint owner;
        if (!IsWindow(target) || !IsWindowEnabled(target) || GetAncestor(target,2)!=root || GetWindowThreadProcessId(target,out owner)==0 || owner!=pid)
            throw new InvalidOperationException("target_changed|The native control is not enabled in the selected window.");
    }
    static long ControlMessage(IntPtr root,int pid,IntPtr target,uint message,IntPtr argument,IntPtr data) {
        CheckControl(root,pid,target); IntPtr result;
        if (SendMessageTimeout(target,message,argument,data,2,1000,out result)==IntPtr.Zero)
            throw new InvalidOperationException("action_unconfirmed|The native control did not answer. Observe before retrying.");
        return result.ToInt64();
    }
    static void CheckEdit(IntPtr root,int pid,IntPtr target,bool write) {
        CheckControl(root,pid,target);
        if (!IsControlClass(ControlClass(target),"Edit")) throw new InvalidOperationException("unsupported_capability|This is not a native edit control.");
        int style=GetWindowLong(target,-16);
        if ((style&0x20)!=0) throw new InvalidOperationException("permission_denied|Password controls cannot be read or operated.");
        if (write && (style&0x800)!=0) throw new InvalidOperationException("unsupported_capability|The text field is read-only.");
    }
    public static string ReadEdit(IntPtr root,int pid,IntPtr target) {
        CheckEdit(root,pid,target,false);
        long length=ControlMessage(root,pid,target,0xE,IntPtr.Zero,IntPtr.Zero);
        if (length<0 || length>262144) throw new InvalidOperationException("unsupported_capability|The text field exceeds the native editing limit.");
        var memory=Marshal.AllocHGlobal(((int)length+1)*2);
        try {
            Marshal.WriteInt16(memory,0);
            ControlMessage(root,pid,target,0xD,new IntPtr(length+1),memory);
            return Marshal.PtrToStringUni(memory) ?? "";
        } finally { Marshal.FreeHGlobal(memory); }
    }
    public static bool WriteEdit(IntPtr root,int pid,IntPtr target,string text,bool replaceAll) {
        CheckEdit(root,pid,target,true);
        string before=ReadEdit(root,pid,target);
        int start,end; var selection=Marshal.AllocHGlobal(8);
        try {
            Marshal.WriteInt32(selection,0); Marshal.WriteInt32(selection,4,0);
            ControlMessage(root,pid,target,0xB0,selection,IntPtr.Add(selection,4));
            start=Marshal.ReadInt32(selection); end=Marshal.ReadInt32(selection,4);
        } finally { Marshal.FreeHGlobal(selection); }
        if (start>before.Length || end>before.Length) throw new InvalidOperationException("target_changed|The text selection is unavailable.");
        string insert=text.Replace("\r\n","\n").Replace("\r","\n").Replace("\n","\r\n");
        long limit=ControlMessage(root,pid,target,0xD5,IntPtr.Zero,IntPtr.Zero);
        if (limit>0 && insert.Length+(replaceAll ? 0 : before.Length-Math.Abs(end-start))>limit)
            throw new InvalidOperationException("invalid_input|The resulting text exceeds this field's limit.");
        if (replaceAll) ControlMessage(root,pid,target,0xB1,IntPtr.Zero,new IntPtr(-1));
        var memory=Marshal.StringToHGlobalUni(insert);
        try { CheckEdit(root,pid,target,true); ControlMessage(root,pid,target,0xC2,new IntPtr(1),memory); }
        finally { Marshal.FreeHGlobal(memory); }
        string expected=replaceAll ? insert : before.Substring(0,Math.Min(start,end))+insert+before.Substring(Math.Max(start,end));
        string actual=ReadEdit(root,pid,target);
        return actual.Replace("\r\n","\n").Replace('\r','\n')==expected.Replace("\r\n","\n").Replace('\r','\n');
    }
    public static void Button(IntPtr root,int pid,IntPtr target) {
        CheckControl(root,pid,target);
        var name=ControlClass(target);
        if (!name.StartsWith("WindowsForms",StringComparison.OrdinalIgnoreCase) || !IsControlClass(name,"Button"))
            throw new InvalidOperationException("unsupported_capability|This button requires its UI Automation action.");
        ControlMessage(root,pid,target,0xF5,IntPtr.Zero,IntPtr.Zero);
    }
    static string ComboText(IntPtr root,int pid,IntPtr target,int index) {
        long length=ControlMessage(root,pid,target,0x149,new IntPtr(index),IntPtr.Zero);
        if (length<0 || length>4096) throw new InvalidOperationException("unsupported_capability|The option text is unavailable.");
        var memory=Marshal.AllocHGlobal(((int)length+1)*2);
        try { Marshal.WriteInt16(memory,0); ControlMessage(root,pid,target,0x148,new IntPtr(index),memory); return Marshal.PtrToStringUni(memory) ?? ""; }
        finally { Marshal.FreeHGlobal(memory); }
    }
    public static bool SelectCombo(IntPtr root,int pid,IntPtr target,string value) {
        CheckControl(root,pid,target);
        if (!IsControlClass(ControlClass(target),"ComboBox")) throw new InvalidOperationException("unsupported_capability|This is not a native combo box.");
        int style=GetWindowLong(target,-16);
        if ((style&0x30)!=0 && (style&0x200)==0) throw new InvalidOperationException("unsupported_capability|The combo box stores custom items.");
        long count=ControlMessage(root,pid,target,0x146,IntPtr.Zero,IntPtr.Zero);
        if (count<0 || count>1000) throw new InvalidOperationException("unsupported_capability|The combo box has too many options.");
        int match=-1;
        for(int i=0;i<count;i++) if (ComboText(root,pid,target,i)==value) {
            if(match>=0) throw new InvalidOperationException("invalid_input|More than one option has this name.");
            match=i;
        }
        if(match<0) throw new InvalidOperationException("invalid_input|No option matches this value exactly.");
        ControlMessage(root,pid,target,0x14E,new IntPtr(match),IntPtr.Zero);
        var parent=GetParent(target);
        if(parent!=IntPtr.Zero) ControlMessage(root,pid,parent,0x111,new IntPtr((1<<16)|(GetDlgCtrlID(target)&0xffff)),target);
        long selected=ControlMessage(root,pid,target,0x147,IntPtr.Zero,IntPtr.Zero);
        return selected>=0 && ComboText(root,pid,target,(int)selected)==value;
    }
    public static bool ScrollList(IntPtr root,int pid,IntPtr target,bool down,double pages) {
        CheckControl(root,pid,target);
        if (!IsControlClass(ControlClass(target),"ListBox") || (GetWindowLong(target,-16)&0x220)!=0) return false;
        long top=ControlMessage(root,pid,target,0x18E,IntPtr.Zero,IntPtr.Zero), count=ControlMessage(root,pid,target,0x18B,IntPtr.Zero,IntPtr.Zero);
        long item=ControlMessage(root,pid,target,0x1A1,IntPtr.Zero,IntPtr.Zero); Rect client;
        if (top<0 || item<=0 || !GetClientRect(target,out client)) return false;
        int rows=Math.Max(1,(int)(client.Bottom/item));
        if(count<=rows) return false;
        long step=Math.Max(1,(long)Math.Round(rows*pages));
        long next=Math.Max(0,Math.Min(count-rows,top+(down ? step : -step)));
        ControlMessage(root,pid,target,0x197,new IntPtr(next),IntPtr.Zero);
        return true;
    }
    public static void Key(IntPtr root, int pid, int code) {
        var target = Focus(root, pid);
        Message(target, 0x100, new IntPtr(code), new IntPtr(1));
        if (code==8 || code==9 || code==13 || code==32) Message(target,0x102,new IntPtr(code),new IntPtr(1));
        Message(target, 0x101, new IntPtr(code), new IntPtr(unchecked((int)0xc0000001)));
    }
    public static void Text(IntPtr root, int pid, string value) {
        var target = Focus(root, pid);
        foreach (char character in value) {
            if (Focus(root, pid) != target) throw new InvalidOperationException("action_unconfirmed|Focus changed during text input. Observe before retrying.");
            Message(target, 0x102, new IntPtr(character), new IntPtr(1));
        }
    }
    public static void SelectAll(IntPtr root, int pid) {
        var target = Focus(root, pid);
        var name = new StringBuilder(256); GetClassName(target, name, name.Capacity);
        if (!IsControlClass(name.ToString(),"Edit"))
            throw new InvalidOperationException("unsupported_capability|This control does not expose a safe select-all operation.");
        Message(target, 0x00B1, IntPtr.Zero, new IntPtr(-1));
    }
    public static void EditHistory(IntPtr root, int pid, bool redo) {
        var target=Focus(root,pid);
        var name=new StringBuilder(256); GetClassName(target,name,name.Capacity);
        bool rich=name.ToString().IndexOf("RichEdit",StringComparison.OrdinalIgnoreCase)>=0;
        if (!IsControlClass(name.ToString(),"Edit") || (redo && !rich))
            throw new InvalidOperationException("unsupported_capability|This control does not expose a safe undo or redo operation.");
        Message(target,redo ? 0x454u : 0x00C7u,IntPtr.Zero,IntPtr.Zero);
    }
    static IntPtr MouseTarget(IntPtr root, int pid, int x, int y, out Point global) {
        var bounds = Bounds(root, pid);
        if (!IsForeground(root) || x < 0 || y < 0 || x >= bounds.Right-bounds.Left || y >= bounds.Bottom-bounds.Top)
            throw new InvalidOperationException("focus_changed|Mouse input must remain inside the selected foreground window.");
        global = new Point { X = bounds.Left+x, Y = bounds.Top+y };
        var target = WindowFromPoint(global); uint owner;
        if (target == IntPtr.Zero || GetAncestor(target, 2) != root || GetWindowThreadProcessId(target, out owner) == 0 || owner != pid)
            throw new InvalidOperationException("target_changed|Another window covers the selected point.");
        return target;
    }
    static IntPtr Position(IntPtr target, Point global) {
        if (!ScreenToClient(target, ref global) || global.X < short.MinValue || global.Y < short.MinValue || global.X > short.MaxValue || global.Y > short.MaxValue)
            throw new InvalidOperationException("unsupported_capability|The point cannot be represented in this window.");
        return new IntPtr((global.Y << 16) | (global.X & 0xffff));
    }
    public static void Click(IntPtr root, int pid, int x, int y, string button, int count, int modifiers) {
        Point global; var target = MouseTarget(root, pid, x, y, out global);
        uint down = button == "right" ? 0x204u : button == "middle" ? 0x207u : 0x201u;
        int flag = button == "right" ? 2 : button == "middle" ? 16 : 1;
        var position = Position(target, global);
        for (int index=0; index<count; index++) {
            Point checkedPoint;
            if (MouseTarget(root, pid, x, y, out checkedPoint) != target) throw new InvalidOperationException("action_unconfirmed|The point changed during the click.");
            Message(target, index == 1 ? down+2 : down, new IntPtr(flag|modifiers), position);
            Message(target, down+1, new IntPtr(modifiers), position);
        }
    }
    public static void Drag(IntPtr root, int pid, int fromX, int fromY, int toX, int toY) {
        Point start, end;
        var target = MouseTarget(root, pid, fromX, fromY, out start);
        MouseTarget(root, pid, toX, toY, out end);
        var last = Position(target, start);
        Message(target, 0x201, new IntPtr(1), last);
        try {
            for (int index=1; index<=8; index++) {
                Point point;
                MouseTarget(root, pid, fromX+(toX-fromX)*index/8, fromY+(toY-fromY)*index/8, out point);
                last = Position(target, point);
                Message(target, 0x200, new IntPtr(1), last);
            }
        } finally { Message(target, 0x202, IntPtr.Zero, last); }
    }
    public static void Wheel(IntPtr root, int pid, int x, int y, string direction, int pages) {
        Point global; var target=MouseTarget(root,pid,x,y,out global);
        if (global.X<short.MinValue || global.X>short.MaxValue || global.Y<short.MinValue || global.Y>short.MaxValue)
            throw new InvalidOperationException("unsupported_capability|The point is outside the window-message coordinate range.");
        int delta=(direction=="up" || direction=="right" ? 120 : -120)*pages;
        Message(target,direction=="left" || direction=="right" ? 0x20eu : 0x20au,new IntPtr(delta<<16),new IntPtr((global.Y<<16)|(global.X&0xffff)));
    }
    public sealed class CaptureResult {
        public byte[] Data;
        public int Width, Height;
    }
    public static double CaptureScale(int width, int height, int maxEdge, double maxScale) {
        return Math.Min(Math.Min(1.0,maxScale), (double)maxEdge/Math.Max(width,height));
    }
    public static CaptureResult Capture(IntPtr window, int pid, bool png, int maxEdge, double maxScale, int maxBytes) {
        var before = Bounds(window, pid);
        int width=before.Right-before.Left, height=before.Bottom-before.Top;
        if ((long)width*height > 40000000) throw new InvalidOperationException("capture_unavailable|The selected window is too large to capture.");
        using (var original = new Bitmap(width, height, PixelFormat.Format24bppRgb)) {
            using (var graphics = Graphics.FromImage(original)) {
                graphics.Clear(Color.Magenta);
                var dc=graphics.GetHdc();
                try { if (!PrintWindow(window, dc, 2)) throw new InvalidOperationException("capture_unavailable|The application does not render its own window for capture."); }
                finally { graphics.ReleaseHdc(dc); }
            }
            var after=Bounds(window, pid);
            if (!before.Equals(after)) throw new InvalidOperationException("target_changed|The selected window moved during capture.");
            bool varied=false; int first=original.GetPixel(0,0).ToArgb();
            for (int y=0; y<height && !varied; y+=Math.Max(1,height/32))
                for (int x=0; x<width; x+=Math.Max(1,width/32)) if (original.GetPixel(x,y).ToArgb()!=first) { varied=true; break; }
            if (!varied) throw new InvalidOperationException("capture_unavailable|The application returned no verifiable window image.");
            Rect client; var origin=new Point();
            if (GetClientRect(window,out client) && ClientToScreen(window,ref origin)) {
                int left=Math.Max(0,origin.X-before.Left), top=Math.Max(0,origin.Y-before.Top);
                int right=Math.Min(width,left+client.Right), bottom=Math.Min(height,top+client.Bottom);
                if (right>left && bottom>top) {
                    int color=original.GetPixel(left,top).ToArgb(); bool painted=false;
                    for (int y=top; y<bottom && !painted; y+=Math.Max(1,(bottom-top)/32))
                        for (int x=left; x<right; x+=Math.Max(1,(right-left)/32)) if (original.GetPixel(x,y).ToArgb()!=color) { painted=true; break; }
                    if (!painted && (color==Color.Black.ToArgb() || color==Color.Magenta.ToArgb()))
                        throw new InvalidOperationException("capture_unavailable|The application did not paint its client content.");
                }
            }
            ImageCodecInfo jpeg=null;
            foreach (var codec in ImageCodecInfo.GetImageEncoders()) if (codec.MimeType=="image/jpeg") jpeg=codec;
            if (!png && jpeg==null) throw new InvalidOperationException("capture_unavailable|The JPEG encoder is unavailable.");
            double scale=CaptureScale(width,height,maxEdge,maxScale);
            for (int attempt=0; attempt<8; attempt++,scale*=0.75) {
                int imageWidth=Math.Max(1,(int)(width*scale+1e-9)), imageHeight=Math.Max(1,(int)(height*scale+1e-9));
                using (var image=new Bitmap(original,imageWidth,imageHeight)) {
                    if (png) {
                        using (var output=new MemoryStream()) {
                            image.Save(output,ImageFormat.Png);
                            if (output.Length<=maxBytes) return new CaptureResult {
                                Data=output.ToArray(), Width=imageWidth, Height=imageHeight
                            };
                        }
                        continue;
                    }
                    foreach (long quality in new long[] {75,50,30}) {
                        using (var parameters=new EncoderParameters(1)) using (var output=new MemoryStream()) {
                            parameters.Param[0]=new EncoderParameter(System.Drawing.Imaging.Encoder.Quality,quality);
                            image.Save(output,jpeg,parameters);
                            if (output.Length<=maxBytes) return new CaptureResult {
                                Data=output.ToArray(), Width=imageWidth, Height=imageHeight
                            };
                        }
                    }
                }
            }
        }
        throw new InvalidOperationException("capture_unavailable|The window image exceeds the screenshot budget.");
    }
}
'@
    [PortalWindow]::InitializeAutomation()
    $script:available = $true
    [PortalWindow]::UsePhysicalPixels()
    $script:captureAvailable = $true
} catch {
    $script:captureAvailable = $false
}

function Fail([string] $code, [string] $message) {
    throw [System.InvalidOperationException]::new("$code|$message")
}

function Error-Message($failure) {
    $exception = $failure.Exception
    while ($null -ne $exception.InnerException) { $exception = $exception.InnerException }
    return $exception.Message
}

function Assert-Available {
    if (-not $script:available) { Fail 'unsupported_capability' 'Windows UI Automation is unavailable.' }
}

$script:protectedApps = '1password|keepass|bitwarden|lastpass|dashlane|nordpass|proton\s*pass'
$script:protectedShell = '^(being|portal desktop|portal-desktop|heart-portal|electron)$'
$script:sessionId = [System.Diagnostics.Process]::GetCurrentProcess().SessionId

function Is-ProtectedProcess([int] $processId) {
    if ($processId -eq $PID -or $processId -le 0) { return $true }
    try {
        $process = [System.Diagnostics.Process]::GetProcessById($processId)
        return $process.SessionId -ne $script:sessionId -or $process.ProcessName -match $script:protectedShell -or $process.ProcessName -match $script:protectedApps
    } catch { return $true }
}

function Get-Windows($app) {
    Assert-Available
    if ($app -isnot [string] -or [string]::IsNullOrWhiteSpace($app) -or $app.Length -gt 200) {
        Fail 'invalid_input' 'Provide an application name, window title or pid:<number>.'
    }
    $ids = @{}
    $windows = [PortalWindow]::Windows()
    if ($app -match '^pid:') {
        $processId = 0
        if ($app -notmatch '^pid:([0-9]{1,10})$' -or -not [int]::TryParse($Matches[1], [ref]$processId) -or $processId -le 0) {
            Fail 'invalid_input' 'Provide a valid application process ID.'
        }
        try { $null = [System.Diagnostics.Process]::GetProcessById($processId) }
        catch { Fail 'app_not_found' 'The selected application is not running.' }
        if (Is-ProtectedProcess $processId) { Fail 'permission_denied' 'The selected application is protected.' }
        $ids[$processId] = $true
    } else {
        $name = $app.Trim() -replace '\.exe$', ''
        $processes = [Diagnostics.Process]::GetProcessesByName($name)
        $installed = $null
        if ($processes.Count -eq 0) {
            $installed = Resolve-ShellApplication $name
            if ($installed) { $processes = @(Find-LaunchTarget $installed) }
        }
        foreach ($process in $processes) {
            if (-not (Is-ProtectedProcess $process.Id)) { $ids[$process.Id] = $true }
        }
        if ($ids.Count -eq 0 -and -not $installed) {
            foreach ($candidate in $windows) {
                if ($candidate.Title.IndexOf($app, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
                    $candidate.Title -notmatch $script:protectedApps -and -not (Is-ProtectedProcess $candidate.Pid)) {
                    $ids[$candidate.Pid] = $true
                }
            }
        }
        if ($ids.Count -eq 0) { Fail 'app_not_found' 'No accessible matching application was found.' }
    }
    $index = 0
    foreach ($candidate in $windows) {
        if (-not $ids.ContainsKey($candidate.Pid) -and -not ($candidate.Dialog -and $ids.ContainsKey($candidate.OwnerPid))) { continue }
        if ($candidate.Title -match $script:protectedApps -or (Is-ProtectedProcess $candidate.Pid)) { continue }
        if ($candidate.Dialog -and (Is-ProtectedProcess $candidate.OwnerPid)) { continue }
        $frame = $candidate.Frame
        [pscustomobject]@{
            id = $candidate.Id; title = $candidate.Title; pid = $candidate.Pid; index = $index
            ownerId = $candidate.OwnerId; ownerPid = $candidate.OwnerPid; dialog = $candidate.Dialog
            isMinimized = $candidate.Minimized; enabled = $candidate.Enabled
            x = $frame.Left; y = $frame.Top; width = ($frame.Right - $frame.Left); height = ($frame.Bottom - $frame.Top)
        }
        $index++
    }
}

function Assert-InputAllowed([int] $processId) {
    $own = [PortalWindow]::Integrity($PID)
    $target = [PortalWindow]::Integrity($processId)
    if ($own -ge 0 -and $target -gt $own) {
        Fail 'target_elevated' 'Windows blocks input to this elevated application. No input was sent.'
    }
}

function Assert-Window($state, [bool] $inputRequested = $false) {
    if (Is-ProtectedProcess $state.pid) { Fail 'permission_denied' 'The selected process is unavailable or protected.' }
    $handle = [IntPtr]$state.windowId
    $info = [PortalWindow]::Describe($handle)
    if ($null -eq $info -or $info.Pid -ne $state.pid -or $info.Title -cne $state.title -or
        $info.OwnerId -ne $state.ownerId -or $info.OwnerPid -ne $state.ownerPid -or $info.Dialog -ne $state.dialog) {
        Fail 'target_changed' 'The selected window or its owner changed. Observe the intended window again.'
    }
    if ($info.Dialog -and (Is-ProtectedProcess $info.OwnerPid)) { Fail 'permission_denied' 'The dialog owner is unavailable or protected.' }
    if ($inputRequested) {
        if (-not $info.Enabled) { Fail 'target_changed' 'The window is disabled. Use computer.windows to select and observe its dialog before acting.' }
        Assert-InputAllowed $state.pid
    }
    [PortalWindow]::CheckResponsive($handle)
    try {
        $process = [System.Diagnostics.Process]::GetProcessById($state.pid)
        if ($process.StartTime.ToUniversalTime().Ticks -ne $state.started) { Fail 'target_changed' 'The selected process changed.' }
        $window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
        if ($null -eq $window -or $window.Current.ProcessId -ne $state.pid -or $window.Current.IsOffscreen) {
            Fail 'target_changed' 'The selected window is no longer available.'
        }
        return $window
    } catch {
        if ($_.Exception.Message -match '^(permission_denied|target_changed)\|') { throw }
        Fail 'target_changed' 'The selected window is no longer available.'
    }
}

function Assert-SafeElement($element, $window) {
    try {
        $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
        $current = $element
        for ($depth = 0; $depth -lt 100 -and $null -ne $current; $depth++) {
            $props = $current.Current
            if ($props.IsPassword) { Fail 'permission_denied' 'Password controls cannot be read or operated.' }
            if ([System.Windows.Automation.Automation]::Compare($current, $window)) { return }
            $current = $walker.GetParent($current)
        }
        Fail 'target_changed' 'The element is no longer in the selected window.'
    } catch {
        if ($_.Exception.Message -match '^(permission_denied|target_changed)\|') { throw }
        Fail 'target_changed' 'The element is no longer available.'
    }
}

function Get-AvailableActions($element) {
    $actions = New-Object 'System.Collections.Generic.List[string]'
    $pattern = $null
    if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $actions.Add('Invoke') }
    if ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $actions.Add('Select') }
    if ($element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { $actions.Add('Toggle') }
    if ($element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
        $state = $pattern.Current.ExpandCollapseState
        if ($state -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed -or $state -eq [System.Windows.Automation.ExpandCollapseState]::PartiallyExpanded) { $actions.Add('Expand') }
        if ($state -eq [System.Windows.Automation.ExpandCollapseState]::Expanded -or $state -eq [System.Windows.Automation.ExpandCollapseState]::PartiallyExpanded) { $actions.Add('Collapse') }
    }
    if ($element.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$pattern)) { $actions.Add('ScrollToVisible') }
    if ($element.TryGetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern, [ref]$pattern) -and -not $pattern.Current.IsReadOnly) {
        $range = $pattern.Current
        if ($range.SmallChange -gt 0 -and -not [double]::IsInfinity($range.SmallChange)) {
            if ($range.Value -lt $range.Maximum) { $actions.Add('Increment') }
            if ($range.Value -gt $range.Minimum) { $actions.Add('Decrement') }
        }
    }
    return $actions.ToArray()
}

function Get-NativeControl($element, $state, $window, [string] $kind) {
    if (-not $script:captureAvailable) { return [IntPtr]::Zero }
    Assert-SafeElement $element $window
    $props = $element.Current
    if (-not $props.IsEnabled -or $props.ProcessId -ne $state.pid) { Fail 'target_changed' 'The native control is disabled or belongs to another process.' }
    if ($props.NativeWindowHandle -eq 0 -or -not [PortalWindow]::IsControlClass($props.ClassName, $kind)) { return [IntPtr]::Zero }
    return [IntPtr]([long][BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$props.NativeWindowHandle), 0))
}

function Get-TargetFocus($state, $window) {
    if (-not $script:captureAvailable) { return $null }
    $handle = [PortalWindow]::FocusedControl([IntPtr]$state.windowId, [int]$state.pid)
    if ([PortalWindow]::IsForeground([IntPtr]$state.windowId)) {
        $element = [System.Windows.Automation.AutomationElement]::FocusedElement
    } elseif ($handle -ne [IntPtr]$state.windowId) {
        $element = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
        $class = $element.Current.ClassName
        if (-not ([PortalWindow]::IsControlClass($class, 'Edit') -or [PortalWindow]::IsControlClass($class, 'Button') -or [PortalWindow]::IsControlClass($class, 'ListBox') -or [PortalWindow]::IsControlClass($class, 'ComboBox'))) { return $null }
    } else { return $null }
    Assert-SafeElement $element $window
    return $element
}

function Invoke-NativeButton($element, $state, $window) {
    $handle = Get-NativeControl $element $state $window 'Button'
    if ($handle -eq [IntPtr]::Zero -or $element.Current.ClassName -notmatch '^WindowsForms\d+\.BUTTON\.') { return $false }
    $actions = @(Get-AvailableActions $element)
    if (-not ($actions -contains 'Invoke' -or $actions -contains 'Toggle' -or $actions -contains 'Select')) { return $false }
    $state.submitted = $true
    [PortalWindow]::Button([IntPtr]$state.windowId, [int]$state.pid, $handle)
    return $true
}

function Invoke-ControlScroll($element, $state, $window, [string] $direction, [double] $pages) {
    $vertical = $direction -in 'up', 'down'
    $forward = $direction -in 'down', 'right'
    $current = $element
    for ($depth = 0; $null -ne $current -and $depth -lt 100; $depth++) {
        Assert-SafeElement $current $window
        if ($vertical) {
            $handle = Get-NativeControl $current $state $window 'ListBox'
            if ($handle -ne [IntPtr]::Zero) {
                $state.submitted = $true
                if ([PortalWindow]::ScrollList([IntPtr]$state.windowId, [int]$state.pid, $handle, $forward, $pages)) { return $true }
                $state.submitted = $false
            }
        }
        $pattern = $null
        if ($current.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$pattern)) {
            $props = $pattern.Current
            $scrollable = if ($vertical) { $props.VerticallyScrollable } else { $props.HorizontallyScrollable }
            if ($scrollable) {
                $before = if ($vertical) { $props.VerticalScrollPercent } else { $props.HorizontalScrollPercent }
                if ($pages -eq [Math]::Floor($pages)) {
                    $amount = if ($forward) { [System.Windows.Automation.ScrollAmount]::LargeIncrement } else { [System.Windows.Automation.ScrollAmount]::LargeDecrement }
                    $none = [System.Windows.Automation.ScrollAmount]::NoAmount
                    $state.submitted = $true
                    for ($page = 0; $page -lt $pages; $page++) {
                        $null = Assert-Window $state
                        if ($vertical) { $pattern.Scroll($none, $amount) } else { $pattern.Scroll($amount, $none) }
                    }
                    return $true
                }
                $view = if ($vertical) { $props.VerticalViewSize } else { $props.HorizontalViewSize }
                if ($before -lt 0 -or $view -le 0 -or $view -ge 100) { return $false }
                $delta = $pages * 100 * $view / (100 - $view)
                $next = [Math]::Max(0, [Math]::Min(100, $before + $(if ($forward) { $delta } else { -$delta })))
                if ($next -eq $before) { return $true }
                $state.submitted = $true
                if ($vertical) { $pattern.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, $next) }
                else { $pattern.SetScrollPercent($next, [System.Windows.Automation.ScrollPattern]::NoScroll) }
                return $true
            }
        }
        if ([System.Windows.Automation.Automation]::Compare($current, $window)) { break }
        $current = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($current)
    }
    return $false
}

function Get-ScrollPages($inputData) {
    $pages = 1.0
    if ($null -ne $inputData.pages -and (-not [double]::TryParse([string]$inputData.pages, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$pages) -or [double]::IsNaN($pages) -or [double]::IsInfinity($pages) -or $pages -le 0 -or $pages -gt 20)) { Fail 'invalid_input' 'pages must be positive and at most 20.' }
    return $pages
}

function Assert-Text($text) {
    if ($text -isnot [string] -or ($text.Length - [regex]::Matches($text, '[\uD800-\uDBFF][\uDC00-\uDFFF]').Count) -gt 32768) { Fail 'invalid_input' 'Provide text up to 32768 Unicode characters.' }
}

function Test-ObservationQuery([string] $text, [string] $query) {
    if ([string]::IsNullOrWhiteSpace($query)) { return $true }
    $text = $text.ToLowerInvariant()
    foreach ($word in ($query.ToLowerInvariant() -split '\s+' | Where-Object { $_ })) {
        if ($text.Contains($word)) { continue }
        $cursor = 0
        foreach ($character in $word.ToCharArray()) {
            $position = $text.IndexOf($character, $cursor)
            if ($position -lt 0) { return $false }
            $cursor = $position + 1
        }
    }
    return $true
}

function Get-ObservationPage($rows, [string] $query = '', [int] $offset = 0, [int] $maximum = 120) {
    $matches = @($rows | Where-Object { Test-ObservationQuery $_.search $query })
    $page = @($matches | Select-Object -Skip $offset -First $maximum)
    $more = $offset + $page.Count -lt $matches.Count
    $allEnabled = $matches.Count -gt 0 -and @($matches | Where-Object { $_.row.enabled -eq $false }).Count -eq 0
    return @{ rows = $page; matchedCount = $matches.Count; allMatchesEnabled = $allEnabled; truncated = $more; nextOffset = $(if ($more) { $offset + $page.Count } else { $null }) }
}

function Set-ObservationTargets($state, $rows, $page, [string] $query) {
    foreach ($entry in $page.rows) {
        $state.elements[[int]$entry.index] = $entry.saved
        $parent = $entry.row.parent
        if ($parent) { $state.roots[$parent] = $rows[$parent - 1].saved }
        if (-not $query) { continue }
        # Parent links point backwards in the walk. Only return the nearest
        # five named ancestors, and expose them only for subtree reads.
        $ancestors = @()
        while ($parent -and $ancestors.Count -lt 5) {
            $ancestor = $rows[$parent - 1]
            $label = [string]$ancestor.row.name
            if ($label) {
                $state.roots[$parent] = $ancestor.saved
                $ancestors = @(@{ index = $parent; name = $label.Substring(0, [Math]::Min(80, $label.Length)) }) + $ancestors
            }
            $parent = $ancestor.row.parent
        }
        $entry.row | Add-Member -NotePropertyName ancestors -NotePropertyValue $ancestors
    }
}

# Only the latest observation of each window is usable. Portal also
# enforces the connection, authenticated caller and task binding.
function Save-Observation($state) {
    $now = [DateTime]::UtcNow
    foreach ($id in @($script:observations.Keys)) {
        $entry = $script:observations[$id]
        if ($entry.expires -le $now -or ($entry.windowId -eq $state.windowId -and $entry.pid -eq $state.pid)) {
            $script:observations.Remove($id)
        }
    }
    if ($script:observations.Count -ge 32) { $script:observations.RemoveAt(0) }
    $state.expires = $now.AddMinutes(2)
    $script:observations[$state.id] = $state
}

function Consume-Observation($id) {
    if ($id -isnot [string] -or -not $script:observations.Contains($id)) { Fail 'target_changed' 'Observe the window again before acting.' }
    $state = $script:observations[$id]
    $script:observations.Remove($id)
    if ($id -cne $state.id -or $state.expires -le [DateTime]::UtcNow) { Fail 'target_changed' 'Observe the window again before acting.' }
    return $state
}

function Observe($app, $windowId, $options, $prior = $null) {
    if ($null -ne $options.snapshot_id) {
        $prior = Consume-Observation $options.snapshot_id
        $app = "pid:$($prior.pid)"
        $windowId = $prior.windowId
    }
    $query = ''; $offset = 0; $maximum = 120
    if ($null -ne $options) {
        if ($null -ne $options.query) {
            if ($options.query -isnot [string] -or $options.query.Length -gt 200) { Fail 'invalid_input' 'query must be at most 200 characters.' }
            $query = $options.query
        }
        if ($null -ne $options.offset -and (-not [int]::TryParse([string]$options.offset, [ref]$offset) -or $offset -lt 0 -or $offset -gt 1000000)) { Fail 'invalid_input' 'offset must be between 0 and 1000000.' }
        if ($null -ne $options.max_elements -and (-not [int]::TryParse([string]$options.max_elements, [ref]$maximum) -or $maximum -lt 1 -or $maximum -gt 200)) { Fail 'invalid_input' 'max_elements must be between 1 and 200.' }
    }
    if ($options.screenshot -eq $true -and $null -eq $windowId) { Fail 'invalid_input' 'A screenshot requires an explicit window_id.' }
    $windows = @(Get-Windows $app)
    if ($null -ne $windowId) { $windows = @($windows | Where-Object { $_.id -eq $windowId }) }
    if ($windows.Count -eq 0) { Fail 'window_not_found' 'No matching visible window was found.' }
    if ($windows.Count -ne 1) { Fail 'invalid_input' 'Choose a window using its window_id.' }
    $selected = $windows[0]
    $process = [System.Diagnostics.Process]::GetProcessById($selected.pid)
    $state = @{
        id = [guid]::NewGuid().ToString(); app = $process.ProcessName; pid = $process.Id
        started = $process.StartTime.ToUniversalTime().Ticks; windowId = $selected.id; title = $selected.title
        ownerId = $selected.ownerId; ownerPid = $selected.ownerPid; dialog = $selected.dialog
        elements = @{}; roots = @{}; options = $options; submitted = $false
    }
    if ($null -ne $prior -and ($state.pid -ne $prior.pid -or $state.started -ne $prior.started -or
        $state.ownerId -ne $prior.ownerId -or $state.ownerPid -ne $prior.ownerPid -or $state.dialog -ne $prior.dialog)) {
        Fail 'target_changed' 'The target process or dialog owner changed.'
    }
    if ($options.foreground -eq $true) {
        Assert-InputAllowed $state.pid
        [PortalWindow]::CheckResponsive([IntPtr]$state.windowId)
        Request-Foreground ([IntPtr]$state.windowId) $state.pid
    } elseif ($selected.isMinimized) {
        Fail 'foreground_required' 'Window is minimized. Use standalone computer.observe with app, window_id and foreground:true when authorized. Do not launch the app again.'
    }
    $window = Assert-Window $state
    $state.bounds = $window.Current.BoundingRectangle
    $root = $window
    if ($null -ne $options.snapshot_id) {
        $rootIndex = [int]$options.element
        $saved = $prior.elements[$rootIndex]
        if ($null -eq $saved) { $saved = $prior.roots[$rootIndex] }
        if ($null -eq $saved -or $state.title -cne $prior.title) { Fail 'target_changed' 'The requested subtree is no longer available.' }
        Assert-ElementRecord $saved $window $true
        $root = $saved.node
    }
    # Walk from the validated root, pruning password subtrees even when the
    # password ancestor is absent from Control View. Cache only this read.
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $cache = New-Object System.Windows.Automation.CacheRequest
    $cache.TreeFilter = [System.Windows.Automation.Automation]::RawViewCondition
    foreach ($property in 'IsPassword','IsControlElement','IsOffscreen','ProcessId','ControlType','Name','AutomationId','IsEnabled','HasKeyboardFocus','NativeWindowHandle','BoundingRectangle') {
        $cache.Add([System.Windows.Automation.AutomationElement]::("${property}Property"))
    }
    $pending = New-Object 'System.Collections.Generic.Stack[object]'
    $pending.Push(@{ node = $root.GetUpdatedCache($cache); parent = 0 })
    $rows = New-Object 'System.Collections.Generic.List[object]'
    $visited = 0
    $scanTruncated = $false
    $cutoffParents = @{}
    while ($pending.Count -gt 0 -and $visited -lt 10000) {
        $item = $pending.Pop()
        $node = $item.node
        $visited++
        try {
            $props = $node.Cached
            if ($props.IsPassword -or $props.ProcessId -ne $state.pid) { continue }
            $control = $props.IsControlElement -or $visited -eq 1
            if ($control -and $props.IsOffscreen) { continue }
            $index = $rows.Count + 1
            $parent = if ($control) { $index } else { $item.parent }
            if ($control) {
                $role = $props.ControlType.ProgrammaticName -replace '^ControlType\.', ''
                $name = [string]$props.Name
                if (-not $name) { $name = [string]$props.AutomationId }
                $value = ''
                $row = [ordered]@{ index = $index; role = $role; name = $name.Substring(0, [Math]::Min(150, $name.Length)); enabled = $props.IsEnabled; actions = @(Get-AvailableActions $node) }
                if ($item.parent) { $row.parent = $item.parent }
                $pattern = $null
                if ($node.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
                    $row.selected = $pattern.Current.IsSelected
                }
                if ($props.HasKeyboardFocus) { $row.focused = $true }
                if ($node.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
                    $value = $pattern.Current.Value
                    if ($null -ne $value) { $row.value = if ($value.Length -gt 150) { $value.Substring(0, 150) } else { $value } }
                } elseif ($node.TryGetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern, [ref]$pattern)) {
                    $value = $pattern.Current.Value.ToString([System.Globalization.CultureInfo]::InvariantCulture)
                    $row.value = $value
                }
                if (-not $value -and $node.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
                    $value = @{ On = 'on'; Off = 'off'; Indeterminate = 'mixed' }[[string]$pattern.Current.ToggleState]
                    $row.value = $value
                }
                if (-not $value -and $props.IsEnabled -and $props.NativeWindowHandle) {
                    $edit = Get-NativeControl $node $state $window 'Edit'
                    if ($edit -ne [IntPtr]::Zero) {
                        try {
                            $value = [PortalWindow]::ReadEdit([IntPtr]$state.windowId, [int]$state.pid, $edit)
                            $row.value = $value.Substring(0, [Math]::Min(150, $value.Length))
                        } catch { $value = ''; $scanTruncated = $true }
                    }
                }
                $bounds = $props.BoundingRectangle
                $origin = $state.bounds
                if (-not $bounds.IsEmpty) { $row.frame = @{ x = $bounds.X - $origin.X; y = $bounds.Y - $origin.Y; width = $bounds.Width; height = $bounds.Height } }
                $rows.Add(@{ row = [pscustomobject]$row; search = "$role $name $value $($row.actions)"; saved = @{ node = $node; name = $props.Name; role = $props.ControlType.ProgrammaticName; bounds = $bounds }; index = $index })
            }
            $child = $walker.GetFirstChild($node, $cache)
            $children = New-Object 'System.Collections.Generic.List[System.Windows.Automation.AutomationElement]'
            while ($null -ne $child -and $children.Count + $pending.Count + $visited -lt 10000) {
                $children.Add($child)
                $child = $walker.GetNextSibling($child, $cache)
            }
            if ($null -ne $child) { $scanTruncated = $true; $cutoffParents[$parent] = $true }
            for ($i = $children.Count - 1; $i -ge 0; $i--) { $pending.Push(@{ node = $children[$i]; parent = $parent }) }
        } catch {
            # UI Automation providers may remove controls while being traversed.
            $scanTruncated = $true
            continue
        }
    }
    $scanTruncated = $scanTruncated -or $pending.Count -gt 0
    foreach ($item in $pending) {
        if ($item.parent) { $cutoffParents[$item.parent] = $true }
    }
    foreach ($id in $cutoffParents.Keys) {
        $state.roots[$id] = $rows[$id - 1].saved
        $rows[$id - 1].row | Add-Member -NotePropertyName hasMoreChildren -NotePropertyValue $true
    }
    $page = Get-ObservationPage $rows.ToArray() $query $offset $maximum
    Set-ObservationTargets $state $rows $page $query
    try {
        $focused = Get-TargetFocus $state $window
        if ($null -ne $focused) { $state.focused = @{ node = $focused; name = $focused.Current.Name; role = $focused.Current.ControlType.ProgrammaticName } }
    } catch { $state.focused = $null }
    $null = Assert-Window $state
    $bounds = $window.Current.BoundingRectangle
    $result = [pscustomobject]@{ snapshot = [pscustomobject]@{
        id = $state.id; app = [pscustomobject]@{ name = $state.app; pid = $state.pid }
        window = [pscustomobject]@{
            id = [long]$selected.id; title = ([string]$selected.title).Substring(0, [Math]::Min(300, ([string]$selected.title).Length))
            x = $bounds.X; y = $bounds.Y; width = $bounds.Width; height = $bounds.Height
            ownerId = $state.ownerId; ownerPid = $state.ownerPid; dialog = $state.dialog
        }
        coordinateSpace = 'window'; elementCount = $rows.Count
        elements = @($page.rows | ForEach-Object { $_.row }); matchedCount = $page.matchedCount; offset = $offset
        allMatchesEnabled = ($page.allMatchesEnabled -and -not $scanTruncated)
        truncated = ($page.truncated -or $scanTruncated); nextOffset = $page.nextOffset; scanTruncated = $scanTruncated
    } }
    if ($null -ne $options.snapshot_id) { $result.snapshot | Add-Member -NotePropertyName rootElement -NotePropertyValue $rootIndex }
    if ($cutoffParents.Count) { $result.snapshot | Add-Member -NotePropertyName subtreeRoots -NotePropertyValue @($cutoffParents.Keys | Sort-Object) }
    if ($options.screenshot -eq $true) {
        if (-not $script:captureAvailable) { Fail 'unsupported_capability' 'Single-window capture is unavailable.' }
        $format = if ($options.screenshot_format) { $options.screenshot_format } else { 'jpeg' }
        $explicitSize = $null -ne $options.screenshot_scale -or $null -ne $options.screenshot_max_edge
        $maxScale = if ($null -ne $options.screenshot_scale) { [double]$options.screenshot_scale } else { 1.0 }
        $maxEdge = if ($null -ne $options.screenshot_max_edge) { [int]$options.screenshot_max_edge } elseif ($explicitSize) { 4096 } else { 1280 }
        $budget = if ($explicitSize) { 900000 } else { 135000 }
        if ($format -cnotin 'png', 'jpeg' -or $maxScale -le 0 -or $maxScale -gt 4 -or $maxEdge -lt 64 -or $maxEdge -gt 4096) {
            Fail 'invalid_input' 'Use jpeg or png, a positive scale up to 4 and an edge between 64 and 4096.'
        }
        try {
            $image = [PortalWindow]::Capture([IntPtr]$state.windowId, [int]$state.pid, ($format -eq 'png'), $maxEdge, $maxScale, $budget)
            $null = Assert-Window $state
            $result | Add-Member -NotePropertyName screenshot -NotePropertyValue @{ mimeType = "image/$format"; data = [Convert]::ToBase64String($image.Data) }
            $result | Add-Member -NotePropertyName imageSize -NotePropertyValue @{ width = $image.Width; height = $image.Height; pixelsPerPoint = ($image.Width / $bounds.Width) }
            $state.hasImage = $true
        } catch {
            if ((Error-Message $_) -notmatch '^capture_unavailable\|(.+)$') { throw }
            $result | Add-Member -NotePropertyName screenshotStatus -NotePropertyValue @{ state = 'unavailable'; message = $Matches[1] }
        }
    }
    Save-Observation $state
    return $result
}

function Get-SavedElement($state, $window, $number) {
    $index = 0
    if (-not [int]::TryParse([string]$number, [ref]$index) -or -not $state.elements.ContainsKey($index)) { Fail 'invalid_input' 'Provide an element index from the current page.' }
    $saved = $state.elements[$index]
    Assert-ElementRecord $saved $window
    return $saved.node
}

function Assert-ElementRecord($saved, $window, [bool] $readOnly = $false) {
    $element = $saved.node
    Assert-SafeElement $element $window
    $props = $element.Current
    if ($props.IsOffscreen -or $props.ProcessId -ne $window.Current.ProcessId -or $props.Name -cne $saved.name -or $props.ControlType.ProgrammaticName -cne $saved.role) { Fail 'target_changed' 'The selected element changed. Observe the window again.' }
    if (-not $readOnly -and -not $props.IsEnabled) { Fail 'target_changed' 'The selected element is disabled.' }
}

function Get-PointElement($state, $window, $x, $y) {
    $horizontal = 0; $vertical = 0
    $bounds = $window.Current.BoundingRectangle
    if (-not $bounds.Equals($state.bounds)) { Fail 'target_changed' 'The window moved since the snapshot.' }
    if (-not [int]::TryParse([string]$x, [ref]$horizontal) -or -not [int]::TryParse([string]$y, [ref]$vertical) -or $horizontal -lt 0 -or $vertical -lt 0 -or $horizontal -ge $bounds.Width -or $vertical -ge $bounds.Height) { Fail 'invalid_input' 'The point must lie inside the observed window.' }
    $point = New-Object System.Windows.Point ($bounds.X + $horizontal), ($bounds.Y + $vertical)
    $element = [System.Windows.Automation.AutomationElement]::FromPoint($point)
    Assert-SafeElement $element $window
    foreach ($saved in $state.elements.Values) {
        if ([System.Windows.Automation.Automation]::Compare($saved.node, $element)) {
            Assert-ElementRecord $saved $window
            if (-not $element.Current.BoundingRectangle.Equals($saved.bounds)) { Fail 'target_changed' 'The control moved since the snapshot.' }
            return $element
        }
    }
    # A screenshot can include controls omitted from a filtered page. Only
    # accept a current, enabled hit inside the same foreground window.
    if ($state.hasImage -and [PortalWindow]::IsForeground([IntPtr]$state.windowId) -and
        $element.Current.ProcessId -eq $state.pid -and $element.Current.IsEnabled -and
        -not $element.Current.IsOffscreen -and $element.Current.BoundingRectangle.Contains($point)) {
        return $element
    }
    Fail 'target_changed' 'Observe with window_id and screenshot:true. Use that same snapshot_id for window coordinates without another read in between.'
}

function Get-ScrollPointElement($state, $window, $x, $y) {
    $horizontal = 0; $vertical = 0
    if (-not $window.Current.BoundingRectangle.Equals($state.bounds)) { Fail 'target_changed' 'The window moved since the snapshot.' }
    if (-not [int]::TryParse([string]$x, [ref]$horizontal) -or -not [int]::TryParse([string]$y, [ref]$vertical) -or $horizontal -lt 0 -or $vertical -lt 0 -or $horizontal -ge $state.bounds.Width -or $vertical -ge $state.bounds.Height) { Fail 'invalid_input' 'The point must lie inside the observed window.' }
    $screenX = $state.bounds.X + $horizontal; $screenY = $state.bounds.Y + $vertical
    $candidates = @($state.elements.Values | Where-Object { $_.bounds.Contains($screenX, $screenY) } | Sort-Object { $_.bounds.Width * $_.bounds.Height })
    if ($candidates.Count -eq 0) { Fail 'target_changed' 'The point has no control on the current observation page.' }
    $saved = $candidates[0]
    Assert-ElementRecord $saved $window
    if (-not $saved.node.Current.BoundingRectangle.Equals($saved.bounds)) { Fail 'target_changed' 'The scroll control moved since the snapshot.' }
    return $saved.node
}

function Request-Foreground([IntPtr]$handle, [int]$processId) {
    if ([PortalWindow]::TryForeground($handle, $processId, $true)) { return }
    # Reapplying Normal can resize snapped windows. Only ask a maximized
    # window's provider to reassert its current state, then retry activation.
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
    if ($null -eq $root -or $root.Current.ProcessId -ne $processId -or -not $root.Current.IsEnabled) {
        Fail 'target_changed' 'The selected window is no longer available.'
    }
    $pattern = $null
    $maximized = [System.Windows.Automation.WindowVisualState]::Maximized
    if ($root.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$pattern) -and $pattern.Current.WindowVisualState -eq $maximized) {
        $pattern.SetWindowVisualState($maximized)
    }
    if (-not [PortalWindow]::TryForeground($handle, $processId, $false)) {
        Fail 'focus_changed' 'Windows refused foreground activation. No input was sent to this window.'
    }
}

function Assert-Foreground($state, $window, $inputData) {
    if ($inputData.foreground -isnot [bool] -or -not $inputData.foreground) { Fail 'foreground_required' 'This action requires explicit foreground:true permission.' }
    if (-not $script:captureAvailable) { Fail 'unsupported_capability' 'Window-targeted input is unavailable.' }
    Request-Foreground ([IntPtr]$state.windowId) $state.pid
    $null = Assert-Window $state
    if (-not $window.Current.BoundingRectangle.Equals($state.bounds)) { Fail 'target_changed' 'The window moved while receiving focus.' }
}

function Get-FocusedElement($state, $window) {
    if ($null -eq $state.focused) { Fail 'target_changed' 'The observation did not contain a safe focused control.' }
    Assert-ElementRecord $state.focused $window
    $focused = Get-TargetFocus $state $window
    if ($null -eq $focused) { Fail 'focus_changed' 'The target window has no unambiguous focused control. Specify an element.' }
    if (-not [System.Windows.Automation.Automation]::Compare($focused, $state.focused.node)) { Fail 'focus_changed' 'The focused control changed since observation.' }
    Assert-SafeElement $focused $window
    return $focused
}

function Test-TextControl($element) {
    $props = $element.Current
    if ($props.ControlType -in [System.Windows.Automation.ControlType]::Edit, [System.Windows.Automation.ControlType]::Document) { return $true }
    # Chromium exposes contenteditable without a textbox role as a Group.
    # Mixed and unsupported attributes do not establish that it is writable.
    if ($props.ControlType -ne [System.Windows.Automation.ControlType]::Group -or $props.FrameworkId -ne 'Chrome' -or -not $props.IsKeyboardFocusable) { return $false }
    $document = $null
    if (-not $element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$document)) { return $false }
    $readOnly = $document.DocumentRange.GetAttributeValue([System.Windows.Automation.TextPattern]::IsReadOnlyAttribute)
    return [object]::Equals($readOnly, $false)
}

function Replace-SelectedText($element, [string] $text, $state, $window) {
    $handle = Get-NativeControl $element $state $window 'Edit'
    if ($handle -ne [IntPtr]::Zero) {
        $state.submitted = $true
        $state.valueMatched = [PortalWindow]::WriteEdit([IntPtr]$state.windowId, [int]$state.pid, $handle, $text, $false)
        return $true
    }
    if (-not (Test-TextControl $element)) { Fail 'unsupported_capability' 'Text input requires an editable text control.' }
    if ($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Group) { return $false }
    $value = $null; $document = $null
    if ($element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$document) -and $document.DocumentRange.GetAttributeValue([System.Windows.Automation.TextPattern]::IsReadOnlyAttribute) -eq $true) { Fail 'unsupported_capability' 'The document is read-only.' }
    if ($element.Current.FrameworkId -eq 'Chrome') { return $false }
    if (-not $element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$value)) { return $false }
    if ($value.Current.IsReadOnly) { Fail 'unsupported_capability' 'The text field is read-only.' }
    if (-not $element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$document)) { return $false }
    $selection = @($document.GetSelection())
    if ($selection.Count -ne 1) { Fail 'unsupported_capability' 'The control does not expose a single editable selection.' }
    $prefix = $document.DocumentRange.Clone()
    $prefix.MoveEndpointByRange([System.Windows.Automation.Text.TextPatternRangeEndpoint]::End, $selection[0], [System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start)
    $suffix = $document.DocumentRange.Clone()
    $suffix.MoveEndpointByRange([System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start, $selection[0], [System.Windows.Automation.Text.TextPatternRangeEndpoint]::End)
    $before = $prefix.GetText(-1); $after = $suffix.GetText(-1)
    if (($before + $selection[0].GetText(-1) + $after) -cne $value.Current.Value) { Fail 'unsupported_capability' 'The provider cannot map the selection to the editable value.' }
    $state.submitted = $true
    $expected = $before + $text + $after
    $value.SetValue($expected)
    $state.valueMatched = Confirm-ControlValue $value $expected
    if (-not $state.valueMatched) { return $true }
    $leading = $before + $text
    $range = $document.DocumentRange.Clone()
    $range.MoveEndpointByRange([System.Windows.Automation.Text.TextPatternRangeEndpoint]::End, $range, [System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start)
    $positions = (New-Object System.Globalization.StringInfo $leading).LengthInTextElements - ([regex]::Matches($leading, "`r`n")).Count
    $null = $range.MoveEndpointByUnit([System.Windows.Automation.Text.TextPatternRangeEndpoint]::End, [System.Windows.Automation.Text.TextUnit]::Character, $positions)
    if ($range.GetText(-1) -ceq $leading) {
        $range.MoveEndpointByRange([System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start, $range, [System.Windows.Automation.Text.TextPatternRangeEndpoint]::End)
        $range.Select()
    }
    return $true
}

function Confirm-ControlValue($pattern, $expected) {
    # UI Automation providers can publish an edit asynchronously. Only
    # repeat the read, never the write.
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $actual = $pattern.Current.Value
        if ($expected -is [double]) {
            $tolerance = [Math]::Min(1e-6 * [Math]::Max(1.0, [Math]::Abs($expected)), 1e-3)
            if ([Math]::Abs($actual - $expected) -le $tolerance) { return $true }
        } elseif ([string]::Equals($actual, $expected, [StringComparison]::Ordinal)) { return $true }
        Start-Sleep -Milliseconds 25
    } while ($timer.ElapsedMilliseconds -lt 500)
    return $false
}

function Action-Result($state, $inputData, [bool] $verified = $false) {
    try {
        $options = [pscustomobject]@{
            query = $state.options.query; offset = $state.options.offset; max_elements = $state.options.max_elements
            screenshot = ($inputData.screenshot -eq $true); screenshot_format = $inputData.screenshot_format
            screenshot_scale = $inputData.screenshot_scale; screenshot_max_edge = $inputData.screenshot_max_edge
        }
        $result = Observe "pid:$($state.pid)" $state.windowId $options $state
        $delivery = if ($script:captureAvailable -and [PortalWindow]::IsForeground([IntPtr]$state.windowId)) { 'foreground' } else { 'background' }
        if ($null -ne $state.valueMatched) { $verified = $state.valueMatched }
        $action = @{ delivery = $delivery; verified = $verified }
        if ($state.valueMatched -eq $false) { $action.verification = @{ state = 'failed'; reason = 'value_mismatch' } }
        $result | Add-Member -NotePropertyName action -NotePropertyValue $action
        return $result
    } catch { Fail 'action_unconfirmed' 'The action was sent but its window could not be read. Check the target before retrying.' }
}

function Invoke-Action($operation, $inputData) {
    $state = Consume-Observation $inputData.snapshot_id
    $window = Assert-Window $state $true
    if ($operation -in @('computer.key', 'computer.hotkey', 'computer.type', 'computer.paste', 'computer.drag') -or
        ($operation -eq 'computer.click' -and ($null -ne $inputData.x -or $inputData.mouse_button -in @('right', 'middle') -or $inputData.count -gt 1 -or $inputData.modifiers)) -or
        ($operation -eq 'computer.scroll' -and $null -ne $inputData.x)) {
        return Invoke-TargetedInput $operation $inputData $state $window
    }
    $element = Get-SavedElement $state $window $inputData.element
    $props = $element.Current
    $pattern = $null
    $verified = $false
    $toggle = $null
    if (($operation -eq 'computer.click' -or $inputData.action -in 'Toggle','Invoke') -and
        $element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) {
        $before = $toggle.Current.ToggleState
    }
    try {
    switch ($operation) {
        'computer.focus' {
            if (-not $props.IsKeyboardFocusable -or -not (Test-TextControl $element)) {
                Fail 'unsupported_capability' 'Select a focusable text field or document.'
            }
            Assert-Foreground $state $window $inputData
            $element.SetFocus()
            $focused = Get-TargetFocus $state $window
            if ($null -eq $focused -or -not [System.Windows.Automation.Automation]::Compare($element, $focused)) {
                Fail 'focus_changed' 'The selected text field did not receive focus.'
            }
            $verified = $true
        }
        'computer.click' {
            if (Invoke-NativeButton $element $state $window) {
            } elseif ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
                $state.submitted = $true
                $pattern.Invoke()
            } elseif ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
                $state.submitted = $true
                $pattern.Select()
            } elseif ($element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
                $state.submitted = $true
                $pattern.Toggle()
            } else {
                # An unhandled element can still be clicked in a foreground
                # window. A failed UI Automation action must never be replayed.
                return Invoke-TargetedInput $operation $inputData $state $window
            }
        }
        'computer.action' {
            $action = $inputData.action
            $available = @(Get-AvailableActions $element)
            if ($action -isnot [string] -or $action -cnotin @('Invoke', 'Select', 'Toggle', 'Expand', 'Collapse', 'ScrollToVisible', 'Increment', 'Decrement') -or $action -cnotin $available) {
                Fail 'unsupported_capability' 'Choose an available action from the selected element.'
            }
            if (($action -in @('Invoke', 'Select', 'Toggle')) -and (Invoke-NativeButton $element $state $window)) { break }
            switch ($action) {
                'Invoke' { $id = [System.Windows.Automation.InvokePattern]::Pattern }
                'Select' { $id = [System.Windows.Automation.SelectionItemPattern]::Pattern }
                'Toggle' { $id = [System.Windows.Automation.TogglePattern]::Pattern }
                'ScrollToVisible' { $id = [System.Windows.Automation.ScrollItemPattern]::Pattern }
                { $_ -in 'Expand', 'Collapse' } { $id = [System.Windows.Automation.ExpandCollapsePattern]::Pattern }
                { $_ -in 'Increment', 'Decrement' } { $id = [System.Windows.Automation.RangeValuePattern]::Pattern }
            }
            if (-not $element.TryGetCurrentPattern($id, [ref]$pattern)) { Fail 'target_changed' 'The action is no longer available.' }
            if ($action -in 'Increment', 'Decrement') {
                $range = $pattern.Current
                $step = $range.SmallChange
                if ($step -le 0 -or [double]::IsNaN($step) -or [double]::IsInfinity($step)) { Fail 'unsupported_capability' 'The control has no usable increment.' }
                $next = $range.Value + $(if ($action -eq 'Increment') { $step } else { -$step })
                if ($next -lt $range.Minimum -or $next -gt $range.Maximum) { Fail 'invalid_input' 'The requested value exceeds the control range.' }
            }
            $state.submitted = $true
            switch ($action) {
                'Invoke' { $pattern.Invoke() }
                'Select' { $pattern.Select() }
                'Toggle' { $pattern.Toggle() }
                'Expand' { $pattern.Expand() }
                'Collapse' { $pattern.Collapse() }
                'ScrollToVisible' { $pattern.ScrollIntoView() }
                { $_ -in 'Increment', 'Decrement' } {
                    $pattern.SetValue($next)
                    $state.valueMatched = Confirm-ControlValue $pattern ([double]$next)
                }
            }
        }
        'computer.set-value' {
            $text = $inputData.value
            Assert-Text $text
            $edit = Get-NativeControl $element $state $window 'Edit'
            $combo = Get-NativeControl $element $state $window 'ComboBox'
            if ($edit -ne [IntPtr]::Zero) {
                $state.submitted = $true
                $state.valueMatched = [PortalWindow]::WriteEdit([IntPtr]$state.windowId, [int]$state.pid, $edit, $text, $true)
            } elseif ($combo -ne [IntPtr]::Zero) {
                $state.submitted = $true
                $state.valueMatched = [PortalWindow]::SelectCombo([IntPtr]$state.windowId, [int]$state.pid, $combo, $text)
            } elseif ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern) -and -not $pattern.Current.IsReadOnly) {
                $state.submitted = $true
                $pattern.SetValue($text)
                $state.valueMatched = Confirm-ControlValue $pattern $text
            } elseif ($element.TryGetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern, [ref]$pattern) -and -not $pattern.Current.IsReadOnly) {
                $number = 0.0
                if (-not [double]::TryParse($text, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$number) -or [double]::IsNaN($number) -or [double]::IsInfinity($number) -or $number -lt $pattern.Current.Minimum -or $number -gt $pattern.Current.Maximum) { Fail 'invalid_input' 'Provide a finite number within the control range.' }
                $state.submitted = $true
                $pattern.SetValue($number)
                $state.valueMatched = Confirm-ControlValue $pattern $number
            } else {
                Fail 'unsupported_capability' 'The selected element does not expose an editable value.'
            }
        }
        'computer.scroll' {
            if ($inputData.direction -cnotin 'up', 'down', 'left', 'right') { Fail 'invalid_input' 'Direction must be up, down, left or right.' }
            $pages = Get-ScrollPages $inputData
            if (-not (Invoke-ControlScroll $element $state $window $inputData.direction $pages)) {
                Assert-Foreground $state $window $inputData
                $point = Element-Point $state $window $inputData.element
                $null = Get-PointElement $state $window $point.x $point.y
                $state.submitted = $true
                [PortalWindow]::Wheel([IntPtr]$state.windowId, [int]$state.pid, $point.x, $point.y, $inputData.direction, [int][Math]::Ceiling($pages))
            }
        }
        default { Fail 'unsupported_capability' 'Unsupported computer action.' }
    }
    if ($null -ne $toggle) {
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while ($toggle.Current.ToggleState -eq $before -and $timer.ElapsedMilliseconds -lt 300) { Start-Sleep -Milliseconds 25 }
        $verified = $toggle.Current.ToggleState -ne $before
    }
    } catch {
        if ($state.submitted) { Fail 'action_unconfirmed' 'The action may have been sent. Check the target before retrying.' }
        throw
    }
    return Action-Result $state $inputData $verified
}

function Element-Point($state, $window, $number) {
    $element = Get-SavedElement $state $window $number
    $bounds = $element.Current.BoundingRectangle
    if (-not $bounds.Equals($state.elements[[int]$number].bounds)) { Fail 'target_changed' 'The control moved since observation.' }
    return @{ x = [int][Math]::Floor($bounds.X - $state.bounds.X + $bounds.Width / 2); y = [int][Math]::Floor($bounds.Y - $state.bounds.Y + $bounds.Height / 2) }
}

function Invoke-TargetedInput($operation, $inputData, $state, $window) {
    $pattern = $null
    try {
        if ($operation -in 'computer.type', 'computer.paste') {
            $text = $inputData.text
            Assert-Text $text
            if ($null -eq $inputData.element -and $inputData.foreground -eq $true) { Assert-Foreground $state $window $inputData }
            if ($null -ne $inputData.element) {
                $element = Get-SavedElement $state $window $inputData.element
                if (Replace-SelectedText $element $text $state $window) { return Action-Result $state $inputData }
            } elseif ($script:captureAvailable) {
                $element = Get-FocusedElement $state $window
                if (Replace-SelectedText $element $text $state $window) { return Action-Result $state $inputData }
            }
            Assert-Foreground $state $window $inputData
            if ($null -ne $inputData.element) {
                $element.SetFocus()
                $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
                Assert-SafeElement $focused $window
                if (-not [System.Windows.Automation.Automation]::Compare($element, $focused)) { Fail 'focus_changed' 'The selected control did not receive keyboard focus.' }
            } else { $element = Get-FocusedElement $state $window }
            if (Replace-SelectedText $element $text $state $window) { return Action-Result $state $inputData }
            $state.submitted = $true
            foreach ($character in $text.ToCharArray()) {
                $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
                Assert-SafeElement $focused $window
                if (-not [System.Windows.Automation.Automation]::Compare($focused, $element)) { Fail 'action_unconfirmed' 'Focus changed during text input. Observe before retrying.' }
                [PortalWindow]::Text([IntPtr]$state.windowId, [int]$state.pid, [string]$character)
            }
        } elseif ($operation -in 'computer.key', 'computer.hotkey') {
            Assert-Foreground $state $window $inputData
            $element = Get-FocusedElement $state $window
            if ($operation -eq 'computer.hotkey') {
                $key = [PortalWindow]::NormalizeHotkey($inputData.key)
                switch ($key) {
                    'ctrl+a' {
                        if ($element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
                            $state.submitted = $true
                            $pattern.DocumentRange.Select()
                        } else {
                            [PortalWindow]::SelectAll([IntPtr]$state.windowId, [int]$state.pid)
                            $state.submitted = $true
                        }
                    }
                    { $_ -in 'ctrl+home', 'ctrl+end' } {
                        if (-not $element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) { Fail 'unsupported_capability' 'The control does not expose a navigable text range.' }
                        $range = $pattern.DocumentRange.Clone()
                        if ($key -eq 'ctrl+home') { $range.MoveEndpointByRange([System.Windows.Automation.Text.TextPatternRangeEndpoint]::End, $range, [System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start) }
                        else { $range.MoveEndpointByRange([System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start, $range, [System.Windows.Automation.Text.TextPatternRangeEndpoint]::End) }
                        $state.submitted = $true
                        $range.Select()
                    }
                    { $_ -in 'ctrl+z', 'ctrl+y', 'ctrl+shift+z' } {
                        [PortalWindow]::EditHistory([IntPtr]$state.windowId, [int]$state.pid, ($key -ne 'ctrl+z'))
                        $state.submitted = $true
                    }
                    default { Fail 'unsupported_capability' 'This shortcut has no safe control-specific implementation.' }
                }
            } else {
                $keys = @{ Enter = 13; 'Return' = 13; Escape = 27; Esc = 27; Tab = 9; Backspace = 8; ArrowUp = 38; Up = 38; ArrowDown = 40; Down = 40; ArrowLeft = 37; Left = 37; ArrowRight = 39; Right = 39; Space = 32; Delete = 46; Insert = 45; Home = 36; End = 35; PageUp = 33; PageDown = 34 }
                $keys['page_up'] = 33
                $keys['page_down'] = 34
                if ($inputData.key -is [string] -and $keys.ContainsKey($inputData.key)) {
                    $state.submitted = $true
                    [PortalWindow]::Key([IntPtr]$state.windowId, [int]$state.pid, $keys[$inputData.key])
                } elseif ($inputData.key -is [string] -and $inputData.key.Length -eq 1 -and -not [char]::IsControl($inputData.key[0])) {
                    $state.submitted = $true
                    [PortalWindow]::Text([IntPtr]$state.windowId, [int]$state.pid, $inputData.key)
                } else { Fail 'unsupported_capability' 'This key is not supported by window-targeted input.' }
            }
        } elseif ($operation -eq 'computer.drag') {
            $start = if ($null -ne $inputData.from_element) { Element-Point $state $window $inputData.from_element } else { @{ x = $inputData.from_x; y = $inputData.from_y } }
            $end = if ($null -ne $inputData.to_element) { Element-Point $state $window $inputData.to_element } else { @{ x = $inputData.to_x; y = $inputData.to_y } }
            Assert-Foreground $state $window $inputData
            $null = Get-PointElement $state $window $start.x $start.y
            $null = Get-PointElement $state $window $end.x $end.y
            $state.submitted = $true
            [PortalWindow]::Drag([IntPtr]$state.windowId, [int]$state.pid, $start.x, $start.y, $end.x, $end.y)
        } else {
            $point = if ($null -ne $inputData.element) { Element-Point $state $window $inputData.element } else { @{ x = $inputData.x; y = $inputData.y } }
            if ($operation -eq 'computer.click' -or $inputData.foreground -eq $true) { Assert-Foreground $state $window $inputData }
            $element = if ($operation -eq 'computer.scroll') { Get-ScrollPointElement $state $window $point.x $point.y } else { Get-PointElement $state $window $point.x $point.y }
            if ($operation -eq 'computer.click') {
                if ($null -ne $inputData.element -and -not [System.Windows.Automation.Automation]::Compare($state.elements[[int]$inputData.element].node, $element)) {
                    Fail 'target_changed' 'The target control no longer owns the selected point.'
                }
                $button = if ($null -eq $inputData.mouse_button) { 'left' } else { $inputData.mouse_button }
                $count = 1; $modifiers = 0
                if ($button -cnotin 'left', 'right', 'middle') { Fail 'invalid_input' 'mouse_button must be left, right, or middle.' }
                if ($null -ne $inputData.count -and (-not [int]::TryParse([string]$inputData.count, [ref]$count) -or $count -lt 1 -or $count -gt 3)) { Fail 'invalid_input' 'count must be 1, 2 or 3.' }
                if ($inputData.modifiers) {
                    foreach ($modifier in ([PortalWindow]::NormalizeHotkey($inputData.modifiers) -split '\+')) {
                        switch ($modifier) { 'ctrl' { $modifiers = $modifiers -bor 8 }; 'shift' { $modifiers = $modifiers -bor 4 }; default { Fail 'unsupported_capability' 'Only ctrl and shift mouse modifiers are supported.' } }
                    }
                }
                if ($button -eq 'left' -and $count -eq 1 -and $modifiers -eq 0 -and $element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
                    $state.submitted = $true
                    $pattern.Invoke()
                } else {
                    $current = Get-PointElement $state $window $point.x $point.y
                    if (-not [System.Windows.Automation.Automation]::Compare($element, $current)) { Fail 'target_changed' 'The point changed before the click.' }
                    $state.submitted = $true
                    [PortalWindow]::Click([IntPtr]$state.windowId, [int]$state.pid, $point.x, $point.y, $button, $count, $modifiers)
                }
            } else {
                $pages = Get-ScrollPages $inputData
                if ($inputData.direction -cnotin 'up', 'down', 'left', 'right') { Fail 'invalid_input' 'Choose a scroll direction.' }
                if (Invoke-ControlScroll $element $state $window $inputData.direction $pages) { return Action-Result $state $inputData }
                Assert-Foreground $state $window $inputData
                $null = Get-PointElement $state $window $point.x $point.y
                $state.submitted = $true
                [PortalWindow]::Wheel([IntPtr]$state.windowId, [int]$state.pid, $point.x, $point.y, $inputData.direction, [int][Math]::Ceiling($pages))
            }
        }
    } catch {
        if ((Error-Message $_) -match '^action_unconfirmed\|') { $state.submitted = $true }
        if ($state.submitted) { Fail 'action_unconfirmed' 'Input may have reached the selected window. Observe before retrying.' }
        throw
    }
    return Action-Result $state $inputData
}

# Resolve localized names from Windows itself. Never run a shortcut, its
# arguments, a shell URI or a model-supplied path.
function Resolve-ShellApplication([string] $name, $items = (New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder').Items()) {
    $paths = @{}
    foreach ($item in $items) {
        $path = [string]$item.ExtendedProperty('System.Link.TargetParsingPath')
        if ($path -notmatch '^[A-Za-z]:\\.+\.exe$') { continue }
        if ($item.Name -ine $name -and [IO.Path]::GetFileNameWithoutExtension($path) -ine $name) { continue }
        if ($item.ExtendedProperty('System.Link.Arguments')) { continue }
        $paths[$path] = $true
    }
    if ($paths.Count -gt 1) { Fail 'app_ambiguous' 'Multiple installed applications match. Use the executable name.' }
    if ($paths.Count) { return @($paths.Keys)[0] }
}

function Find-LaunchTarget([string] $path, [string] $signer, [DateTime] $started = [DateTime]::MinValue) {
    $name = [IO.Path]::GetFileNameWithoutExtension($path)
    $directory = [IO.Path]::GetDirectoryName($path).TrimEnd('\') + '\'
    $candidates = @([Diagnostics.Process]::GetProcessesByName($name) | Where-Object {
        $_.SessionId -eq $script:sessionId -and $_.Id -ne $PID -and $_.Path -and
        ($started -eq [DateTime]::MinValue -or ($_.MainWindowHandle -ne 0 -and $_.StartTime.ToUniversalTime() -ge $started))
    })
    # A signed launcher can delegate to a same-named binary in its installation
    # tree. Check each distinct image once, not every helper process.
    $matching = @(foreach ($image in ($candidates | Group-Object Path)) {
        if ($image.Name -ine $path) {
            if (-not $image.Name.StartsWith($directory, [StringComparison]::OrdinalIgnoreCase)) { continue }
            if (-not $signer) {
                $launcher = Get-AuthenticodeSignature -LiteralPath $path
                if ($launcher.Status -ne 'Valid') { Fail 'permission_denied' 'Cannot verify the installed launcher.' }
                $signer = $launcher.SignerCertificate.Thumbprint
            }
            $signature = Get-AuthenticodeSignature -LiteralPath $image.Name
            if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $signer) {
                Fail 'permission_denied' 'The launcher and client must have the same valid signature.'
            }
        }
        $image.Group
    })
    if (-not $matching.Count) { return }
    $windows = @([PortalWindow]::Windows($true) | Where-Object { $_.Pid -in $matching.Id -and -not $_.OwnerId })
    $owners = @($matching | Where-Object { $_.Id -in $windows.Pid })
    if ($owners.Count -gt 1 -or (-not $owners.Count -and $matching.Count -gt 1)) {
        Fail 'app_ambiguous' 'Multiple processes match. Check computer.apps and select the intended window.'
    }
    if (-not $owners.Count) { return $matching[0] }
    return $owners[0]
}

function Get-LaunchResult($process, [bool] $launched, [bool] $activate, [long] $windowId = 0) {
    if (Is-ProtectedProcess $process.Id) { Fail 'app_launch_failed' 'The application exited or is protected. Check computer.apps.' }
    $target = { $_.pid -eq $process.Id -and (-not $windowId -or $_.id -eq $windowId) }
    $windows = @(Get-Windows "pid:$($process.Id)" | Where-Object $target)
    if ($activate -and $windows.Count) {
        $enabled = @($windows | Where-Object { $_.enabled })
        if ($enabled.Count -eq 1 -and -not [PortalWindow]::IsForeground([IntPtr]$enabled[0].id)) {
            $handle = [IntPtr]$enabled[0].id
            Assert-InputAllowed $process.Id
            [PortalWindow]::CheckResponsive($handle)
            Request-Foreground $handle $process.Id
            $windows = @(Get-Windows "pid:$($process.Id)" | Where-Object $target)
        }
    }
    $delivery = if ($windows | Where-Object { [PortalWindow]::IsForeground([IntPtr]$_.id) }) { 'foreground' } else { 'background' }
    return @{
        app = @{ pid = $process.Id; name = $process.ProcessName }; pid = $process.Id
        launched = $launched; delivery = $delivery
        hasOnScreenWindow = @($windows | Where-Object { -not $_.isMinimized }).Count -gt 0
    }
}

function Open-RunningApp($process, [string] $launcher, [bool] $activate) {
    $windows = @([PortalWindow]::Windows($true) | Where-Object { $_.Pid -eq $process.Id -and -not $_.OwnerId })
    $visible = @($windows | Where-Object { -not $_.Hidden })
    if ($visible.Count -eq 1) { return Get-LaunchResult $process $false $activate $visible[0].Id }
    if (-not $activate) { return Get-LaunchResult $process $false $false }
    if (-not $windows.Count) { Fail 'app_launch_failed' 'The app is running without an identifiable main window. Ask the user to open it. Do not launch again.' }
    if ($windows.Count -gt 1) { Fail 'app_ambiguous' 'Multiple windows match. Check computer.windows and select the intended window.' }
    $main = $windows[0]

    # Ask the app to reopen once. Never force a hidden helper window to show
    # or redirect input to a different process started by the launcher.
    Assert-InputAllowed $process.Id
    $null = [PortalWindow]::Start($launcher, $true)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($process.HasExited) { Fail 'target_changed' 'The background app exited during activation.' }
        $current = @([PortalWindow]::Windows($true) | Where-Object {
            $_.Pid -eq $process.Id -and -not $_.OwnerId -and -not $_.Hidden -and
            ($_.Id -eq $main.Id -or $_.Title -ceq $main.Title)
        })
        if ($current.Count -eq 1) { return Get-LaunchResult $process $false $true $current[0].Id }
        if ($current.Count -gt 1) { Fail 'app_ambiguous' 'Multiple windows opened. Check computer.windows.' }
        Start-Sleep -Milliseconds 100
    } while ($timer.ElapsedMilliseconds -lt 5000)
    Fail 'app_launch_failed' 'No window was confirmed for the original process. Check computer.windows before continuing. Do not launch again.'
}

function Launch-App($name, [bool] $activate) {
    if ($name -isnot [string] -or $name -notmatch '^[\p{L}\p{N} _+().-]{1,100}$' -or $name.Trim() -match '^(\.|$)') { Fail 'invalid_input' 'Use an installed application name without paths or arguments.' }
    $name = $name.Trim() -replace '\.exe$', ''
    $executable = "$name.exe"
    $candidate = $null
    foreach ($root in @('HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths', 'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths')) {
        $key = Get-Item -LiteralPath (Join-Path $root $executable) -ErrorAction SilentlyContinue
        if ($null -ne $key) {
            $candidate = [Environment]::ExpandEnvironmentVariables(([string]$key.GetValue('')).Trim('"'))
            if ($candidate) { break }
        }
    }
    if (-not $candidate -and $name -match '^(?i:notepad|calc|mspaint|explorer)$') { $candidate = Join-Path $env:SystemRoot "System32\$executable" }
    if ($candidate -and [IO.Path]::GetFileName($candidate) -ine $executable) { Fail 'permission_denied' 'The registered executable name does not match.' }
    if (-not $candidate) { $candidate = Resolve-ShellApplication $name }
    if (-not $candidate -or $candidate -notmatch '^[A-Za-z]:\\.+\.exe$' -or -not [IO.File]::Exists($candidate)) { Fail 'unsupported_capability' 'No trusted installed application matches this name.' }
    $signature = Get-AuthenticodeSignature -LiteralPath $candidate
    if ($signature.Status -ne 'Valid') { Fail 'permission_denied' 'The installed application does not have a valid Windows signature.' }
    $baseName = [IO.Path]::GetFileNameWithoutExtension($candidate)
    if ($baseName -match $script:protectedShell -or $baseName -match $script:protectedApps) { Fail 'permission_denied' 'The application is protected.' }
    # This worker never needs Node compatibility when opening an Electron app.
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    $signer = $signature.SignerCertificate.Thumbprint
    $existing = Find-LaunchTarget $candidate $signer
    if ($null -ne $existing) { return Open-RunningApp $existing $candidate $activate }

    $started = [DateTime]::UtcNow
    $processId = [PortalWindow]::Start($candidate, $activate)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if ($null -ne $process) {
            if ($process.MainWindowHandle -ne 0) { break }
        } else {
            # A signed launcher may exit after transferring its UI to a new process.
            $process = Find-LaunchTarget $candidate $signer $started
            if ($null -ne $process) { break }
        }
        Start-Sleep -Milliseconds 100
    } while ($timer.ElapsedMilliseconds -lt 10000)
    if ($null -eq $process) { Fail 'app_launch_failed' 'The launcher exited without an identifiable window process. Check computer.apps before retrying.' }
    return Get-LaunchResult $process $true $activate
}

function Handle($request) {
    $inputData = $request.input
    if ($null -eq $inputData) { $inputData = [pscustomobject]@{} }
    switch ($request.operation) {
        'computer.status' {
            $ready = $script:available
            $capture = $script:captureAvailable
            return @{
                available = $ready; platform = 'windows'; driver = 'uia'; protocolVersion = 1
                supportsScreenshot = $capture; supportsTargetedInput = $ready
                screenshotFormats = @(if ($capture) { 'jpeg'; 'png' })
                supports = @{
                    apps = @{ list = $ready; bundleIds = $false; pids = $ready; launch = $ready }
                    windows = @{ list = $ready; targetById = $ready; targetByIndex = $ready; focus = $ready; moveResize = $false }
                    observation = @{
                        screenshot = $capture; treeDiff = $ready; subtree = $ready; elementFrames = $ready
                        disabledState = $ready; annotatedScreenshot = $false; ocr = $false
                    }
                    actions = @{
                        click = $ready; typeText = $ready; typeTextElement = $ready; pressKey = $ready
                        hotkey = $ready; pasteText = $ready; scroll = $ready; drag = $ready
                        setValue = $ready; performAction = $ready; focus = $ready
                    }
                    surfaces = @{ dialogs = $ready; menus = $false; dock = $false; menubar = $false }
                    input = @{ background = $false; backgroundControls = $ready; globalKeys = $false }
                }
            }
        }
        'computer.apps' {
            Assert-Available
            $apps = @{}
            foreach ($window in [PortalWindow]::Windows($true)) {
                if ($window.Title -match $script:protectedApps -or (Is-ProtectedProcess $window.Pid)) { continue }
                if ($window.Hidden -and $apps.ContainsKey([string]$window.Pid)) { continue }
                try {
                    $process = [System.Diagnostics.Process]::GetProcessById($window.Pid)
                    $entry = @{ name = $process.ProcessName; pid = $process.Id }
                    if ($window.Hidden) { $entry.hasWindow = $false }
                    $apps[[string]$process.Id] = $entry
                } catch { continue }
            }
            $result = @{ apps = @($apps.Values) }
            if ($result.apps.hasWindow -contains $false) {
                $result.next_action = 'For hasWindow:false, use computer.launch with the app name and activate:true once when authorized, then check computer.windows.'
            }
            return $result
        }
        'computer.windows' { return @{ windows = @(Get-Windows $inputData.app) } }
        'computer.observe' {
            return Observe $inputData.app $inputData.window_id $inputData
        }
        'computer.launch' {
            Assert-Available
            return Launch-App $inputData.app ($inputData.activate -eq $true)
        }
        { $_ -in 'computer.focus', 'computer.click', 'computer.action', 'computer.type', 'computer.paste', 'computer.hotkey', 'computer.set-value', 'computer.scroll', 'computer.key', 'computer.drag' } {
            return Invoke-Action $request.operation $inputData
        }
        default { Fail 'unsupported_capability' 'Unknown computer operation.' }
    }
}

while ($null -ne ($line = [Console]::ReadLine())) {
    $id = $null
    try {
        $request = ConvertFrom-Json -InputObject $line
        $id = $request.id
        if ($null -eq $id -or $request.operation -isnot [string]) { Fail 'invalid_input' 'A request id and operation are required.' }
        $result = Handle $request
        $response = @{ id = $id; result = $result }
    } catch {
        $message = Error-Message $_
        if ($message -match '^([a-z_]+)\|(.*)$') { $code = $Matches[1]; $message = $Matches[2] }
        else { $code = 'action_failed'; $message = 'The Windows UI Automation operation failed.' }
        $response = @{ id = $id; error = @{ code = $code; message = $message } }
    }
    [Console]::WriteLine(($response | ConvertTo-Json -Depth 12 -Compress))
}
