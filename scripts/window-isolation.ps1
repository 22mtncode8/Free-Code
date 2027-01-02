# Two synthetic forms, no user input, no on-disk screenshots.
$ErrorActionPreference = 'Stop'
$source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\src\plugins\workbench\Desktop.cs'))
$probe = @'
public sealed class FreeCodeCaptureCover : Form {
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get { var p = base.CreateParams; p.ExStyle |= 0x08000000; return p; }
    }
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
}
'@
Add-Type -TypeDefinition ($source + [Environment]::NewLine + $probe) -ReferencedAssemblies System.Windows.Forms,System.Drawing,System.Core
[FreeCodeDesktop]::SetDpi()
$target = [Windows.Forms.Form]::new()
$cover = [FreeCodeCaptureCover]::new()
try {
    $name = 'FC window probe ' + [Guid]::NewGuid().ToString('N')
    $target.Text = $name
    $target.StartPosition = 'Manual'
    $target.Size = [Drawing.Size]::new(330,260)
    $target.Location = [Drawing.Point]::new(65,85)
    $target.BackColor = [Drawing.Color]::FromArgb(22,171,89)
    # A hidden console's initial startup show mode can affect its first form.
    # Explicitly show the disposable GUI, keeping the console hidden.
    $target.Show()
    $target.Hide()
    $target.Show()
    [Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 180
    $target.Activate()
    $target.Update()
    [Windows.Forms.Application]::DoEvents()
    if (!$target.Visible) { throw 'Synthetic target did not open.' }
    $shownForeground = [FreeCodeDesktop]::GetForegroundWindow() -eq $target.Handle
    [FreeCodeDesktop]::Start('Free Code - window isolation test - Esc to stop', $false)
    [Windows.Forms.Application]::DoEvents()
    if ([FreeCodeDesktop]::GetForegroundWindow() -ne $target.Handle) { throw ('Synthetic window did not keep focus. Active on show = ' + $shownForeground) }
    $sample = $target.PointToScreen([Drawing.Point]::new(140,90))
    $cover.Text = 'FC test overlay'
    $cover.StartPosition = 'Manual'
    $cover.Size = [Drawing.Size]::new(110,100)
    $cover.Location = [Drawing.Point]::new(($sample.X - 55),($sample.Y - 50))
    $cover.FormBorderStyle = [Windows.Forms.FormBorderStyle]::None
    $cover.BackColor = [Drawing.Color]::Magenta
    $cover.ShowInTaskbar = $false
    $cover.TopMost = $true
    $cover.Show($target)
    $cover.Update()
    [Windows.Forms.Application]::DoEvents()
    if ([FreeCodeDesktop]::GetForegroundWindow() -eq $cover.Handle) {
        $target.Activate()
        [Windows.Forms.Application]::DoEvents()
    }
    if ([FreeCodeDesktop]::GetForegroundWindow() -ne $target.Handle) { throw 'Synthetic target was deactivated by overlay.' }
    if ([FreeCodeDesktop]::Title() -cne $name) { throw 'Synthetic title mismatch.' }
    if ([FreeCodeCaptureCover]::WindowFromPoint($sample) -ne $cover.Handle) { throw 'Expected to occlude sample point.' }
    $shot = [FreeCodeDesktop]::CaptureWindow($name)
    $buffer = [IO.MemoryStream]::new($shot.Png,$false)
    $image = [Drawing.Bitmap]::new($buffer)
    try {
        if ($image.Size -ne $shot.Area.Size) { throw 'Unstable capture geometry.' }
        $pixel = $image.GetPixel(($sample.X - $shot.Area.X),($sample.Y - $shot.Area.Y))
        if ($pixel.ToArgb() -ne $target.BackColor.ToArgb()) { throw 'The target did not paint the expected background.' }
    } finally { $image.Dispose(); $buffer.Dispose() }
    if (!$shot.Frame) { throw 'Missing private frame reference.' }
    [FreeCodeDesktop]::RequireFrame($target.Handle, $name, $shot.Frame)
    $target.Left += 12
    [Windows.Forms.Application]::DoEvents()
    if ([FreeCodeDesktop]::GetForegroundWindow() -ne $target.Handle) { throw 'Lost target while testing geometry.' }
    $refused = $false
    try { [FreeCodeDesktop]::RequireFrame($target.Handle, $name, $shot.Frame) }
    catch { $refused = $_.Exception.Message -like '*geometry changed*' }
    if (!$refused) { throw 'Old coordinates accepted for a moved window.' }
    $target.Text = 'FC renamed test window'
    $refused = $false
    try { $null = [FreeCodeDesktop]::CaptureWindow($name) } catch { $refused = $true }
    if (!$refused) { throw 'The renamed target was not rejected.' }
    Write-Output 'WINDOW_CAPTURE_ISOLATED'
} finally {
    $cover.Dispose()
    $target.Dispose()
    [FreeCodeDesktop]::Shutdown()
}
