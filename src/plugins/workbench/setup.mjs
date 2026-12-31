import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { checksum } from '../../setup/download.mjs'
import { checkDesktop } from './desktop.mjs'
import { browserExecutable, robloxStudio, unityEditor } from './discovery.mjs'

// https://googlechromelabs.github.io/chrome-for-testing/ · Stable win64.
const version = '159.0.8154.112'
const folder = 'chrome-' + version
const portable = {
  name: 'Chrome for Testing',
  url: 'https://storage.googleapis.com/chrome-for-testing-public/' + version + '/win64/chrome-win64.zip',
  file: folder + '-win64.zip',
  bytes: 218390088,
  sha: '15213afbf51b58d415731ad42d53fac7e2151b534c4325c2b14c5899e9ca9f31',
}
export const browserBytes = portable.bytes
const binaries = [
  ['chrome.exe', 4795392, '4b1329067f1aff5e187ddee67383f26281951f6435569cd5129659b7b429d521'],
  ['chrome_elf.dll', 2878464, '9a4716912ae66017fdf4a0fbedab4756bf9909800f9f3cde0b4e34f9cbd92668'],
  ['chrome.dll', 318671360, 'da802f416f2f3c071c20bd88bd6ee583fde9026fecb674e7f09a2a19f7e43290'],
]

async function verifyBrowser(root, signal) {
  const dir = path.join(root, 'chrome-win64')
  if (!(await lstat(dir)).isDirectory()) throw Error('Небезопасный путь к компоненту')
  for (const [file, bytes, sha] of binaries) {
    const target = path.join(dir, file)
    const info = await lstat(target)
    if (!info.isFile() || info.nlink !== 1 || info.size !== bytes || await checksum(target, signal) !== sha) {
      throw Error('Не совпадает контрольная сумма · ' + portable.name)
    }
  }
}

async function setupBrowser({ home, paths, signal, progress, unpack, env, platform }) {
  const configured = paths.browserPath
  const managed = configured && home && /^chrome-[\d.]+[\\/]chrome-win64[\\/]chrome\.exe$/i.test(
    path.relative(path.join(home, 'runtime'), configured))
  const found = await browserExecutable(managed ? '' : configured, env, platform)
  signal?.throwIfAborted()
  if (found) {
    const component = /msedge\.exe$/i.test(found) ? 'Microsoft Edge'
      : /chromium/i.test(found) ? 'Chromium' : 'Google Chrome'
    return { component, paths: found === configured ? {} : { browserPath: found } }
  }
  if (platform !== 'win32' || process.arch !== 'x64') {
    return { component: 'Google Chrome', paths: {}, external: 'https://www.google.com/chrome/' }
  }
  const component = portable.name
  const root = await unpack({ archive: portable, folder, component, bytes: 476170167,
    check: dir => verifyBrowser(dir, signal) })
  return { component, paths: { browserPath: path.join(root, 'chrome-win64', 'chrome.exe') } }
}

export async function setupWorkbench(id, {
  home, paths = {}, signal, progress = () => {}, unpack, env = process.env, platform = process.platform,
}) {
  signal?.throwIfAborted()
  if (id === 'desktop') {
    const component = 'Windows PowerShell'
    progress({ phase: 'test', component })
    await checkDesktop(signal)
    return { component, paths: {} }
  }
  if (id === 'web') {
    progress({ phase: 'checking', component: 'Chrome / Edge' })
    return setupBrowser({ home, paths, signal, progress, unpack, env, platform })
  }
  if (id !== 'roblox' && id !== 'unity') throw Error('Плагин не найден')
  const component = id === 'unity' ? 'Unity Editor' : 'Roblox Studio'
  progress({ phase: 'checking', component })
  const editor = id === 'unity' ? await unityEditor(paths.unityPath, undefined, env) : await robloxStudio(paths.robloxPath, env)
  signal?.throwIfAborted()
  // Script creation still works without an editor. Sign-in and licensing belong to the publisher.
  if (editor) return { component, paths: {} }
  return { component, paths: {}, external: id === 'unity' ? 'https://unity.com/download' : 'https://create.roblox.com/docs/studio/setup' }
}
