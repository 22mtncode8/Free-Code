$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$source = [IO.File]::ReadAllText($env:FREE_CODE_DESKTOP_SOURCE)
Add-Type -TypeDefinition $source -ReferencedAssemblies System.Windows.Forms,System.Drawing,System.Core

function Read-DesktopRequest([string]$line) {
    return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
}

function Invoke-DesktopAction($request) {
    switch ($request.action) {
        'check' { return '{"ok":true}' }
        'desktopPath' { return @{ path = [Environment]::GetFolderPath('DesktopDirectory') } | ConvertTo-Json -Compress }
        'moveFolder' {
            # Directory.Move refuses an existing target, including an empty directory.
            [IO.Directory]::Move($request.source, $request.target)
        }
        'windows' {
            $area = [System.Windows.Forms.SystemInformation]::VirtualScreen
            $titles = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | Select-Object -First 100 -ExpandProperty MainWindowTitle)
            return @{ active = [FreeCodeDesktop]::Title(); windows = $titles; x = $area.Left; y = $area.Top; width = $area.Width; height = $area.Height } | ConvertTo-Json -Compress
        }
        'screenshot' {
            $area = [System.Windows.Forms.SystemInformation]::VirtualScreen
            if ([long]$area.Width * $area.Height -gt 30000000) { throw 'Screen is too large.' }
            $bitmap = [Drawing.Bitmap]::new($area.Width, $area.Height)
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            $buffer = [IO.MemoryStream]::new()
            try {
                $graphics.CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size)
                $bitmap.Save($buffer, [Drawing.Imaging.ImageFormat]::Png)
                if ($buffer.Length -gt 36MB) { throw 'Screenshot is too large.' }
                return [Convert]::ToBase64String($buffer.ToArray())
            } finally {
                $buffer.Dispose()
                $graphics.Dispose()
                $bitmap.Dispose()
            }
        }
        'screenshotWindow' {
            $shot = [FreeCodeDesktop]::CaptureWindow($request.title)
            $area = $shot.Area
            return @{ png = [Convert]::ToBase64String($shot.Png); frame = $shot.Frame; x = $area.Left; y = $area.Top; width = $area.Width; height = $area.Height; title = $request.title } | ConvertTo-Json -Compress
        }
        'focus' {
            $matchesByTitle = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and [string]::Equals($_.MainWindowTitle, $request.title, [StringComparison]::Ordinal) })
            if ($matchesByTitle.Count -ne 1) { throw 'Expected exactly one window with this title.' }
            [FreeCodeDesktop]::Focus($matchesByTitle[0].MainWindowHandle, $request.title)
        }
        { $_ -in 'move','click','drag','scroll' } {
            [FreeCodeDesktop]::Pointer($request.action, $request.title, $request.x, $request.y, $request.toX,
                $request.toY, $request.button, $request.count, $request.steps, $request.frame)
        }
        'type' { [FreeCodeDesktop]::Type($request.title, $request.text) }
        'key' { [FreeCodeDesktop]::Chord($request.title, [uint16[]]$request.key) }
        'ping' { [FreeCodeDesktop]::RequireLive() }
        default { throw 'Unknown desktop action.' }
    }
    return '{"ok":true}'
}

$first = Read-DesktopRequest ([Console]::In.ReadLine())
if ($first.action -eq 'check') {
    [Console]::WriteLine('{"ok":true}')
    return
}
[FreeCodeDesktop]::SetDpi()
if ($first.action -in 'windows','screenshot') {
    [Console]::WriteLine((Invoke-DesktopAction $first))
    return
}
if ($first.action -ne 'guard') { throw 'Desktop indicator required.' }
try {
    [FreeCodeDesktop]::Start($first.text, [bool]$first.rtl)
    [Console]::WriteLine('{"ready":true}')
    while ($null -ne ($line = [FreeCodeDesktop]::Next())) {
        try {
            [FreeCodeDesktop]::RequireLive()
            $result = Invoke-DesktopAction (Read-DesktopRequest $line)
            if (![FreeCodeDesktop]::Interrupted) { [Console]::WriteLine($result) }
        } catch {
            if (![FreeCodeDesktop]::Interrupted) { [Console]::WriteLine('ERROR ' + ($_.Exception.Message | ConvertTo-Json -Compress)) }
        }
    }
} finally {
    [FreeCodeDesktop]::Shutdown()
}
