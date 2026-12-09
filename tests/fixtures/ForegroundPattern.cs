// Interactive Windows test fixture. Only its own window is activated or painted.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

class ForegroundPattern : Form {
    delegate void WinEvent(IntPtr hook, uint evt, IntPtr hwnd, int obj, int child, uint thread, uint time);
    [DllImport("user32")] static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, WinEvent callback, uint pid, uint tid, uint flags);
    [DllImport("user32")] static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, IntPtr pid);
    [DllImport("kernel32")] static extern uint GetCurrentThreadId();
    [DllImport("user32")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32")] static extern bool SetProcessDPIAware();

    readonly List<string> events = new List<string>();
    readonly WinEvent observer;
    IntPtr foregroundHook, showHook;
    readonly string image;
    readonly Timer timer = new Timer { Interval = 100 };
    readonly DateTime deadline = DateTime.UtcNow.AddMinutes(3);
    readonly Color left = Color.FromArgb(19, 162, 91), right = Color.FromArgb(194, 43, 173);
    bool ready;

    ForegroundPattern(string path) {
        image = path;
        observer = Observe;
        Text = "Portal screenshot regression fixture";
        ClientSize = new Size(240, 100);
        StartPosition = FormStartPosition.CenterScreen;
        // This second top-level window owns the incident coordinate. Even though
        // both windows have the same process name, only the foreground one is the target.
        var outside = new Form { Text="Outside target", FormBorderStyle=FormBorderStyle.None,
            StartPosition=FormStartPosition.Manual, Bounds=new Rectangle(199,974,24,24), ShowInTaskbar=false, TopMost=true };
        outside.MouseDown += delegate { File.AppendAllText(image + ".outside", "down\n"); };
        var editor = new TextBox { Visible=false, Multiline=true, AcceptsReturn=true, Bounds=new Rectangle(100,38,120,52) };
        editor.TextChanged += delegate { File.WriteAllText(image + ".edit", editor.Text); };
        Controls.Add(editor);
        FormClosed += delegate { outside.Dispose(); };
        Shown += delegate {
            outside.Show();
            // A background test runner does not inherit the foreground input queue.
            uint foreground = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
            uint current = GetCurrentThreadId();
            bool attached = foreground != current && AttachThreadInput(current, foreground, true);
            try { SetForegroundWindow(Handle); Activate(); }
            finally { if (attached) AttachThreadInput(current, foreground, false); }
            Refresh();
            timer.Start();
        };
        timer.Tick += delegate {
            if (DateTime.UtcNow > deadline) throw new Exception("Timed out waiting for foreground or capture");
            if (!ready) {
                if (GetForegroundWindow() != Handle) return;
                Point origin = PointToScreen(new Point(104, 42));
                if (GetAncestor(WindowFromPoint(origin), 2) != Handle) return;
                if (Screen.PrimaryScreen.Bounds.Contains(211,986) &&
                    GetAncestor(WindowFromPoint(new Point(211,986)), 2) != outside.Handle)
                    return;
                // Wait for the desktop compositor to present the painted frame.
                using (var baseline = new Bitmap(32, 16))
                using (var g = Graphics.FromImage(baseline)) {
                    g.CopyFromScreen(origin, Point.Empty, baseline.Size);
                    if (baseline.GetPixel(0, 0).ToArgb() != left.ToArgb() ||
                        baseline.GetPixel(31, 0).ToArgb() != right.ToArgb()) return;
                }
                foregroundHook = SetWinEventHook(3, 3, IntPtr.Zero, observer, 0, 0, 0);
                showHook = SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, observer, 0, 0, 0);
                if (foregroundHook == IntPtr.Zero || showHook == IntPtr.Zero) throw new Exception("Window observer unavailable");
                Console.WriteLine("READY " + origin.X + "," + origin.Y + ",32,16");
                ready = true;
            } else if (foregroundHook == IntPtr.Zero) {
                if (File.Exists(image + ".close")) Close();
                if (File.Exists(image + ".change-focus") && !editor.Visible) {
                    editor.Show();
                    if (!editor.Focus()) throw new Exception("Could not focus the test editor");
                    File.WriteAllText(image + ".editor-focused", "ready");
                }
            } else if (File.Exists(image + ".done")) {
                if (GetForegroundWindow() != Handle || events.Count != 0)
                    throw new Exception("Unexpected window events: " + String.Join(", ", events));
                using (Bitmap png = new Bitmap(image)) {
                    if (png.Width != 32 || png.Height != 16) throw new Exception("Wrong region");
                    for (int y = 0; y < png.Height; y++)
                        for (int x = 0; x < png.Width; x++)
                            if (png.GetPixel(x, y).ToArgb() != (x < 16 ? left : right).ToArgb())
                                throw new Exception("Wrong pixel at " + x + "," + y + ": got " + png.GetPixel(x, y)
                                    + ", expected " + (x < 16 ? left : right));
                }
                Console.WriteLine("PASS 512 pixels, no foreground change or foreign window shown");
                UnhookWinEvent(foregroundHook);
                UnhookWinEvent(showHook);
                foregroundHook = showHook = IntPtr.Zero;
            }
        };
    }

    void Observe(IntPtr hook, uint evt, IntPtr hwnd, int obj, int child, uint thread, uint time) {
        if (hwnd == Handle) return;
        if (evt == 3 || (obj == 0 && child == 0 && GetAncestor(hwnd, 2) == hwnd))
            events.Add((evt == 3 ? "foreground " : "show ") + hwnd);
    }

    protected override void WndProc(ref Message m) {
        // Record delivery at the destination, independently of the tool result.
        if (image != null && (m.Msg == 0x201 || m.Msg == 0x202 || m.Msg == 0x203 ||
            (m.Msg == 0x200 && m.WParam.ToInt32() == 1) ||
            m.Msg == 0x100 || m.Msg == 0x101 || m.Msg == 0x102))
            File.AppendAllText(image + ".input", m.Msg + " " + m.WParam.ToInt64() + " " + m.LParam.ToInt64() + "\n");
        base.WndProc(ref m);
    }

    protected override void OnPaint(PaintEventArgs e) {
        using (Brush a = new SolidBrush(left), b = new SolidBrush(right)) {
            e.Graphics.FillRectangle(a, 0, 0, 120, ClientSize.Height);
            e.Graphics.FillRectangle(b, 120, 0, ClientSize.Width - 120, ClientSize.Height);
        }
    }
    [STAThread] static int Main(string[] args) {
        SetProcessDPIAware();
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
        using (var form = new ForegroundPattern(args[0])) {
            try { Application.Run(form); return 0; }
            catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
            finally {
                UnhookWinEvent(form.foregroundHook);
                UnhookWinEvent(form.showHook);
            }
        }
    }
}
