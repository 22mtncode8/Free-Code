import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { paths } from '../src/paths.mjs'
import { permissions } from '../src/settings.mjs'
import { plugins, shutdownWorkbench } from '../src/plugins/workbench/index.mjs'
import { page } from '../src/plugins/workbench/browser.mjs'
import { targetTitle } from '../src/plugins/workbench/desktop.mjs'

const tools = new Map(plugins.flatMap(plugin => plugin.tools.map(tool => [tool.name, tool])))
const run = async (name, args, ctx) => tools.get(name).run(args, ctx)

async function project(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'free-code-workbench-')))
  t.after(() => rm(root, { force: true, recursive: true }))
  return { root, ...paths(root), settings: {}, chatId: 'test-chat', signal: new AbortController().signal }
}

test('workbench: all actions declare registered permissions', () => {
  assert.deepEqual(plugins.map(p => p.id), ['desktop', 'web', 'roblox', 'unity'])
  for (const { id, tools } of plugins) {
    for (const tool of tools) {
      assert.ok(tool.name.startsWith(id + '.'))
      assert.ok(tool.permissions.length && tool.permissions.every(p => Object.hasOwn(permissions, p)))
    }
  }
  assert.deepEqual(tools.get('desktop.screenshot').permissions, ['screen', 'write'])
  assert.deepEqual(tools.get('web.open').permissions, ['web', 'browser', 'launch'])
})

test('desktop rejects non-numeric coordinates, control text and unknown keys before interacting', async () => {
  const ctx = { signal: AbortSignal.abort() }
  for (const [command, args] of [
    ['move', { x: 1.5, y: 1 }], ['scroll', { steps: 100 }], ['click', { x: 0, y: 0, button: 'invalid' }],
    ['drag', { x: 1, y: 1, toX: 1, toY: 1e9 }], ['click', { x: 0, y: 0, count: 100 }],
    ['type', { text: 'a\nb', title: 'test' }], ['key', { key: '{ENTER}', title: 'test' }],
    ['key', { key: 'toString', title: 'test' }], ['focus', { title: '' }], ['screenshot', { output: 'a.cmd' }],
  ]) await assert.rejects(run('desktop.' + command, { title: 'test', x: 0, y: 1, ...args }, ctx), /число|допустимо|строк|поле|\.png/i)
})

test('window screenshots preserve pixel origin, validate dimensions and retain legacy full-screen output',async t=>{
  const ctx=await project(t)
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6ZQAAAABJRU5ErkJggg==','base64')
  const region={x:-1280,y:-20,width:1,height:1,title:'Fixture'}
  const requests=[]
  ctx.desktopGuard={command:async request=>{requests.push(request);return request.action==='screenshot'?png:{...region,frame:'private-frame',png:png.toString('base64')}}}
  const window=await run('desktop.screenshot',{title:'Fixture',output:'window.png'},ctx)
  assert.deepEqual(window,{imagePath:'window.png',screenRegion:region})
  assert.deepEqual(requests[0],{action:'screenshotWindow',title:'Fixture'})
  assert.deepEqual(await readFile(join(ctx.root,'window.png')),png)
  assert.deepEqual(await run('desktop.screenshot',{output:'full.png'},ctx),{imagePath:'full.png'})
  assert.deepEqual(requests[1],{action:'screenshot'})
  await assert.rejects(run('desktop.click',{title:'Fixture',space:'image',x:0,y:0},ctx),/координат/)
  assert.equal(requests.length,2)
  await run('desktop.move',{title:'Fixture',x:70,y:50,frame:'fake'},{...ctx,observedFrame:'real'})
  assert.deepEqual(requests[2],{action:'move',title:'Fixture',x:70,y:50,frame:'real'})
  ctx.desktopGuard.command=async()=>({...region,png:png.toString('base64')})
  await assert.rejects(run('desktop.screenshot',{title:'Fixture',output:'missing.png'},ctx),/границы/)
  await assert.rejects(readFile(join(ctx.root,'missing.png')),/ENOENT/)
  ctx.desktopGuard.command=async()=>({...region,frame:'private-frame',width:2,png:png.toString('base64')})
  await assert.rejects(run('desktop.screenshot',{title:'Fixture',output:'bad.png'},ctx),/границы/)
  await assert.rejects(readFile(join(ctx.root,'bad.png')),/ENOENT/)
  await assert.rejects(run('desktop.screenshot',{title:'Free Code',output:'blocked.png'},ctx),/Free Code/)
})

test('desktop rejects Free Code dialogs while allowing ordinary static browser pages', async () => {
  for (const name of ['Free Code', 'Free Code - Google Chrome', ' Free Code — Личный — Microsoft Edge ', 'FREE CODE | Microsoft Edge']) {
    assert.throws(() => targetTitle(name), /Free Code/)
  }
  for (const name of ['Тест — Google Chrome', 'index.html - Microsoft Edge', 'Локальный помощник | Free Code', 'Free Codecs']) {
    assert.equal(targetTitle(name), name)
  }
  const ctx = { signal: AbortSignal.abort() }
  const params = { x: 0, y: 0, toX: 2, toY: 2, steps: 1, text: 'test', key: 'tab' }
  for (const action of ['focus', 'type', 'key', 'click', 'move', 'drag', 'scroll']) {
    const name = 'desktop.' + action
    assert.ok(tools.get(name).args.title)
    await assert.rejects(run(name, params, ctx), /title/)
    await assert.rejects(run(name, { ...params, title: 'Free Code' }, ctx), /Free Code/)
  }
  await assert.rejects(run('desktop.scroll', { title: 'test', steps: 1 }, ctx), /число/)
})

