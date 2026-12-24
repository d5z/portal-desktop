using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using System.Windows.Forms;

// A single interactive task. The client sees opaque choices, never supplies a handle.
// Keep the original window identities in this process until the user decides.
internal static class DesktopTask {
    private delegate bool Visitor(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Bounds bounds);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int count);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder value, int length, out int needed);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
    [StructLayout(LayoutKind.Sequential)] struct Bounds { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint Size, Time; }
    const int DpiPerMonitorV2 = -4, DwmCloaked = 14, ObjectName = 2;
    const uint DesktopReadObjects = 1, RenderFullContent = 2, RootAncestor = 2;

    static string DesktopName(IntPtr handle) {
        var name = new StringBuilder(256);
        int needed;
        if (handle == IntPtr.Zero || !GetUserObjectInformation(handle, ObjectName, name, name.Capacity * sizeof(char), out needed))
            throw new InvalidOperationException();
        return name.ToString();
    }
    static void CheckDesktop() {
        var desktop = OpenInputDesktop(0, false, DesktopReadObjects);
        try {
            if (DesktopName(desktop) != DesktopName(GetThreadDesktop(GetCurrentThreadId())))
                throw new InvalidOperationException();
        } finally { if (desktop != IntPtr.Zero) CloseDesktop(desktop); }
    }
    sealed class Target {
        internal IntPtr Handle, Edit;
        internal int Pid, ThreadId, EditThreadId;
        internal long Started;
        internal string Label;
        internal Rectangle Area;
        internal bool Minimized;
        internal static Target Inspect(IntPtr window, bool includeMinimized) {
            int pid, cloaked;
            Bounds bounds;
            var title = new StringBuilder(1024);
            int tid = GetWindowThreadProcessId(window, out pid);
            bool minimized = IsIconic(window);
            if (tid == 0 || !IsWindowVisible(window) || (minimized && !includeMinimized) ||
                DwmGetWindowAttribute(window, DwmCloaked, out cloaked, sizeof(int)) != 0 || cloaked != 0 ||
                !GetWindowRect(window, out bounds) || GetWindowText(window, title, title.Capacity) == 0 ||
                title.Length == title.Capacity - 1) return null;
            using (var process = Process.GetProcessById(pid)) {
                return new Target { Handle = window, Minimized = minimized, Pid = pid, ThreadId = tid, Started = process.StartTime.ToFileTimeUtc(),
                    Label = process.ProcessName + " · " + title, Area = Rectangle.FromLTRB(bounds.Left, bounds.Top, bounds.Right, bounds.Bottom) };
            }
        }
        internal void Check() {
            CheckDesktop();
            if (Handle == IntPtr.Zero) {
                if (Area != SystemInformation.VirtualScreen) throw new InvalidOperationException();
                return;
            }
            var now = Inspect(Handle, Minimized);
            if (now == null || Pid != now.Pid || ThreadId != now.ThreadId || Started != now.Started ||
                Label != now.Label) throw new InvalidOperationException();
            // Iconic coordinates are not document coordinates. Bind the actual
            // bounds once the same reviewed window has been restored.
            if (Minimized && !now.Minimized) {
                Area = now.Area;
                Minimized = false;
            } else if (Area != now.Area) throw new InvalidOperationException();
        }
    }
    // The overlay never reads screen pixels. Only the user's completed drag
    // supplies a physical rectangle, in the same DPI context as CopyFromScreen.
    sealed class RegionPicker : Form {
        Point? start;
        Rectangle selection;
        internal Rectangle Selected;
        readonly string hint;

        internal RegionPicker(Rectangle desktop, string hint) {
            this.hint = hint;
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            ShowInTaskbar = false;
            TopMost = true;
            Bounds = desktop;
            Cursor = Cursors.Cross;
            BackColor = Color.Black;
            Opacity = 0.35;
            DoubleBuffered = true;
        }
        protected override void OnPaint(PaintEventArgs e) {
            if (start.HasValue) {
                e.Graphics.DrawRectangle(Pens.White, selection);
            } else {
                var center = RectangleToClient(Screen.FromPoint(Cursor.Position).WorkingArea);
                TextRenderer.DrawText(e.Graphics, hint, SystemFonts.MessageBoxFont, center, Color.White,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            }
        }
        protected override void OnMouseDown(MouseEventArgs e) {
            if (e.Button != MouseButtons.Left) { DialogResult = DialogResult.Cancel; return; }
            start = e.Location;
            Capture = true;
            Invalidate();
        }
        Rectangle DragBounds(Point end) {
            var origin = start.Value;
            return Rectangle.FromLTRB(Math.Min(origin.X, end.X), Math.Min(origin.Y, end.Y),
                Math.Max(origin.X, end.X), Math.Max(origin.Y, end.Y));
        }
        protected override void OnMouseMove(MouseEventArgs e) {
            if (!start.HasValue) return;
            selection = DragBounds(e.Location);
            Invalidate();
        }
        protected override void OnMouseUp(MouseEventArgs e) {
            if (!start.HasValue || e.Button != MouseButtons.Left) return;
            Selected = RectangleToScreen(DragBounds(e.Location));
            DialogResult = Selected.Width > 0 && Selected.Height > 0 ? DialogResult.OK : DialogResult.Cancel;
        }
        protected override void OnKeyDown(KeyEventArgs e) {
            if (e.KeyCode == Keys.Escape) DialogResult = DialogResult.Cancel;
        }
        protected override void OnDeactivate(EventArgs e) {
            if (DialogResult == DialogResult.None) DialogResult = DialogResult.Cancel;
            base.OnDeactivate(e);
        }
    }
    [DllImport("dwmapi.dll")] static extern int DwmFlush();
    const int RegionCancelled = 4;
    static void Capture(Target target, long maxBytes, Rectangle? region = null) {
        target.Check();
        var area = region ?? target.Area;
        if (!target.Area.Contains(area)) throw new InvalidOperationException();
        if (area.Width <= 0 || area.Height <= 0 || (long)area.Width * area.Height * 4 > maxBytes)
            throw new InvalidOperationException();
        using (var image = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb)) {
            using (var graphics = Graphics.FromImage(image)) {
                if (target.Handle == IntPtr.Zero) {
                    graphics.CopyFromScreen(area.Location, Point.Empty, area.Size);
                } else {
                    var dc = graphics.GetHdc();
                    try {
                        if (!PrintWindow(target.Handle, dc, RenderFullContent)) throw new InvalidOperationException();
                    } finally { graphics.ReleaseHdc(dc); }
                }
            }
            target.Check();
            using (var data = new MemoryStream()) {
                image.Save(data, ImageFormat.Png);
                if (data.Length > maxBytes) throw new InvalidOperationException();
                target.Check();
                data.WriteTo(Console.OpenStandardOutput());
            }
        }
    }
    private sealed class Paused : Exception {}
    static uint LastEvent() {
        var input = new LastInput {Size = (uint)Marshal.SizeOf(typeof(LastInput))};
        if (!GetLastInputInfo(ref input)) throw new InvalidOperationException();
        return input.Time;
    }
    // Only transfer focus from the approving client to its reviewed window.
    // If Windows refuses activation, keep this same request alive for manual focus.
    static uint ActivateTarget(Target target, int owner) {
        Console.Error.WriteLine("check-target");
        target.Check();
        var foreground = GetForegroundWindow();
        int pid;
        uint last = LastEvent();
        if (foreground != target.Handle) {
            GetWindowThreadProcessId(foreground, out pid);
            if (pid != owner) throw new Paused();
            const int Restore = 9; // SW_RESTORE
            const uint NullMessage = 0; // WM_NULL synchronizes the target input queue
            if (target.Minimized) {
                Console.Error.WriteLine("restore");
                ShowWindow(target.Handle, Restore);
                target.Check();
            }
            if (GetForegroundWindow() == foreground) {
                Console.Error.WriteLine("activate");
                if (SetForegroundWindow(target.Handle)) Message(target.Handle, NullMessage);
            }
            // GetForegroundWindow may briefly be null during a window switch.
            // Never activate again or take focus from an unrelated application.
            bool manual = false;
            while ((foreground = GetForegroundWindow()) != target.Handle) {
                if (foreground != IntPtr.Zero) {
                    GetWindowThreadProcessId(foreground, out pid);
                    if (pid != owner) throw new Paused();
                    if (!manual) {
                        Console.Write('M'); // Manual focus signal for window-access.ts
                        Console.Out.Flush();
                        manual = true;
                    }
                }
                target.Check();
                Thread.Sleep(50);
            }
            if (manual) last = LastEvent();
        }
        Console.Error.WriteLine("focus");
        target.Check();
        if (target.Minimized) throw new Paused();
        // Some hosts activate their frame without restoring a child focus.
        // Only focus the original unique editor, never override another control.
        if (target.Edit != IntPtr.Zero) {
            var info = new GuiInfo { Size = Marshal.SizeOf(typeof(GuiInfo)) };
            int thread;
            if (!GetGUIThreadInfo(target.EditThreadId, ref info) || info.Active != target.Handle)
                throw new Paused();
            if (info.Focus == target.Handle || info.Focus == IntPtr.Zero) {
                if (Editor(target, out thread) != target.Edit || thread != target.EditThreadId ||
                    GetForegroundWindow() != target.Handle || LastEvent() != last) throw new Paused();
                AutomationElement.FromHandle(target.Edit).SetFocus();
            }
        }
        Console.Error.WriteLine("verify-control");
        return last;
    }
    static void Scroll(Target target, ScrollAmount amount, int owner) {
        uint last = ActivateTarget(target, owner);
        // For a bound editor, use its own UI thread for focus verification.
        // UI Automation's global focused element can still describe the desktop.
        if (target.Edit != IntPtr.Zero) {
            const int lineUp = 0, lineDown = 1, pageUp = 2, pageDown = 3;
            int direction = amount == ScrollAmount.SmallDecrement ? lineUp :
                amount == ScrollAmount.SmallIncrement ? lineDown :
                amount == ScrollAmount.LargeDecrement ? pageUp : pageDown;
            CheckEditor(target, EditorPoint(target.Edit, 50, 50), last, false);
            if ((Message(target.Edit, ScrollText, direction) >> 16) == 0) throw new InvalidOperationException();
            return;
        }
        var document = AutomationElement.FocusedElement;
        if (document == null || document.Current.ProcessId != target.Pid || document.Current.IsPassword ||
            !document.Current.IsEnabled || document.Current.IsOffscreen) throw new InvalidOperationException();
        if (document.Current.ControlType != ControlType.Document) throw new InvalidOperationException();
        var root = AutomationElement.FromHandle(target.Handle);
        var walker = TreeWalker.RawViewWalker;
        var ancestor = document;
        while (ancestor != null && !Automation.Compare(ancestor, root)) ancestor = walker.GetParent(ancestor);
        if (ancestor == null) throw new InvalidOperationException();
        var scroll = (ScrollPattern)document.GetCurrentPattern(ScrollPattern.Pattern);
        if (!scroll.Current.VerticallyScrollable) throw new InvalidOperationException();
        var point = document.GetClickablePoint();
        var hit = new Point((int)point.X, (int)point.Y);
        if (!Automation.Compare(document, AutomationElement.FocusedElement)) throw new Paused();
        target.Check();
        if (GetAncestor(WindowFromPoint(hit), RootAncestor) != target.Handle ||
            GetForegroundWindow() != target.Handle || last != LastEvent()) throw new Paused();
        scroll.Scroll(ScrollAmount.NoAmount, amount);
    }
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visitor visitor, IntPtr data);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowUnicode(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Bounds bounds);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(int thread, ref GuiInfo info);
    [StructLayout(LayoutKind.Sequential)] struct GuiInfo {
        public int Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public Bounds CaretBounds;
    }
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr SendMessageTimeout(IntPtr target, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr SendMessageTimeout(IntPtr target, uint message, IntPtr wParam, string text, uint flags, uint timeout, out IntPtr result);
    const int WindowStyle = -16, Multiline = 4, Uppercase = 8, Lowercase = 0x10,
        Password = 0x20, ReadOnly = 0x800, NumberOnly = 0x2000;
    const uint ScrollText = 0xb5, GetDialogCode = 0x87, HasSetSel = 0x8, WantsChars = 0x80, GetLineCount = 0xba,
        GetSelection = 0xb0, ReplaceSelection = 0xc2, GetPasswordChar = 0xd2,
        GetTextLength = 0x0e, GetLimitText = 0xd5;
    const uint AbortIfHung = 2, MessageTimeoutMs = 1000;
    sealed class Instruction {
        public int? index { get; set; }
        public string hint { get; set; }
        public int? xPercent { get; set; }
        public int? yPercent { get; set; }
        public string text { get; set; }
    }
    // A document may run on another UI thread of the selected application.
    // Bind the actual editor thread separately and keep the same process and root.
    static IntPtr Editor(Target target, out int editorThread) {
        IntPtr found = IntPtr.Zero;
        int foundThread = 0;
        EnumChildWindows(target.Handle, delegate(IntPtr child, IntPtr unused) {
            int pid;
            int thread = GetWindowThreadProcessId(child, out pid);
            if (thread == 0 || pid != target.Pid || GetAncestor(child, RootAncestor) != target.Handle ||
                !IsWindowVisible(child) || !IsWindowEnabled(child) || !IsWindowUnicode(child)) return true;
            int style = GetWindowLong(child, WindowStyle);
            if ((style & (Multiline | Password | ReadOnly | Uppercase | Lowercase | NumberOnly)) != Multiline)
                return true;
            // Standard and rich editors can have different class names. Require
            // both the edit protocol and a selectable text provider.
            const uint editable = HasSetSel | WantsChars;
            if ((Message(child, GetDialogCode) & editable) != editable ||
                Message(child, GetLineCount) < 1 || Message(child, GetLimitText) < 1 ||
                Message(child, GetPasswordChar) != 0) return true;
            var element = AutomationElement.FromHandle(child);
            var info = element.Current;
            object pattern;
            if (info.ProcessId != pid || info.IsPassword || !info.IsEnabled || !info.IsKeyboardFocusable ||
                (info.ControlType != ControlType.Edit && info.ControlType != ControlType.Document) ||
                !element.TryGetCurrentPattern(TextPattern.Pattern, out pattern) ||
                ((TextPattern)pattern).SupportedTextSelection == SupportedTextSelection.None) return true;
            if (found != IntPtr.Zero) {
                found = IntPtr.Zero;
                return false;
            }
            found = child;
            foundThread = thread;
            return true;
        }, IntPtr.Zero);
        editorThread = found == IntPtr.Zero ? 0 : foundThread;
        return found;
    }
    static long Message(IntPtr editor, uint message, int parameter = 0, int position = 0) {
        IntPtr result;
        if (SendMessageTimeout(editor, message, new IntPtr(parameter), new IntPtr(position),
            AbortIfHung, MessageTimeoutMs, out result) == IntPtr.Zero) throw new InvalidOperationException();
        return result.ToInt64();
    }
    static int Caret(IntPtr editor) {
        uint range = unchecked((uint)Message(editor, GetSelection));
        if (range == uint.MaxValue || (range >> 16) != (range & 0xffff)) throw new InvalidOperationException();
        return (int)(range & 0xffff);
    }
    static Point EditorPoint(IntPtr editor, int x, int y) {
        Bounds bounds;
        if (x < 0 || x >= 100 || y < 0 || y >= 100 ||
            !GetClientRect(editor, out bounds) || bounds.Right <= 0 || bounds.Bottom <= 0)
            throw new InvalidOperationException();
        var point = new Point(bounds.Right * x / 100, bounds.Bottom * y / 100);
        if (!ClientToScreen(editor, ref point)) throw new InvalidOperationException();
        return point;
    }
    static void CheckEditor(Target target, Point hit, uint last, bool requireCaret) {
        var info = new GuiInfo { Size = Marshal.SizeOf(typeof(GuiInfo)) };
        target.Check();
        int thread;
        if (Editor(target, out thread) != target.Edit || thread != target.EditThreadId ||
            !GetGUIThreadInfo(thread, ref info) || info.Active != target.Handle ||
            info.Focus != target.Edit || info.Capture != IntPtr.Zero || info.MenuOwner != IntPtr.Zero ||
            info.MoveSize != IntPtr.Zero || WindowFromPoint(hit) != target.Edit ||
            GetForegroundWindow() != target.Handle || LastEvent() != last) throw new Paused();
        if (requireCaret) {
            var caret = new Point(info.CaretBounds.Left, info.CaretBounds.Top);
            if (info.Caret != target.Edit || !ClientToScreen(target.Edit, ref caret) ||
                WindowFromPoint(caret) != target.Edit) throw new Paused();
        }
    }
    // No global pointer, input hooks, keystrokes or clipboard. A command can address
    // only the original, focused multiline edit control in the selected window.
    static int Edit(Target target, int owner, Instruction input, bool click) {
        uint last = ActivateTarget(target, owner);
        var editor = target.Edit;
        if (editor == IntPtr.Zero || Message(editor, GetPasswordChar) != 0) return 1;
        var point = EditorPoint(editor, click ? input.xPercent.Value : 50, click ? input.yPercent.Value : 50);
        CheckEditor(target, point, last, !click);
        int caret = Caret(editor);
        long length = Message(editor, GetTextLength);
        if (!click && (String.IsNullOrWhiteSpace(input.text) ||
            Array.Exists(input.text.ToCharArray(), Char.IsControl) ||
            length + input.text.Length >= ushort.MaxValue ||
            length + input.text.Length > Message(editor, GetLimitText))) return 1;
        // Position the caret without activating a link or embedded object.
        TextPattern text = null;
        TextPatternRange range = null;
        if (click) {
            text = (TextPattern)AutomationElement.FromHandle(editor).GetCurrentPattern(TextPattern.Pattern);
            range = text.RangeFromPoint(new System.Windows.Point(point.X, point.Y));
            if (range.CompareEndpoints(TextPatternRangeEndpoint.Start, range, TextPatternRangeEndpoint.End) != 0)
                return 1;
        }
        CheckEditor(target, point, last, !click);
        if (Caret(editor) != caret || LastEvent() != last) throw new Paused();
        try {
            if (click) {
                Console.Error.WriteLine("position");
                range.Select();
                Caret(editor);
                var selection = text.GetSelection();
                if (selection.Length != 1 || !selection[0].Compare(range)) return 3;
            } else {
                IntPtr result;
                if (SendMessageTimeout(editor, ReplaceSelection, new IntPtr(1), input.text, AbortIfHung,
                    MessageTimeoutMs, out result) == IntPtr.Zero || Caret(editor) != caret + input.text.Length ||
                    Message(editor, GetTextLength) != length + input.text.Length) return 3;
            }
            return 0;
        } catch (InvalidOperationException) { return 3; } // Effect unknown. Do not replay.
    }
    [MTAThread]
    static int Main(string[] args) {
        try {
            if (!SetProcessDpiAwarenessContext(new IntPtr(DpiPerMonitorV2))) return 1;
            CheckDesktop();
            Console.InputEncoding = new UTF8Encoding(false, true);
            Console.OutputEncoding = new UTF8Encoding(false);
            string action = args[0];
            int owner = int.Parse(args[1]);
            var windows = new List<Target>();
            if (action == "captureDesktop" || action == "captureRegion") {
                windows.Add(new Target {Area = SystemInformation.VirtualScreen});
            } else {
                EnumWindows(delegate(IntPtr window, IntPtr unused) {
                    try {
                        var entry = Target.Inspect(window, action != "captureWindow");
                        if (entry == null || entry.Pid == owner) return true;
                        if (action != "captureWindow") {
                            entry.Edit = Editor(entry, out entry.EditThreadId);
                            if (entry.Edit == IntPtr.Zero && (action == "clickEditor" || action == "typeText"))
                                return true;
                        }
                        windows.Add(entry);
                    } catch (ElementNotAvailableException) {
                    } catch (System.ComponentModel.Win32Exception) {
                    } catch (ArgumentException) {
                    } catch (InvalidOperationException) {}
                    return true;
                }, IntPtr.Zero);
            }
            var labels = windows.ConvertAll(w => w.Label ?? "");
            Console.WriteLine(new JavaScriptSerializer().Serialize(labels));
            Console.Out.Flush();
            var input = new JavaScriptSerializer().Deserialize<Instruction>(Console.ReadLine());
            var target = windows[input.index.Value];
            // A waiting control step loses its authority as soon as the owner exits.
            var watch = new Thread(delegate() { Console.ReadLine(); Environment.Exit(1); });
            watch.IsBackground = true;
            watch.Start();
            switch (action) {
                case "clickEditor": return Edit(target, owner, input, true);
                case "typeText": return Edit(target, owner, input, false);
                case "captureRegion":
                    Rectangle region;
                    target.Check();
                    using (var picker = new RegionPicker(target.Area, input.hint)) {
                        if (picker.ShowDialog() != DialogResult.OK) return RegionCancelled;
                        region = picker.Selected;
                    }
                    // Wait until the overlay has left the compositor.
                    Marshal.ThrowExceptionForHR(DwmFlush());
                    Capture(target, long.Parse(args[2]), region);
                    break;
                case "captureWindow":
                case "captureDesktop": Capture(target, long.Parse(args[2])); break;
                case "scrollUp": Scroll(target, ScrollAmount.SmallDecrement, owner); break;
                case "scrollDown": Scroll(target, ScrollAmount.SmallIncrement, owner); break;
                case "pageUp": Scroll(target, ScrollAmount.LargeDecrement, owner); break;
                case "pageDown": Scroll(target, ScrollAmount.LargeIncrement, owner); break;
                default: return 1;
            }
            return 0;
        } catch (Paused) { return 2; } // Paused exit code in window-access.ts.
        catch (Exception) { return 1; }
    }
}
