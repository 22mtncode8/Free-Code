import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const helper=path.join(root,'src/plugins/workbench')
test('requesting one window must never read a rectangular crop of the desktop',async()=>{
  const script=await readFile(path.join(helper,'windows.ps1'),'utf8')
  const target=script.split("'screenshotWindow' {")[1]?.split("'focus' {")[0]
  assert.ok(target)
  assert.doesNotMatch(target,/CopyFromScreen|VirtualScreen|BitBlt|GetDesktopWindow/i)
  assert.match(target,/\[FreeCodeDesktop\]::CaptureWindow\(\$request\.title\)/)
  assert.equal((script.match(/CopyFromScreen/g)||[]).length,1)
  const code=await readFile(path.join(helper,'Desktop.cs'),'utf8')
  assert.match(code,/PrintWindow\(handle,/)
  assert.doesNotMatch(code,/CopyFromScreen|GetDesktopWindow|BitBlt/)
})

test('the target paints its own pixels even when covered and a changed window is refused',{
  skip:process.platform!=='win32' || process.env.FREE_CODE_CAPTURE_TEST!=='1',timeout:45000
},async()=>{
  const shell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script=path.join(root,'scripts/window-isolation.ps1')
  const {stdout}=await promisify(execFile)(shell,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script],{
    windowsHide:true,timeout:35000
  })
  assert.match(stdout,/WINDOW_CAPTURE_ISOLATED/)
})