test('Roblox creates exclusive Script Sync files and confines paths to the project', async t => {
  const ctx = await project(t)
  const data = { name: 'Time', kind: 'server', source: '-- Пример' }
  const { path: file } = await run('roblox.script', data, ctx)
  assert.equal(file, 'roblox/Time.server.luau')
  assert.equal(await readFile(await ctx.input(file), 'utf8'), data.source)
  await assert.rejects(run('roblox.script', data, ctx))
  for (const invalid of [{ name: '../bad' }, { folder: 'a/../path' }, { kind: 'plugin' }, { folder: '.git' }]) {
    await assert.rejects(run('roblox.script', { ...data, ...invalid }, ctx))
  }
  await assert.rejects(run('roblox.open', { place: 'a.exe' }, ctx), /rbxl/)
})

test('Unity verifies the project, reads its editor version and writes C# without overwriting', async t => {
  const ctx = await project(t)
  const args = { name: 'Timer', source: 'public class Timer {}' }
  await assert.rejects(run('unity.script', args, ctx))
  await writeFile(await ctx.output('ProjectSettings/ProjectVersion.txt'), 'm_EditorVersion: 6000.0.12f1\n')
  assert.deepEqual(await run('unity.info', {}, ctx), { version: '6000.0.12f1' })
  const { path: file } = await run('unity.script', args, ctx)
  assert.equal(file, 'Assets/Scripts/Timer.cs')
  assert.equal(await readFile(await ctx.input(file), 'utf8'), args.source)
  await assert.rejects(run('unity.script', args, ctx))
  await assert.rejects(run('unity.script', { ...args, name: '../bad' }, ctx))
})

async function fixture(t) {
  const server = createServer((request, response) => {
    if (request.url === '/redirect') return response.writeHead(302, { location: '/' }).end()
    if (request.url === '/blob') return response.writeHead(200, { 'Content-Type': 'image/png' }).end('binary')
    if (request.url === '/large') return response.writeHead(200, { 'Content-Type': 'text/plain' }).end('x'.repeat(2 ** 22))
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end('<!doctype html><title>Тест</title><input id="query"><input type="password"><button id="submit" onclick="this.textContent=document.querySelector(\'#query\').value">OK</button>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  return 'http://127.0.0.1:' + server.address().port
}

test('GET has bounded text and explicit redirects, browser accepts only HTTP(S)', async t => {
  const url = await fixture(t)
  const ctx = await project(t)
  const result = await run('web.fetch', { url }, ctx)
  assert.match(result.text, /Тест/)
  assert.equal((await run('web.fetch', { url: url + '/redirect' }, ctx)).redirect, url + '/')
  await assert.rejects(run('web.fetch', { url: url + '/blob' }, ctx), /HTML/)
  await assert.rejects(run('web.fetch', { url: url + '/large' }, ctx), /МиБ/)
  for (const url of ['javascript:1', 'file:///test', 'https://name:pw@example.com', 'chrome://settings']) {
    await assert.rejects(run('web.open', { url }, ctx), /HTTP/)
    await assert.rejects(run('web.fetch', { url }, ctx), /HTTP/)
  }
  await assert.rejects(run('web.read', {}, ctx), /web.open/)
})

test('Windows helper compiles and returns geometry without recording window titles', {
  skip: process.platform !== 'win32' || !process.env.FREE_CODE_TEST_NATIVE,
}, async () => {
  const result = await run('desktop.windows', {}, {})
  assert.ok(result.width > 0 && result.height > 0 && Array.isArray(result.windows))
})

test('Chrome isolated CDP session navigates, types, clicks, reads and closes', {
  skip: !process.env.FREE_CODE_TEST_NATIVE, timeout: 55_000,
}, async t => {
  const ctx = await project(t)
  const url = await fixture(t)
  t.after(() => shutdownWorkbench({ root: ctx.root }))
  await page(ctx, true, true)
  const result = await run('web.open', { url }, ctx)
  assert.equal(result.title, 'Тест')
  assert.equal(result.controls[0].id, 'query')
  await assert.rejects(run('web.read', {}, { ...ctx, chatId: 'another' }), /web.open/)
  await assert.rejects(run('web.type', { selector: 'input[type=password]', text: 'x' }, ctx), /textarea/)
  await run('web.type', { selector: '#query', text: 'Привет!' }, ctx)
  await run('web.click', { selector: '#submit' }, ctx)
  assert.match((await run('web.read', {}, ctx)).text, /Привет!/)
  await run('web.close', {}, ctx)
  await assert.rejects(run('web.read', {}, ctx), /web.open/)
})
