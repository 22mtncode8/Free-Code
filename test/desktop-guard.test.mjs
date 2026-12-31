import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { desktopGuard } from '../src/desktop-guard.mjs'
import { desktop } from '../src/plugins/workbench/desktop.mjs'
import { Approvals } from '../src/approvals.mjs'

const actions = new Map(desktop.tools.map(tool => [tool.name, tool]))

function session(t, { language, autoReady = true } = {}) {
  const helper = new EventEmitter()
  for (const stream of ['stdin', 'stdout', 'stderr']) helper[stream] = new PassThrough()
  const respond = line => helper.stdout.write(line + '\r\n')
  const requests = []
  let launched = 0, cancelled = 0
  const exit = () => {
    if (helper.exitCode !== undefined) return
    helper.exitCode = 0
    helper.stdout.end()
    helper.stderr.end()
    helper.emit('close', 0)
  }
  helper.stdin.on('end', exit)
  helper.stdin.on('data', chunk => {
    const request = JSON.parse(Buffer.from(chunk.toString(), 'base64').toString('utf8'))
    requests.push(request)
    if (request.action === 'guard' && autoReady) respond('{"ready":true}')
  })
  const controller = new AbortController()
  const signal = controller.signal
  const cancel = () => { cancelled++; controller.abort() }
  const guard = desktopGuard({ signal, cancel, language }, () => { launched++; return helper })
  t.after(() => guard.close())
  return { guard, signal, controller, respond, exit, requests, helper,
    get launched() { return launched }, get cancelled() { return cancelled } }
}

test('all desktop actions are guarded and Esc belongs only to the user', async () => {
  assert.ok(desktop.tools.every(tool => tool.guard))
  const key = actions.get('desktop.key')
  assert.doesNotMatch(key.args.key, /escape/)
  assert.throws(() => key.run({ title: 'Calendar', key: 'escape' }, {}), /допустимо/)
  await assert.rejects(actions.get('desktop.click').run({ title: 'Calendar', x: 90, y: 120 }, {}), /сеанс управления/)
})

test('the overlay is lazy, shared by a job, exclusive, and ready before any input', async t => {
  const first = session(t, { autoReady: false })
  assert.equal(first.launched, 0)
  const starting = first.guard.start()
  const action = actions.get('desktop.click').run({ title: 'Календарь', x: -1240, y: -16 },
    { desktopGuard: first.guard, signal: first.signal })
  assert.equal(first.launched, 1)
  assert.deepEqual(first.requests, [{ action: 'guard', text: 'Free Code использует ваш компьютер · Esc, чтобы прервать', rtl: false }])
  const other = session(t)
  await assert.rejects(other.guard.start(), /другая задача/)
  assert.equal(other.launched, 0)
  first.respond('{"ready":true}')
  await starting
  await setImmediate()
  assert.deepEqual(first.requests[1], { action: 'click', title: 'Календарь', x: -1240, y: -16, button: 'left', count: 1 })
  first.respond('{"ok":true}')
  assert.deepEqual(await action, { ok: true })
  await first.guard.start()
  assert.equal(first.launched, 1)
  await Promise.all([first.guard.close(), first.guard.close()])
  assert.equal(first.helper.exitCode, 0)
  assert.equal(first.cancelled, 0)
  await assert.rejects(first.guard.start(), /остановлен/)
  const fresh = session(t, { language: 'ar' })
  await fresh.guard.start()
  assert.equal(fresh.requests[0].rtl, true)
  assert.match(fresh.requests[0].text, /Esc/)
})

test('Esc aborts a live drag and disallows every later command', async t => {
  const active = session(t)
  await active.guard.start()
  const pending = active.guard.command({ action: 'drag' })
  await setImmediate()
  assert.equal(active.requests.at(-1).action, 'drag')
  active.respond('ESC')
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(active.signal.aborted, true)
  await assert.rejects(active.guard.command({ action: 'move' }), { name: 'AbortError' })
  assert.equal(active.requests.length, 2)
  await active.guard.close()
  assert.equal(active.cancelled, 1)
  assert.equal(active.helper.exitCode, 0)
})

test('Esc between actions cancels the job and any pending permission prompt', async t => {
  const active = session(t)
  await active.guard.start()
  const approvals = new Approvals()
  const prompt = approvals.ask({ call: { tool: 'desktop.type' } }, () => {}, active.signal)
  assert.equal(approvals.pending.size, 1)
  active.respond('ESC')
  await assert.rejects(prompt, /Остановлено/)
  assert.equal(active.cancelled, 1)
  assert.equal(approvals.pending.size, 0)
})

test('cancellation and startup failure close the helper without permitting input', async t => {
  const active = session(t, { autoReady: false })
  const pending = active.guard.command({ action: 'move' })
  active.controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(active.requests.length, 1)
  assert.equal(active.helper.exitCode, 0)
  const broken = session(t, { autoReady: false })
  const command = broken.guard.command({ action: 'move' })
  broken.respond('{"ready":false}')
  await assert.rejects(command, /индикатор/)
  assert.equal(broken.requests.length, 1)
  assert.equal(broken.helper.exitCode, 0)
})

test('an unexpected loss of the indicator cancels the task even while the model is busy', async t => {
  const active = session(t)
  await active.guard.start()
  active.exit()
  assert.equal(active.cancelled, 1)
  assert.ok(active.signal.aborted)
  await active.guard.close()
})

