import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { readSmall } from '../../paths.mjs'
import { executable } from './common.mjs'

const browser = /^(chrome|msedge|chromium|google-chrome|Google Chrome)(\.exe)?$/i
const studio = /^RobloxStudioBeta\.exe$/i
const editor = /^Unity(\.exe)?$/i
const release = /^\d+\.\d+\.\d+[\w.-]*$/

function local(root) {
  return typeof root === 'string' && path.isAbsolute(root)
    && (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(root))
}

function roots(env) {
  return [...new Set([env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(local))]
}

async function versions(directory, format) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries.filter(item => item.isDirectory() && format.test(item.name)).map(item => item.name)
}

export async function browserExecutable(configured, env = process.env, platform = process.platform) {
  const candidates = platform === 'win32'
    ? roots(env).flatMap(root => [
      'Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'Chromium/Application/chrome.exe',
    ].map(file => path.join(root, file)))
    : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  if (configured) {
    try { return await executable(configured, browser) }
    catch (error) {
      // Another browser may have replaced an automatically detected installation.
      if (error.code !== 'ENOENT' || !candidates.includes(configured)) throw error
    }
  }
  for (const candidate of candidates) {
    const file = await executable(candidate, browser).catch(() => null)
    if (file) return file
  }
}

// Roblox creates a different version directory on updates. Resolve it on every open.
export async function robloxStudio(configured, env = process.env) {
  if (configured) return executable(configured, studio).catch(() => undefined)
  let latest
  for (const base of roots(env)) {
    const directory = path.join(base, 'Roblox', 'Versions')
    for (const version of await versions(directory, /^version-[\w-]+$/i)) {
      const file = path.join(directory, version, 'RobloxStudioBeta.exe')
      const info = await stat(file).catch(() => null)
      if (info?.isFile() && (!latest || info.mtimeMs > latest.time)) latest = { file, time: info.mtimeMs }
    }
  }
  return latest?.file
}

async function hubRoots(env) {
  const dirs = roots(env).map(root => path.join(root, 'Unity', 'Hub', 'Editor'))
  if (local(env.APPDATA)) {
    // Hub 3 stores the optional alternate editor directory as a JSON string.
    const file = path.join(env.APPDATA, 'UnityHub', 'secondaryInstallPath.json')
    const alternate = await readSmall(file, 16384).then(raw => JSON.parse(raw.toString('utf8'))).catch(() => null)
    if (local(alternate)) dirs.unshift(alternate)
  }
  return new Set(dirs)
}

// Setup may detect any installed editor. Projects always request their own version.
export async function unityEditor(configured, version, env = process.env) {
  if (configured) return executable(configured, editor).catch(() => undefined)
  if (version !== undefined && !release.test(version)) return
  for (const directory of await hubRoots(env)) {
    const releases = version === undefined ? await versions(directory, release) : [version]
    for (const name of releases) {
      const candidate = path.join(directory, name, 'Editor', 'Unity.exe')
      const file = await executable(candidate, editor).catch(() => null)
      if (file) return file
    }
  }
}
