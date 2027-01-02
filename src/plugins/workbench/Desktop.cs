using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

// A single short-lived process owns both the escape key and the input queue.
// The GUI thread stays responsive during network waits, inference and drags.
public static class FreeCodeDesktop {
    const int HotKeyId = 0x4643, Escape = 0x1B;
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd, int id);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    static readonly ManualResetEvent stopping = new ManualResetEvent(false);
    static readonly ManualResetEvent ready = new ManualResetEvent(false);
    static readonly BlockingCollection<string> requests = new BlockingCollection<string>(1);
    static Thread gui;
    static Exception failure;
    static int closing;

    public static void SetDpi() {
        try {
            if (SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return;
        } catch (EntryPointNotFoundException) {}
        SetProcessDPIAware();
    }

    sealed class Overlay : Form {
        readonly Rectangle target;
        readonly string caption;
        readonly bool rtl;
        public Overlay(Rectangle bounds, string caption, bool rtl) {
            target = bounds;
            this.caption = caption;
            this.rtl = rtl;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            ShowInTaskbar = false;
            TopMost = true;
            BackColor = TransparencyKey = Color.Lime;
            Bounds = bounds;
        }
        // WinForms can clamp a window's size. A cropped or displaced overlay
        // must never be treated as a working indicator for that monitor.
        public bool FitsDisplay { get { return Bounds == target && ClientSize == target.Size; } }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams {
            get {
                var p = base.CreateParams;
                // WS_EX_NOACTIVATE | TOOLWINDOW | LAYERED | TRANSPARENT.
                p.ExStyle |= 0x08000000 | 0x80 | 0x80000 | 0x20;
                return p;
            }
        }
        protected override void WndProc(ref Message m) {
            if (m.Msg == 0x84) { m.Result = new IntPtr(-1); return; } // HTTRANSPARENT
            if (m.Msg == 0x21) { m.Result = new IntPtr(3); return; }  // MA_NOACTIVATE
            if (m.Msg == 0x312 && m.WParam.ToInt32() == HotKeyId) { Stop(true); return; }
            // Stale coordinates are unsafe after a display reconfiguration.
            if (m.Msg == 0x7E || (m.Msg == 0x2E0 && ready.WaitOne(0))) Stop(false);
            base.WndProc(ref m);
        }
        protected override void OnFormClosed(FormClosedEventArgs e) {
            Stop(false);
            base.OnFormClosed(e);
        }
        protected override void OnPaint(PaintEventArgs e) {
            PaintFrame(e.Graphics, ClientSize);
        }
        void PaintFrame(Graphics g, Size area) {
            float scale = Math.Max(1f, g.DpiX / 96f);
            int edge = (int)Math.Ceiling(3 * scale);
            g.FillRectangle(Brushes.White, 0, 0, area.Width, edge);
            g.FillRectangle(Brushes.White, 0, area.Height - edge, area.Width, edge);
            g.FillRectangle(Brushes.White, 0, 0, edge, area.Height);
            g.FillRectangle(Brushes.White, area.Width - edge, 0, edge, area.Height);
            int pad = (int)(15 * scale);
            int gap = (int)(9 * scale);
            var flags = TextFormatFlags.NoPrefix | TextFormatFlags.WordBreak |
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter;
            if (rtl) flags |= TextFormatFlags.RightToLeft;
            using (var font = new Font("Segoe UI", 13 * scale, FontStyle.Bold, GraphicsUnit.Pixel)) {
                var size = TextRenderer.MeasureText(g, caption, font, new Size(Math.Max(1, area.Width - pad * 4), 0), flags);
                int width = size.Width + pad * 2, height = size.Height + gap * 2;
                int left = (area.Width - width) / 2, top = gap + edge, arc = Math.Min(height, pad * 2);
                using (var outline = new GraphicsPath())
                using (var bg = new SolidBrush(Color.FromArgb(20, 20, 22)))
                using (var pen = new Pen(Color.White, scale)) {
                    outline.AddArc(left, top, arc, arc, 180, 90);
                    outline.AddArc(left + width - arc, top, arc, arc, 270, 90);
                    outline.AddArc(left + width - arc, top + height - arc, arc, arc, 0, 90);
                    outline.AddArc(left, top + height - arc, arc, arc, 90, 90);
                    outline.CloseFigure();
                    g.FillPath(bg, outline);
                    g.DrawPath(pen, outline);
                }
                TextRenderer.DrawText(g, caption, font, new Rectangle(left, top, width, height), Color.White, flags);
            }
        }
    }

    static void Stop(bool escape) {
        if (Interlocked.Exchange(ref closing, 1) != 0) return;
        stopping.Set();
        try { if (escape) Console.Out.WriteLine("ESC"); }
        catch (System.IO.IOException) {}
        finally { requests.CompleteAdding(); }
    }

    static void ShowGuard(string text, bool rtl) {
        var windows = new List<Overlay>();
        IntPtr hotkey = IntPtr.Zero;
        try {
            SetDpi();
            foreach (var screen in Screen.AllScreens) {
                var form = new Overlay(screen.Bounds, text, rtl);
                windows.Add(form);
                form.Show();
                form.Bounds = screen.Bounds;
                form.Update();
                if (!form.Visible || !form.FitsDisplay) throw new InvalidOperationException("Screen indicator unavailable.");
            }
            if (windows.Count == 0 || !RegisterHotKey(windows[0].Handle, HotKeyId, 0x4000, Escape))
                throw new InvalidOperationException("Esc is unavailable. Desktop control was not started.");
            hotkey = windows[0].Handle;
            using (var timer = new System.Windows.Forms.Timer()) {
                timer.Interval = 30;
                timer.Tick += delegate {
                    if (stopping.WaitOne(0)) Application.ExitThread();
                    foreach (var window in windows) {
                        if (window.IsDisposed || !window.Visible || !window.FitsDisplay) Stop(false);
                    }
                };
                timer.Start();
                ready.Set();
                Application.Run();
            }
        } catch (Exception ex) { failure = ex; }
        finally {
            Stop(false);
            ready.Set();
            if (hotkey != IntPtr.Zero) UnregisterHotKey(hotkey, HotKeyId);
            foreach (var window in windows) window.Dispose();
        }
    }

    static void ReadCommands() {
        try {
            string line;
            while ((line = Console.In.ReadLine()) != null && !stopping.WaitOne(0))
                requests.Add(line);
        } catch (InvalidOperationException) {}
        catch (System.IO.IOException) {}
        finally { Stop(false); }
    }

    public static void Start(string text, bool rtl) {
        var reader = new Thread(ReadCommands) { IsBackground = true };
        reader.Start();
        gui = new Thread(new ThreadStart(delegate { ShowGuard(text, rtl); })) { IsBackground = true };
        gui.SetApartmentState(ApartmentState.STA);
        gui.Start();
        if (!ready.WaitOne(12000)) throw new TimeoutException("Screen indicator did not start.");
        if (failure != null) throw failure;
        RequireLive();
    }

    public static string Next() {
        string line;
        if (!requests.TryTake(out line, Timeout.Infinite) || stopping.WaitOne(0)) return null;
        return line;
    }

    public static void Shutdown() {
        Stop(false);
        if (gui != null && gui.IsAlive) gui.Join(1500);
    }

    public static void RequireLive() {
        if (gui == null || !gui.IsAlive || stopping.WaitOne(0))
            throw new OperationCanceledException("Desktop control stopped.");
    }

    public static bool Interrupted { get { return stopping.WaitOne(0); } }

    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, UIntPtr wparam, IntPtr lparam, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder title, int size);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flag);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);

    [StructLayout(LayoutKind.Sequential)] struct Keyboard {
        public ushort vk, scan;
        public uint flags, time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Sequential)] struct Mouse {
        public int x, y;
        public uint data, flags, time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Explicit)] struct Payload {
        [FieldOffset(0)] public Keyboard keyboard;
        [FieldOffset(0)] public Mouse mouse;
    }
    [StructLayout(LayoutKind.Sequential)] struct Input {
        public uint type;
        public Payload payload;
    }
    [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint count, Input[] inputs, int size);
    static readonly int inputSize = Marshal.SizeOf(typeof(Input));

    static string ReadTitle(IntPtr handle) {
        var title = new StringBuilder(4096);
        GetWindowText(handle, title, title.Capacity);
        return title.ToString();
    }
    public static string Title() { return ReadTitle(GetForegroundWindow()); }
    [StructLayout(LayoutKind.Sequential)] struct WindowRect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out WindowRect rect);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr deviceContext, uint flags);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    public sealed class WindowShot {
        public Rectangle Area;
        public byte[] Png;
        public string Frame;
    }

    static Rectangle CaptureRect(IntPtr handle, string title, uint owner) {
        RequireWindow(handle, title);
        WindowRect rect;
        uint process, affinity;
        if (GetWindowThreadProcessId(handle, out process) == 0 || process == 0 || process != owner)
            throw new InvalidOperationException("The selected window changed owner.");
        if (!IsWindowVisible(handle)) throw new InvalidOperationException("The selected window is hidden.");
        if (IsIconic(handle)) throw new InvalidOperationException("The selected window is minimized.");
        if (!GetWindowRect(handle, out rect)) throw new InvalidOperationException("Cannot read window bounds.");
        if (!GetWindowDisplayAffinity(handle, out affinity) || affinity != 0)
            throw new InvalidOperationException("Window capture is protected or unavailable.");
        var bounds = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
        if (bounds.Width < 1 || bounds.Height < 1 || (long)bounds.Width * bounds.Height > 30000000)
            throw new InvalidOperationException("Invalid window size.");
        return bounds;
    }

    // The guard retains this reference privately, outside the model's
    // arguments. Match the complete window and virtual desktop, including a
    // change in the clipped origin between the observation and user approval.
    static string FrameId(IntPtr handle, uint owner, Rectangle bounds) {
        return handle.ToInt64() + ":" + owner + ":" + bounds + ":" + SystemInformation.VirtualScreen;
    }
    public static void RequireFrame(IntPtr handle, string title, string frame) {
        if (String.IsNullOrEmpty(frame)) return; // manual desktop command
        uint owner;
        GetWindowThreadProcessId(handle, out owner);
        var bounds = CaptureRect(handle, title, owner);
        if (!String.Equals(FrameId(handle, owner, bounds), frame, StringComparison.Ordinal))
            throw new InvalidOperationException("The observed window or screen geometry changed. Inspect the window again.");
    }

    // Only the foreground HWND can supply pixels. A crop from the display
    // can include unrelated windows even when focus and geometry are stable.
    // PrintWindow runs in the bounded helper process, never on the guard UI.
    public static WindowShot CaptureWindow(string title) {
        var handle = GetForegroundWindow();
        uint owner;
        GetWindowThreadProcessId(handle, out owner);
        var bounds = CaptureRect(handle, title, owner);
        var visible = Rectangle.Intersect(bounds, SystemInformation.VirtualScreen);
        if (visible.Width < 1 || visible.Height < 1)
            throw new InvalidOperationException("Window is outside the visible desktop.");
        using (var pixels = new Bitmap(bounds.Width, bounds.Height, System.Drawing.Imaging.PixelFormat.Format24bppRgb)) {
            using (var canvas = Graphics.FromImage(pixels)) {
                canvas.Clear(Color.Black);
                var dc = canvas.GetHdc();
                try {
                    if (!PrintWindow(handle, dc, 0))
                        throw new InvalidOperationException("The selected window could not be captured.");
                } finally { canvas.ReleaseHdc(dc); }
            }
            if (CaptureRect(handle, title, owner) != bounds || Rectangle.Intersect(bounds, SystemInformation.VirtualScreen) != visible)
                throw new InvalidOperationException("Window moved during capture.");
            var area = new Rectangle(visible.Left - bounds.Left, visible.Top - bounds.Top, visible.Width, visible.Height);
            using (var image = pixels.Clone(area, pixels.PixelFormat))
            using (var buffer = new System.IO.MemoryStream()) {
                // Some hardware-accelerated apps report success with an empty
                // image. Decline that capture rather than falling back to the desktop.
                bool painted = false;
                int first = image.GetPixel(0, 0).ToArgb();
                for (int y = 0; y < image.Height && !painted; y += Math.Max(1, image.Height / 40))
                    for (int x = 0; x < image.Width; x += Math.Max(1, image.Width / 40))
                        if (image.GetPixel(x, y).ToArgb() != first) { painted = true; break; }
                if (!painted) throw new InvalidOperationException("The selected window returned an empty image.");
                image.Save(buffer, System.Drawing.Imaging.ImageFormat.Png);
                if (buffer.Length > 36L * 1024 * 1024) throw new InvalidOperationException("Screenshot is too large.");
                RequireWindow(handle, title);
                return new WindowShot { Area = visible, Png = buffer.ToArray(), Frame = FrameId(handle, owner, bounds) };
            }
        }
    }
    static void RequireWindow(IntPtr handle, string title) {
        RequireLive();
        if (handle == IntPtr.Zero || handle != GetForegroundWindow() || String.IsNullOrWhiteSpace(title)
            || !String.Equals(ReadTitle(handle), title, StringComparison.Ordinal))
            throw new InvalidOperationException("The active window changed. Check its title.");
    }

    public static void Focus(IntPtr handle, string title) {
        RequireLive();
        if (ReadTitle(handle) != title) throw new InvalidOperationException("The window title changed.");
        if (handle == GetForegroundWindow()) { RequireWindow(handle, title); return; }
        if (IsIconic(handle)) ShowWindow(handle, 9);
        RequireLive();
        if (!SetForegroundWindow(handle)) throw new InvalidOperationException("Windows denied foreground activation. The user may be interacting with another window.");
        // Activation across input queues is asynchronous. WM_NULL waits for
        // the target's prior activation message, bounded without attaching queues.
        // https://devblogs.microsoft.com/oldnewthing/20161118-00/?p=94745
        UIntPtr ignored;
        if (SendMessageTimeout(handle, 0, UIntPtr.Zero, IntPtr.Zero, 2, 500, out ignored) == IntPtr.Zero)
            throw new InvalidOperationException("Window did not acknowledge activation within 500 ms.");
        RequireWindow(handle, title);
    }
    static void RequirePoint(IntPtr handle, string title, Point point, bool cursor) {
        RequireWindow(handle, title);
        Point actual;
        if (cursor && (!GetCursorPos(out actual) || actual != point))
            throw new InvalidOperationException("The pointer moved.");
        var target = WindowFromPoint(point);
        if (target == IntPtr.Zero || GetAncestor(target, 2) != handle)
            throw new InvalidOperationException("The point is outside the active window or covered.");
    }
    static void Move(IntPtr handle, string title, Point point) {
        RequirePoint(handle, title, point, false);
        RequireLive();
        if (!SetCursorPos(point.X, point.Y)) throw new InvalidOperationException("Windows blocked cursor movement.");
        RequirePoint(handle, title, point, true);
    }
    static Input MouseEvent(uint flags, int data) {
        var result = new Input();
        result.payload.mouse.flags = flags;
        result.payload.mouse.data = unchecked((uint)data);
        return result;
    }
    static void RequireNoModifiers() {
        // Never release a mouse button or modifier that the user held first.
        foreach (int key in new int[] { 1, 2, 4, 16, 17, 18, 91, 92 }) {
            if (GetAsyncKeyState(key) < 0) throw new InvalidOperationException("Release held buttons and modifier keys.");
        }
    }

    public static void Pointer(string action, string title, int x, int y, int toX, int toY, string button, int count, int steps, string frame) {
        var start = new Point(x, y);
        var end = new Point(toX, toY);
        var area = SystemInformation.VirtualScreen;
        if (!area.Contains(start) || (action == "drag" && !area.Contains(end)))
            throw new InvalidOperationException("Coordinates outside desktop.");
        var handle = GetForegroundWindow();
        RequireFrame(handle, title, frame);
        RequireNoModifiers();
        if (action == "drag") RequirePoint(handle, title, end, false);
        Move(handle, title, start);
        if (action == "move") return;
        RequireFrame(handle, title, frame);
        if (action == "scroll") {
            RequireLive();
            if (SendInput(1, new Input[] { MouseEvent(2048, 120 * steps) }, inputSize) != 1)
                throw new InvalidOperationException("Windows blocked scrolling.");
            return;
        }
        uint down = button == "right" ? 8u : 2u;
        var press = MouseEvent(down, 0);
        var release = MouseEvent(down * 2, 0);
        if (action == "click") {
            for (int i = 0; i < count; ++i) {
                RequirePoint(handle, title, start, true);
                if (i > 0) RequireFrame(handle, title, frame);
                RequireNoModifiers();
                RequireLive();
                uint sent = SendInput(2, new Input[] { press, release }, inputSize);
                if (sent == 1) SendInput(1, new Input[] { release }, inputSize);
                if (sent != 2) throw new InvalidOperationException("Windows blocked click.");
            }
        } else if (action == "drag") {
            RequireNoModifiers();
            RequireLive();
            if (SendInput(1, new Input[] { press }, inputSize) != 1)
                throw new InvalidOperationException("Windows blocked drag.");
            try {
                for (int i = 1; i <= 24; ++i) {
                    if (stopping.WaitOne(12)) throw new OperationCanceledException();
                    Move(handle, title, new Point(x + (toX - x) * i / 24, y + (toY - y) * i / 24));
                }
            } finally {
                if (SendInput(1, new Input[] { release }, inputSize) != 1)
                    throw new InvalidOperationException("Windows blocked mouse release.");
            }
        }
    }

    static Input Key(ushort code, bool up, bool unicode) {
        var input = new Input { type = 1 };
        if (unicode) input.payload.keyboard.scan = code;
        else input.payload.keyboard.vk = code;
        input.payload.keyboard.flags = (up ? 2u : 0u) | (unicode ? 4u : 0u);
        return input;
    }

    static void SendKeys(IntPtr handle, string title, Input[] keys) {
        RequireNoModifiers();
        RequireWindow(handle, title);
        uint sent = SendInput((uint)keys.Length, keys, inputSize);
        if (sent == keys.Length) return;
        // A short write may include only a prefix of a chord. Release exactly
        // its unmatched downs, in reverse order, even after cancellation.
        var held = new Stack<Input>();
        for (int i = 0; i < sent; i++) {
            if ((keys[i].payload.keyboard.flags & 2) != 0) held.Pop();
            else held.Push(keys[i]);
        }
        while (held.Count > 0) {
            var up = held.Pop();
            up.payload.keyboard.flags |= 2;
            SendInput(1, new Input[] { up }, inputSize);
        }
        throw new InvalidOperationException("Windows blocked keyboard input.");
    }
    public static void Chord(string title, ushort[] keys) {
        var inputs = new Input[2 * keys.Length];
        for (int i = 0; i < keys.Length; i++) {
            if (keys[i] == Escape) throw new InvalidOperationException("Esc is reserved for stopping Free Code.");
            inputs[i] = Key(keys[i], false, false);
            inputs[inputs.Length - i - 1] = Key(keys[i], true, false);
        }
        SendKeys(GetForegroundWindow(), title, inputs);
    }
    public static void Type(string title, string text) {
        var handle = GetForegroundWindow();
        for (int start = 0; start < text.Length;) {
            int end = Math.Min(text.Length, start + 16);
            if (end < text.Length && Char.IsHighSurrogate(text[end - 1])) end++;
            var inputs = new Input[2 * (end - start)];
            for (int i = 0; i < inputs.Length; ++i)
                inputs[i] = Key(text[start + i / 2], i % 2 == 1, true);
            SendKeys(handle, title, inputs);
            start = end;
            if (stopping.WaitOne(5)) throw new OperationCanceledException();
        }
    }
}
