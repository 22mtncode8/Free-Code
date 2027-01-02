// Compile twice. Only Setup carries the portable payload. Uninstall runs from
// a temporary copy so it never needs elevation, a shell command or a reboot.
using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: AssemblyProduct("Free Code")]
#if UNINSTALL
[assembly: AssemblyTitle("Free Code Uninstaller")]
#else
[assembly: AssemblyTitle("Free Code Setup")]
#endif

internal static class Setup
{
    const string Name = "Free Code";
    const string Launcher = "Free Code.exe";
    const string Removal = "Uninstall.exe";
    const string Ledger = "free-code.install";
    const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\FreeCode";
    static readonly string Version = Assembly.GetExecutingAssembly().GetName().Version.ToString(3);
    static readonly bool Russian = System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "ru";
    static string Folder, Programs, Desktop;
    static bool Verify;
    static bool Updating = false;
#if !UNINSTALL
    static int UpdatePid;
#endif

    static string T(string ru, string en) { return Russian ? ru : en; }
    static string InApp(string file) { return Path.Combine(Folder, file); }

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Verify = args.Length == 2 && args[0] == "--verify";
#if !UNINSTALL
        Updating = args.Length == 2 && args[0] == "--update";
        bool verifyUpdate = args.Length == 3 && args[0] == "--verify-update";
        if (verifyUpdate) Verify = Updating = true;
        if (Updating && (!Int32.TryParse(args[verifyUpdate ? 2 : 1], out UpdatePid) || UpdatePid <= 0)) return 2;
#endif
        try {
            if (Verify) {
                // A build test can only touch its own empty fixture under TEMP.
                var fixture = new DirectoryInfo(Path.GetFullPath(args[1]));
                if (!fixture.Exists || !fixture.Name.StartsWith("free-code-release-", StringComparison.Ordinal)
                    || !String.Equals(fixture.Parent.FullName.TrimEnd('\\'), Path.GetTempPath().TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)
                    || !File.Exists(Path.Combine(fixture.FullName, ".check-setup"))) return 2;
                Ordinary(fixture.FullName);
                Folder = Path.Combine(fixture.FullName, "Installed", Name);
                Programs = Path.Combine(fixture.FullName, "Menu");
                Desktop = Path.Combine(fixture.FullName, "Desktop");
            } else {
                Folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", Name);
                Programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                Desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            }
#if UNINSTALL
            if (!Verify && String.Equals(Application.ExecutablePath, InApp(Removal), StringComparison.OrdinalIgnoreCase)) {
                if (args.Length != 0) return 2;
                string helper = Path.Combine(Path.GetTempPath(), "Free-Code-Remove-" + Guid.NewGuid().ToString("N") + ".exe");
                File.Copy(Application.ExecutablePath, helper);
                Process.Start(new ProcessStartInfo(helper) { WorkingDirectory=Path.GetTempPath(), UseShellExecute=false });
                return 0;
            }
#endif
            if (!Verify && !Updating && args.Length != 0) return 2;
            using (var mutex = new Mutex(false, @"Local\FreeCodeSetup-" + (Verify ? "Check" : "User"))) {
                try { if (!mutex.WaitOne(0)) throw new IOException(T("Установка уже выполняется.", "Setup is already running.")); }
                catch (AbandonedMutexException) { }
                try {
#if UNINSTALL
                    if (!Verify && MessageBox.Show(T("Удалить Free Code? Чаты, модели и проекты сохранятся.",
                        "Remove Free Code? Your chats, models and projects will be kept."), Name,
                        MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return 0;
                    Uninstall();
                    if (!Verify) MessageBox.Show(T("Приложение удалено.", "Free Code has been removed."), Name);
#else
                    if (Verify) {
                        if (Updating) WaitForApp();
                        Install(!Updating);
                    }
                    else return ShowInstaller();
#endif
                } finally { mutex.ReleaseMutex(); }
            }
            return 0;
        } catch (Exception ex) {
            if (!Verify) MessageBox.Show(ex.Message, Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
            if (Verify) Console.Error.WriteLine(ex);
            return 1;
        }
    }

    static void Ordinary(string path)
    {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new IOException(T("Ссылки в папке установки не поддерживаются.", "Links in the installation folder are unsupported."));
    }

    static string Digest(Stream input)
    {
        using (var hash = SHA256.Create())
            return BitConverter.ToString(hash.ComputeHash(input)).Replace("-", "");
    }

    // Only operate on the exact contents originally installed. Never derive
    // deletion paths from the manifest, and do not follow junctions.
    static string Inventory(string root, string dir)
    {
        Ordinary(dir);
        var text = new StringBuilder();
        foreach (var item in Directory.GetFileSystemEntries(dir).OrderBy(f => f, StringComparer.Ordinal)) {
            Ordinary(item);
            if (item == Path.Combine(root, Ledger)) continue;
            string relative = item.Substring(root.Length + 1);
            if (Directory.Exists(item)) text.AppendLine(relative + "/").Append(Inventory(root, item));
            else using (var stream = File.OpenRead(item)) text.AppendLine(Digest(stream) + "  " + relative);
        }
        return text.ToString();
    }

    static void CheckOwned(string path)
    {
        string contents = Inventory(path, path);
        if (!File.Exists(Path.Combine(path, Launcher)) || !File.Exists(Path.Combine(path, Removal))
            || !File.Exists(Path.Combine(path, Ledger)) || File.ReadAllText(Path.Combine(path, Ledger)) != contents)
            throw new IOException(T("Папка приложения изменена. Сохраните свои файлы отдельно и восстановите исходный состав папки.",
                "The app folder has changed. Back up your files separately and restore the original folder contents.") + "\n" + path);
        foreach (string exe in new [] {Launcher, "node.exe"}) {
            using (File.Open(Path.Combine(path, exe), FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { }
        }
    }

    static void CheckRegistration()
    {
        if (Verify) return;
        using (var key = Registry.CurrentUser.OpenSubKey(Key)) {
            if (key != null && !String.Equals(key.GetValue("InstallLocation") as string, Folder, StringComparison.OrdinalIgnoreCase))
                throw new IOException(T("Эта запись Windows принадлежит другой установке.", "A different installation owns this Windows entry."));
        }
    }

    static void Shortcut(string dir, bool create)
    {
        if (String.IsNullOrEmpty(dir)) throw new IOException(T("Папка ярлыков недоступна.", "Shortcut folder unavailable."));
        if (create) Directory.CreateDirectory(dir);
        if (Verify && Directory.Exists(dir)) Ordinary(dir);
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
        foreach (var name in new [] {Name, Name + " (Windows)"}) {
            string file = Path.Combine(dir, name + ".lnk");
            bool exists = File.Exists(file);
            if (!exists && !create) continue;
            if (exists) Ordinary(file);
            dynamic link;
            try {
                link = shell.CreateShortcut(file);
                if (exists && (!String.Equals((string)link.TargetPath, InApp(Launcher), StringComparison.OrdinalIgnoreCase)
                    || (string)link.Description != "Free Code · Windows")) continue;
            } catch (System.Runtime.InteropServices.COMException) {
                if (exists) continue;
                throw;
            }
            if (!create) { File.Delete(file); continue; }
            link.TargetPath = InApp(Launcher);
            link.Description = "Free Code · Windows";
            link.WorkingDirectory = Folder;
            link.Arguments = "";
            link.IconLocation = InApp(Launcher) + ",0";
            link.Save();
            return;
        }
        if (create) throw new IOException(T("Оба имени ярлыка уже заняты.", "Both shortcut names are already in use."));
    }

#if UNINSTALL
    static void Uninstall()
    {
        CheckRegistration();
        Ordinary(Path.GetDirectoryName(Folder));
        CheckOwned(Folder);
        string previous = Folder + ".remove-" + Guid.NewGuid().ToString("N");
        Directory.Move(Folder, previous);
        try {
            CheckOwned(previous);
            Shortcut(Desktop, false);
            Shortcut(Programs, false);
            if (!Verify) Registry.CurrentUser.DeleteSubKey(Key, false);
        } catch {
            Directory.Move(previous, Folder);
            throw;
        }
        Directory.Delete(previous, true);
    }
#else
    static void WaitForApp()
    {
        if (!Directory.Exists(Folder)) throw new IOException(T("Установленная программа не найдена.", "The installed app was not found."));
        // Hold one process handle: a reused PID must never target another app.
        Process app = null;
        try { app = Process.GetProcessById(UpdatePid); }
        catch (ArgumentException) { } // The app may already have shut down.
        using (app) {
            if (app != null && !app.HasExited) {
                string executable;
                try { executable = app.MainModule.FileName; }
                catch (InvalidOperationException) {
                    if (!app.HasExited) throw;
                    executable = null;
                }
                if (executable != null && !String.Equals(executable, InApp("node.exe"), StringComparison.OrdinalIgnoreCase))
                    throw new IOException(T("Процесс не принадлежит этой установке Free Code.", "The process does not belong to this Free Code installation."));
                if (!app.WaitForExit(60000))
                    throw new IOException(T("Free Code ещё работает. Завершите задачи и повторите обновление.", "Free Code is still running. Finish its tasks and retry the update."));
            }
        }
        // The launcher exits just after Node. Never kill processes to free files.
        var timer = Stopwatch.StartNew();
        while (true) {
            try {
                foreach (string exe in new [] {Launcher, "node.exe"})
                    using (File.Open(InApp(exe), FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { }
                break;
            } catch (IOException) {
                if (timer.ElapsedMilliseconds >= 15000)
                    throw new IOException(T("Файлы Free Code ещё используются. Закройте другие окна программы и повторите обновление.", "Free Code files are still in use. Close its other windows and retry the update."));
                Thread.Sleep(200);
            }
        }
    }

    static Stream Resource(string name)
    {
        return Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
    }

    static void Extract(string stage)
    {
        const string prefix = Name + "/";
        using (var input = Resource("app.zip")) {
            if (Digest(input) != Release.PayloadHash) throw new InvalidDataException(T("Повреждён установщик.", "Corrupt installer."));
            input.Position = 0;
            using (var zip = new ZipArchive(input, ZipArchiveMode.Read)) {
                foreach (var entry in zip.Entries) {
                    if (!entry.FullName.StartsWith(prefix, StringComparison.Ordinal)) throw new InvalidDataException();
                    if (entry.FullName.EndsWith("/", StringComparison.Ordinal)) continue;
                    string relative = entry.FullName.Substring(prefix.Length);
                    if (relative.Contains(":") || relative.Contains("\\") || relative.Split('/').Any(s=>s=="." || s==".." || s==""))
                        throw new InvalidDataException();
                    string file = Path.GetFullPath(Path.Combine(stage, relative));
                    if (!file.StartsWith(stage + "\\", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    using (var source = entry.Open())
                    using (var target = new FileStream(file, FileMode.CreateNew, FileAccess.Write)) source.CopyTo(target);
                }
            }
        }
        using (var source = Resource(Removal))
        using (var target = new FileStream(Path.Combine(stage, Removal), FileMode.CreateNew, FileAccess.Write)) source.CopyTo(target);
        File.WriteAllText(Path.Combine(stage, Ledger), Inventory(stage, stage));
    }

    static void Install(bool desktop)
    {
        CheckRegistration();
        string parent = Path.GetDirectoryName(Folder);
        Directory.CreateDirectory(parent);
        Ordinary(parent);
        bool update = Directory.Exists(Folder);
        if (update) CheckOwned(Folder);
        string stage = Folder + ".stage-" + Guid.NewGuid().ToString("N");
        string previous = Folder + ".old-" + Guid.NewGuid().ToString("N");
        Directory.CreateDirectory(stage);
        try {
            Extract(stage);
            if (update) Directory.Move(Folder, previous);
            try {
                Directory.Move(stage, Folder);
                try {
                    Shortcut(Programs, true);
                    if (!Updating) Shortcut(Desktop, desktop);
                    if (!Verify) using (var key = Registry.CurrentUser.CreateSubKey(Key)) {
                        key.SetValue("DisplayName", Name);
                        key.SetValue("DisplayVersion", Version);
                        key.SetValue("InstallLocation", Folder);
                        key.SetValue("DisplayIcon", InApp(Launcher));
                        key.SetValue("UninstallString", "\"" + InApp(Removal) + "\"");
                        key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                        key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    }
                } catch {
                    Directory.Move(Folder, stage);
                    if (!update) {
                        Shortcut(Programs, false);
                        Shortcut(Desktop, false);
                    }
                    throw;
                }
            } catch {
                if (update) Directory.Move(previous, Folder);
                throw;
            }
            if (update) {
                CheckOwned(previous);
                Directory.Delete(previous, true);
            }
        } finally { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
    }

    static int ShowInstaller()
    {
        var title = Updating ? T("Обновление Free Code", "Free Code Update") : T("Установка Free Code", "Free Code Setup");
        using (var form = new Form {
            Text=title, ClientSize=new Size(530,325), Font=new Font("Segoe UI", 10),
            StartPosition=FormStartPosition.CenterScreen, FormBorderStyle=FormBorderStyle.FixedDialog,
            MaximizeBox=false, MinimizeBox=false, BackColor=Color.FromArgb(21,21,23), ForeColor=Color.White,
            Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath), AutoScaleMode=AutoScaleMode.Dpi
        }) {
            var heading = new Label {Text=Name, AutoSize=true, Left=26, Top=22, Font=new Font("Segoe UI",24,FontStyle.Bold)};
            var version = new Label {Text="v" + Version + "   /   Windows x64", AutoSize=true, Left=32, Top=76, ForeColor=Color.Silver};
            var status = new Label {Text=T("Установка для текущего пользователя", "Install for the current user"), Left=32, Top=119, Width=470};
            var dir = new Label {Text=Folder, Left=32, Top=146, Width=470, Height=42, AutoEllipsis=true, ForeColor=Color.Silver};
            var desktop = new CheckBox {Text=T("Создать ярлык на рабочем столе", "Create a desktop shortcut"), Left=32, Top=196, AutoSize=true, Checked=true};
            var progress = new ProgressBar {Left=32, Top=199, Width=462, Height=6, Style=ProgressBarStyle.Marquee, Visible=false};
            var cancel = new Button {Text=T("Отмена","Cancel"), Left=192, Top=251, Width=122, Height=40, FlatStyle=FlatStyle.Flat};
            var action = new Button {Text=T("Установить","Install"), Left=328, Top=251, Width=166, Height=40, ForeColor=Color.Black, BackColor=Color.White, FlatStyle=FlatStyle.Flat};
            form.Controls.AddRange(new Control[]{heading,version,status,dir,desktop,progress,cancel,action});
            form.AcceptButton=action;
            form.CancelButton=cancel;
            bool busy=false, installed=false;
            int result=0;
            if (Updating) desktop.Visible=false;
            form.FormClosing += delegate(object sender, FormClosingEventArgs e) { e.Cancel=busy; };
            cancel.Click += delegate { form.Close(); };
            action.Click += async delegate {
                if (installed) {
                    try {
                        Process.Start(new ProcessStartInfo(InApp(Launcher)) {WorkingDirectory=Folder, UseShellExecute=false});
                        form.Close();
                    } catch (Exception ex) { MessageBox.Show(ex.Message,title); }
                    return;
                }
                bool makeLink=desktop.Checked;
                busy=true;
                desktop.Visible=action.Enabled=cancel.Enabled=false;
                progress.Visible=true;
                status.Text=Updating ? T("Ожидаем закрытия Free Code и обновляем…", "Waiting for Free Code to close and updating…")
                    : T("Проверяем и распаковываем файлы…","Checking and extracting files…");
                try {
                    await Task.Run(delegate {
                        if (Updating) WaitForApp();
                        Install(makeLink);
                    });
                    installed=true;
                    result=0;
                    status.Text=T("Приложение установлено", "Installation complete");
                    cancel.Text=T("Закрыть","Close");
                    action.Text=T("Запустить","Launch");
                    if (Updating) {
                        Process.Start(new ProcessStartInfo(InApp(Launcher)) {WorkingDirectory=Folder, UseShellExecute=false});
                        busy=false;
                        form.Close();
                    }
                } catch (Exception ex) {
                    result=1;
                    status.Text=installed ? T("Обновление установлено. Повторите запуск.", "Update installed. Retry launching the app.")
                        : T("Закройте Free Code и повторите установку.", "Close Free Code and retry.");
                    MessageBox.Show(form, ex.Message, title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    desktop.Visible=!Updating;
                    if (Updating && !installed) action.Text=T("Повторить", "Retry");
                } finally {
                    busy=progress.Visible=false;
                    action.Enabled=cancel.Enabled=true;
                }
            };
            if (Updating) form.Shown += delegate { action.PerformClick(); };
            Application.Run(form);
            return result;
        }
    }
#endif
}
