using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Free Code")]
[assembly: AssemblyProduct("Free Code")]

internal static class Launcher
{
    [STAThread]
    private static int Main()
    {
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        string log = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Free Code", "launcher.log");
        try
        {
            var start = new ProcessStartInfo {
                FileName = Path.Combine(folder, "node.exe"),
                Arguments = "src/start.mjs --desktop",
                WorkingDirectory = folder,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardErrorEncoding = Encoding.UTF8
            };
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("NODE_PATH");
            start.EnvironmentVariables["FREE_CODE_ICON_HOST"] = "1";
            using (var app = Process.Start(start))
            {
                // Never persist stdout. The single PID is supplied by openApp.
                app.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
                    const string prefix = "window-pid ";
                    int pid;
                    if (e.Data != null && e.Data.StartsWith(prefix, StringComparison.Ordinal)
                        && Int32.TryParse(e.Data.Substring(prefix.Length), out pid) && pid > 0)
                        ThreadPool.QueueUserWorkItem(delegate { WindowIcon.Attach(pid, folder); });
                };
                app.BeginOutputReadLine();
                var tail = new StringBuilder();
                var buffer = new char[4096];
                int n;
                while ((n = app.StandardError.Read(buffer, 0, buffer.Length)) > 0)
                {
                    tail.Append(buffer, 0, n);
                    if (tail.Length > 65536) tail.Remove(0, tail.Length - 65536);
                }
                app.WaitForExit();
                if (tail.Length > 0 || app.ExitCode != 0)
                    WriteLog(log, "Exit " + app.ExitCode + Environment.NewLine + tail);
                if (app.ExitCode != 0) Notify(log);
                return app.ExitCode;
            }
        }
        catch (Exception ex)
        {
            WriteLog(log, ex.ToString());
            Notify(log);
            return 1;
        }
    }

    private static void WriteLog(string log, string text)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(log));
            File.WriteAllText(log, DateTime.Now.ToString("s") + Environment.NewLine + text, Encoding.UTF8);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static void Notify(string log)
    {
        MessageBox.Show("Не удалось запустить Free Code. Переустановите приложение или полностью распакуйте переносимый ZIP.\n\nЖурнал ошибок:\n" + log,
            "Free Code", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }
}

// Chromium --app can upscale the 16 px favicon to the taskbar size. Supply
// both HICONs directly to the new window. Never activate or search other apps.
internal static class WindowIcon
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr LoadImage(IntPtr module, string file, uint type, int width, int height, uint flags);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    private delegate bool VisitWindow(IntPtr window, IntPtr param);
    [DllImport("user32.dll")] private static extern bool EnumWindows(VisitWindow visit, IntPtr param);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder title, int count);
    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr kind, IntPtr icon,
        uint flags, uint timeout, out IntPtr result);

    // On Windows, Edge can immediately hand the fresh profile off to a
    // child msedge.exe. Match only direct children of the process we started.
    // No browser command lines, titles of other apps or profile data are read.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry
    {
        internal int size, usage, id;
        internal IntPtr heap;
        internal int module, threads, parent, priority, flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] internal string name;
    }

    [DllImport("kernel32.dll")] private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool Process32First(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool Process32Next(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);

    private static List<int> ChildBrowsers(int parent)
    {
        var ids = new List<int>();
        var snapshot = CreateToolhelp32Snapshot(2, 0); // TH32CS_SNAPPROCESS
        if (snapshot == new IntPtr(-1)) return ids;
        try {
            var entry = new ProcessEntry { size = Marshal.SizeOf(typeof(ProcessEntry)) };
            if (Process32First(snapshot, ref entry)) do {
                if (entry.parent == parent && (entry.name == "msedge.exe" || entry.name == "chrome.exe"))
                    ids.Add(entry.id);
            } while (Process32Next(snapshot, ref entry));
        } finally { CloseHandle(snapshot); }
        return ids;
    }

    internal static void Attach(int pid, string folder)
    {
        if (TryAttach(pid, folder)) return;
        foreach (var child in ChildBrowsers(pid)) if (TryAttach(child, folder)) return;
    }

    // Edge can report an untitled helper HWND as Process.MainWindowHandle.
    // Inspect captions only for the process launched for this profile.
    private static IntPtr FindWindow(int pid)
    {
        var result = IntPtr.Zero;
        var caption = new StringBuilder(160);
        EnumWindows(delegate(IntPtr window, IntPtr ignored) {
            int owner;
            if (GetWindowThreadProcessId(window, out owner) == 0 || owner != pid || !IsWindowVisible(window))
                return true;
            if (GetWindowText(window, caption, caption.Capacity) == 0) return true;
            string title = caption.ToString();
            if (title != "Free Code" && !title.StartsWith("Free Code - ", StringComparison.Ordinal)) return true;
            result = window;
            return false;
        }, IntPtr.Zero);
        return result;
    }

    private static bool TryAttach(int pid, string folder)
    {
        try {
            using (var browser = Process.GetProcessById(pid)) {
                if (browser.ProcessName != "msedge" && browser.ProcessName != "chrome") return false;
                using (var self = Process.GetCurrentProcess()) {
                    if (browser.StartTime < self.StartTime) return false;
                }
                string path = Path.Combine(folder, "public", "app.ico");
                IntPtr small = IntPtr.Zero, large = IntPtr.Zero;
                for (int i = 0; i < 40 && !browser.HasExited; i++) {
                    Thread.Sleep(300);
                    var window = FindWindow(pid);
                    if (window == IntPtr.Zero) continue;
                    if (small == IntPtr.Zero) {
                        uint dpi = GetDpiForWindow(window);
                        if (dpi == 0) continue;
                        small = Load(path, 16, dpi);
                        large = Load(path, 32, dpi);
                        if (small == IntPtr.Zero || large == IntPtr.Zero) return false;
                    }
                    // The favicon may arrive after the initial page title.
                    Apply(window, pid, 0, small);
                    Apply(window, pid, 1, large);
                }
                return large != IntPtr.Zero;
            }
        } catch (ArgumentException) { } // Browser handed off to an existing profile.
        catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
        catch (EntryPointNotFoundException) { } // Older Windows without per-window DPI.
        return false;
    }

    // The launcher remains alive with its child. Windows releases these two
    // private icon handles on exit. Never destroy the browser's own handles.
    internal static IntPtr Load(string file, int pixels, uint dpi)
    {
        int size = (int)Math.Round(pixels * dpi / 96.0);
        return LoadImage(IntPtr.Zero, file, 1, size, size, 0x10); // IMAGE_ICON, LR_LOADFROMFILE
    }

    internal static void Apply(IntPtr window, int pid, int kind, IntPtr icon)
    {
        int owner;
        if (GetWindowThreadProcessId(window, out owner) == 0 || owner != pid) return;
        IntPtr previous;
        var type = new IntPtr(kind);
        const uint WM_GETICON = 0x7f, WM_SETICON = 0x80, ABORT_IF_HUNG = 2;
        if (SendMessageTimeout(window, WM_GETICON, type, IntPtr.Zero, ABORT_IF_HUNG, 100, out previous) != IntPtr.Zero
            && previous != icon && GetWindowThreadProcessId(window, out owner) != 0 && owner == pid)
            SendMessageTimeout(window, WM_SETICON, type, icon, ABORT_IF_HUNG, 100, out previous);
    }
}
