import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { promisify } from 'node:util'
import { check, choice } from './validate.mjs'

const windows = process.platform === 'win32'
const system = (...parts) => path.join(process.env.SystemRoot || 'C:\\Windows', ...parts)

async function launch(exe, args) {
  const child = spawn(exe, args, { stdio: 'ignore', windowsHide: false, detached: true })
  await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', resolve)
  })
  child.unref()
  return child.pid
}

export async function reveal(folder) {
  if (windows) await launch(system('explorer.exe'), [folder])
  else await launch(process.platform === 'darwin' ? 'open' : 'xdg-open', [folder])
}

export async function openApp(url, home) {
  if (windows) {
    for (const app of ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']) {
      const locations = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
      for (const base of locations.filter(Boolean)) {
        const exe = path.join(base, app)
        try { await access(exe) } catch { continue }
        const pid=await launch(exe, [
          '--app=' + url, '--user-data-dir=' + path.join(home, 'window'),
          '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-background-mode',
          '--window-size=1280,840'
        ])
        // The Windows launcher only needs the ID of this exact app process.
        // Do not forward the URL, session token, or any profile information.
        if (process.env.FREE_CODE_ICON_HOST==='1' && process.argv.includes('--desktop')) {
          process.stdout.write('window-pid '+pid+'\n')
        }
        return
      }
    }
    return launch(system('System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url])
  }
  await reveal(url)
}

export async function pick(kind, signal) {
  check(windows, 'Системный выбор доступен в Windows. Вставьте полный путь в поле.')
  choice(kind, ['folder', 'gguf', 'exe', 'onnx'], 'Тип файла')
  const code = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$owner=New-Object Windows.Forms.Form',
    '$owner.TopMost=$true',
    kind === 'folder' ? '$d=New-Object Windows.Forms.FolderBrowserDialog'
      : '$d=New-Object Windows.Forms.OpenFileDialog; $d.Filter="*.' + kind + '|*.' + kind + '"',
    'try { if ($d.ShowDialog($owner) -eq "OK") { [Console]::Write($d.' + (kind === 'folder' ? 'SelectedPath' : 'FileName') + ') } } finally { $d.Dispose(); $owner.Dispose() }'
  ].join('\n')
  const { stdout } = await promisify(execFile)(system('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-STA', '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')],
    { timeout: 300000, windowsHide: true, signal })
  return stdout.trim()
}
