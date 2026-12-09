using System;
using System.Runtime.InteropServices;

// Tries the input routes a script could use against the foreground window and
// prints each Win32 result. Inside the AppContainer sandbox UIPI must block all.
class SandboxInput {
    [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

    static void Main() {
        var target = GetForegroundWindow();
        Console.WriteLine("post-click=" + PostMessage(target, 0x201, (IntPtr)1, (IntPtr)((8 << 16) | 8)) + " err=" + Marshal.GetLastWin32Error());
        PostMessage(target, 0x202, IntPtr.Zero, (IntPtr)((8 << 16) | 8));
        IntPtr result;
        Console.WriteLine("send-char=" + SendMessageTimeout(target, 0x102, (IntPtr)'Z', (IntPtr)1, 2, 1000, out result) + " err=" + Marshal.GetLastWin32Error());
        // F24 has no default meaning, so a stray key cannot alter another application.
        var down = new INPUT { type = 1, u = new UNION { ki = new KEYBDINPUT { vk = 0x87 } } };
        var up = new INPUT { type = 1, u = new UNION { ki = new KEYBDINPUT { vk = 0x87, flags = 2 } } };
        Console.WriteLine("sendinput=" + SendInput(2, new[] { down, up }, Marshal.SizeOf(typeof(INPUT))));
    }
}
