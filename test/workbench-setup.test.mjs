import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { browserExecutable, robloxStudio, unityEditor } from '../src/plugins/workbench/discovery.mjs'
import { setupWorkbench } from '../src/plugins/workbench/setup.mjs'

async function fixture(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'free-code-setup-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }))
  const env = {
    ProgramFiles: path.join(home, 'Program Files'), 'ProgramFiles(x86)': path.join(home, 'Program Files (x86)'),
    LOCALAPPDATA: path.join(home, 'Local'), APPDATA: path.join(home, 'Roaming'),
  }
  const options = { home, env, platform: 'win32', unpack() { assert.fail('Unexpected download') } }
  const add = async (file, data = 'test fixture') => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, data)
    return file
  }
  return { home, env, add, options }
}

test('browser installation discovers system or per-user executables and respects a manual path', async t => {
  const { home, env, add, options } = await fixture(t)
  const user = await add(path.join(env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'))
  assert.equal(await browserExecutable('', env, 'win32'), user)
  const edge = await add(path.join(env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'))
  assert.deepEqual(await setupWorkbench('web', options), { component: 'Microsoft Edge', paths: { browserPath: edge } })
  await rm(edge)
  const repaired = await setupWorkbench('web', { ...options, paths: { browserPath: edge } })
  assert.equal(repaired.paths.browserPath, user)
  const browserPath = await add(path.join(home, 'my browser', 'chrome.exe'))
  const paths = Object.freeze({ browserPath })
  assert.deepEqual(await setupWorkbench('web', { ...options, paths }), { component: 'Google Chrome', paths: {} })
  assert.equal(await browserExecutable(browserPath, env, 'win32'), browserPath)
  await assert.rejects(browserExecutable('relative/chrome.exe', env, 'win32'), /абсолютный/)
})

test('Windows x64 without a browser uses pinned Chrome, checks extracted files and never launches them', {
  skip: process.arch !== 'x64',
}, async t => {
  const { home, options, add } = await fixture(t)
  const phases = []
  options.progress = ({ phase }) => phases.push(phase)
  options.unpack = async spec => {
    assert.match(spec.archive.url, /^https:\/\/storage\.googleapis\.com\/chrome-for-testing-public\/[\d.]+\/win64\/chrome-win64\.zip$/)
    assert.match(spec.archive.sha, /^[a-f0-9]{64}$/)
    assert.ok(spec.archive.bytes > 1e8)
    assert.equal(spec.component, 'Chrome for Testing')
    const root = path.join(home, 'runtime', spec.folder)
    await add(path.join(root, 'chrome-win64', 'chrome.exe'), 'corrupt')
    await spec.check(root)
    assert.fail('Expected a failed check')
  }
  await assert.rejects(setupWorkbench('web', options), /контрольная сумма/)
  assert.deepEqual(phases, ['checking'])
  options.unpack = async spec => {
    assert.ok(spec.bytes > 400_000_000)
    return path.join(home, 'runtime', spec.folder)
  }
  const installed = await setupWorkbench('web', options)
  assert.equal(installed.component, 'Chrome for Testing')
  assert.match(installed.paths.browserPath, /chrome-[\d.]+[\\/]chrome-win64[\\/]chrome\.exe$/)
  const updated = await add(path.join(options.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'))
  const switched = await setupWorkbench('web', { ...options, paths: installed.paths })
  assert.equal(switched.paths.browserPath, updated)
})

test('editor installation does not download licensed programs and remains usable without an editor', async t => {
  const { options } = await fixture(t)
  assert.deepEqual(await setupWorkbench('roblox', options), {
    component: 'Roblox Studio', paths: {}, external: 'https://create.roblox.com/docs/studio/setup',
  })
  assert.deepEqual(await setupWorkbench('unity', options), {
    component: 'Unity Editor', paths: {}, external: 'https://unity.com/download',
  })
  for (const id of ['desktop', 'web', 'unity', 'roblox']) {
    await assert.rejects(setupWorkbench(id, { ...options, signal: AbortSignal.abort() }), { name: 'AbortError' })
  }
  await assert.rejects(setupWorkbench('unsupported', options), /Плагин не найден/)
})

test('Roblox is discovered across installations and follows Studio updates without persisting versioned paths', async t => {
  const { home, env, options, add } = await fixture(t)
  const studio = await add(path.join(env.LOCALAPPDATA, 'Roblox/Versions/version-abc/RobloxStudioBeta.exe'))
  await add(path.join(env.LOCALAPPDATA, 'Roblox/Versions/version-123/RobloxPlayerBeta.exe'))
  assert.equal(await robloxStudio('', env), studio)
  await utimes(studio, 1, 1)
  const newer = await add(path.join(env.ProgramFiles, 'Roblox/Versions/version-new/RobloxStudioBeta.exe'))
  await add(path.join(env.ProgramFiles, 'Roblox/Versions/other/RobloxStudioBeta.exe'))
  assert.equal(await robloxStudio('', env), newer)
  assert.deepEqual(await setupWorkbench('roblox', options), { component: 'Roblox Studio', paths: {} })
  const manual = await add(path.join(home, 'custom', 'RobloxStudioBeta.exe'))
  assert.equal(await robloxStudio(manual, env), manual)
})

test('Unity discovery respects the exact project version, alternate Hub location and explicit overrides', async t => {
  const { home, env, options, add } = await fixture(t)
  const first = await add(path.join(env.ProgramFiles, 'Unity/Hub/Editor/6000.0.5f1/Editor/Unity.exe'))
  const location = path.join(home, 'alternate drive')
  const second = await add(path.join(location, '2022.3.12f1/Editor/Unity.exe'))
  const file = path.join(env.APPDATA, 'UnityHub/secondaryInstallPath.json')
  await add(file, JSON.stringify(location))
  assert.deepEqual(await setupWorkbench('unity', options), { component: 'Unity Editor', paths: {} })
  assert.equal(await unityEditor('', '6000.0.5f1', env), first)
  assert.equal(await unityEditor('', '2022.3.12f1', env), second)
  assert.equal(await unityEditor('', '6000.0.99f1', env), undefined)
  assert.equal(await unityEditor('', '../2022.3.12f1', env), undefined)
  assert.equal(await unityEditor(first, '2022.3.12f1', env), first)
  await writeFile(file, 'malformed')
  assert.equal(await unityEditor('', '6000.0.5f1', env), first)
  assert.equal(await unityEditor('', '2022.3.12f1', env), undefined)
})

test('Windows desktop installation tests the helper without reading window titles or capturing the screen', {
  skip: process.platform !== 'win32' || !process.env.FREE_CODE_TEST_NATIVE,
}, async () => {
  assert.deepEqual(await setupWorkbench('desktop', { signal: AbortSignal.timeout(25000) }), {
    component: 'Windows PowerShell', paths: {},
  })
})