test('an ordinary command error does not unlock the desktop or swallow the next result', async t => {
  const active = session(t)
  await active.guard.start()
  const click = active.guard.command({ action: 'click' })
  await setImmediate()
  active.respond('ERROR "The active window changed."')
  await assert.rejects(click, /active window changed/)
  assert.equal(active.cancelled, 0)
  const read = active.guard.command({ action: 'screenshot' })
  await setImmediate()
  active.respond(Buffer.from('test png').toString('base64'))
  assert.deepEqual(await read, Buffer.from('test png'))
  assert.equal(active.launched, 1)
})

test('Windows overlay paints a full border without focus, passes clicks through and handles its own Esc message', {
  skip: process.platform !== 'win32' || !process.env.FREE_CODE_TEST_NATIVE, timeout: 25000
}, async () => {
  // Offscreen only. No global hotkey, desktop capture, real keypress or pointer movement.
  const source = fileURLToPath(new URL('../src/plugins/workbench/Desktop.cs', import.meta.url))
  const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const code = [
    "$ErrorActionPreference = 'Stop'",
    "$src = [IO.File]::ReadAllText($env:FREE_CODE_DESKTOP_SOURCE)",
    "Add-Type -TypeDefinition $src -ReferencedAssemblies System.Windows.Forms,System.Drawing,System.Core",
    "Add-Type -AssemblyName System.Windows.Forms,System.Drawing",
    "$type = [FreeCodeDesktop].GetNestedType('Overlay', [Reflection.BindingFlags]::NonPublic)",
    "$flags = [Reflection.BindingFlags]'NonPublic, Instance'",
    "[FreeCodeDesktop]::SetDpi()",
    // Hidden WinForms windows are capped by the session's virtual desktop.
    // Keep the negative monitor origin while testing a realizable client size.
    "$screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds",
    "$w = [Math]::Min(1280,$screen.Width); $h = [Math]::Min(720,$screen.Height)",
    "$bounds = [Drawing.Rectangle]::new(-$w, -180, $w, $h)",
    "$form = [Activator]::CreateInstance($type, [object[]]@($bounds, 'Free Code использует ваш компьютер · Esc, чтобы прервать', $false))",
    "$image = [Drawing.Bitmap]::new(1280, 720)",
    "$graphics = [Drawing.Graphics]::FromImage($image)",
    "try {",
    "  if (!$form.FitsDisplay -or $form.Bounds -ne $bounds) { throw ('Wrong monitor geometry: ' + $form.Bounds) }",
    "  if ($form.Visible -or !$form.TopMost -or !$type.GetProperty('ShowWithoutActivation',$flags).GetValue($form)) { throw 'Activation' }",
    "  $style = $type.GetProperty('CreateParams',$flags).GetValue($form).ExStyle",
    "  if (($style -band 0x080800A0) -ne 0x080800A0) { throw 'Window styles' }",
    "  $graphics.Clear($form.TransparencyKey)",
    "  $paint = [Windows.Forms.PaintEventArgs]::new($graphics, $form.ClientRectangle)",
    "  $null = $type.GetMethod('OnPaint', $flags).Invoke($form, [object[]]@($paint))",
    "  $x = [int]($w/2); $y = [int]($h/2)",
    "  foreach ($p in @(@(0,$y),@(($w-1),$y),@($x,0),@($x,($h-1)))) {",
    "    if ($image.GetPixel($p[0],$p[1]).ToArgb() -ne [Drawing.Color]::White.ToArgb()) { throw 'Clipped window border' }",
    "  }",
    "  $form.Left += 5; if ($form.FitsDisplay) { throw 'Displaced window accepted' }",
    "  $form.Bounds = $bounds; $form.Width -= 10; if ($form.FitsDisplay) { throw 'Cropped window accepted' }",
    "  $form.Bounds = $bounds",
    // Exercise the same renderer at fixed 720p even on 640x480 virtual displays.
    "  $graphics.Clear($form.TransparencyKey)",
    "  $null = $type.GetMethod('PaintFrame', $flags).Invoke($form, [object[]]@($graphics, $image.Size))",
    "  foreach ($p in @(@(0,320),@(1279,320),@(640,0),@(640,719))) {",
    "    if ($image.GetPixel($p[0],$p[1]).ToArgb() -ne [Drawing.Color]::White.ToArgb()) { throw 'Missing border' }",
    "  }",
    "  if ($image.GetPixel(640,350).ToArgb() -ne $form.TransparencyKey.ToArgb()) { throw 'Obscured content' }",
    "  if ($image.GetPixel(640,25).ToArgb() -eq $form.TransparencyKey.ToArgb()) { throw 'Missing caption' }",
    "  $hit = [object[]]@([Windows.Forms.Message]::Create([IntPtr]::Zero,0x84,[IntPtr]::Zero,[IntPtr]::Zero))",
    "  $null = $type.GetMethod('WndProc',$flags).Invoke($form,$hit)",
    "  if ($hit[0].Result.ToInt32() -ne -1) { throw 'Hit test intercepted' }",
    "  $esc = [object[]]@([Windows.Forms.Message]::Create([IntPtr]::Zero,0x312,[IntPtr]0x4643,[IntPtr]::Zero))",
    "  $null = $type.GetMethod('WndProc',$flags).Invoke($form,$esc)",
    "  if ($null -ne [FreeCodeDesktop]::Next()) { throw 'Input queue still active' }",
    "} finally { $graphics.Dispose(); $image.Dispose(); $form.Dispose() }"
  ].join('\n')
  const { stdout } = await promisify(execFile)(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', code], {
    windowsHide: true, timeout: 20000, env: { ...process.env, FREE_CODE_DESKTOP_SOURCE: source }
  })
  assert.equal(stdout.trim(), 'ESC')
})
