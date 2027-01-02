import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { promisify } from 'node:util'
import { check, choice } from './validate.mjs'

const windows = process.platform === 'win32'
const system = (...parts) => path.join(process.env.SystemRoot || 'C:\\Windows', ...parts)

async function launch(exe, args, cwd) {
  const child = spawn(exe, args, { cwd, stdio: 'ignore', windowsHide: false, detached: true })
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

export async function openLocalSite(url) {
  check(/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{64}\/$/.test(url), 'Нужна локальная ссылка предпросмотра')
  if (windows) await launch(system('System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url])
  else await reveal(url)
}

export async function openProjectServer(url) {
  check(/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/$/.test(url),'Нужен адрес локального сервера')
  if (windows) await launch(system('System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url])
  else await reveal(url)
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
        ],home)
        // The Windows launcher only needs the ID of this exact app process.
        // Do not forward the URL, session token, or any profile information.
        if (process.env.FREE_CODE_ICON_HOST==='1' && process.argv.includes('--desktop')) {
          process.stdout.write('window-pid '+pid+'\n')
        }
        return
      }
    }
    return launch(system('System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url],home)
  }
  await reveal(url)
}

export function pickerScript(kind) {
  choice(kind, ['folder', 'gguf', 'exe', 'onnx', 'modelFile', 'modelParts'], 'Тип файла')
  const model=kind==='modelFile' || kind==='modelParts'
  return [
    'Add-Type -AssemblyName System.Windows.Forms',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$owner=New-Object Windows.Forms.Form',
    '$owner.TopMost=$true',
    kind === 'folder' ? '$d=New-Object Windows.Forms.FolderBrowserDialog'
      : model ? '$d=New-Object Windows.Forms.OpenFileDialog; $d.Filter="Models|*.gguf;*.safetensors;*.onnx;*.bin;*.json;*.txt;*.model;*.jinja"; $d.Multiselect=$'+(kind==='modelParts'?'true':'false')
      : '$d=New-Object Windows.Forms.OpenFileDialog; $d.Filter="*.' + kind + '|*.' + kind + '"',
    model?'try { if ($d.ShowDialog($owner) -eq "OK") { [Console]::Write((ConvertTo-Json -Compress -InputObject @($d.FileNames))) } } finally { $d.Dispose(); $owner.Dispose() }':
      'try { if ($d.ShowDialog($owner) -eq "OK") { [Console]::Write($d.' + (kind === 'folder' ? 'SelectedPath' : 'FileName') + ') } } finally { $d.Dispose(); $owner.Dispose() }'
  ].join('\n')
}

export async function pick(kind, signal) {
  check(windows, 'Системный выбор доступен в Windows. Вставьте полный путь в поле.')
  const code=pickerScript(kind)
  const model=kind==='modelFile' || kind==='modelParts'
  const { stdout } = await promisify(execFile)(system('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-STA', '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')],
    { timeout: 300000, windowsHide: true, signal })
  return model?(stdout.trim()?JSON.parse(stdout.trim().replace(/^\uFEFF/,'')):[]):stdout.trim()
}
