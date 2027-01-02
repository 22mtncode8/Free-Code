import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { Updates, compareVersions, validateReleaseNotes } from '../src/updates.mjs'

const repository = 'https://github.com/22mtncode8/Free-Code'
const installerName = 'Free-Code-Setup-x64.exe'
const payload = Buffer.from('MZ fixture installer')
const digest = createHash('sha256').update(payload).digest('hex')
const notes = (version, showWhatsNew = false) => ({version, title:'Версия ' + version, changes:['Изменение'], showWhatsNew})
const history = [notes('0.7.0', true), notes('0.7.1'), notes('0.8.0', true), notes('0.8.1')]
function store(home = '') {
  const values = new Map()
  return {home, get:key => values.get(key), set:(key, value) => values.set(key, structuredClone(value))}
}
function release(version = '0.8.0') {
  return {
    tag_name:'v' + version, html_url:repository + '/releases/tag/v' + version,
    draft:false, prerelease:false, body:'Новые возможности',
    assets:[{name:installerName, size:payload.length}, {name:'SHA256SUMS.txt', size:100}].map(item => ({
      ...item, state:'uploaded', browser_download_url:repository + '/releases/download/v' + version + '/' + item.name,
      digest:'sha256:'+(item.name===installerName ? digest : createHash('sha256').update(digest+'  '+installerName+'\n').digest('hex'))
    }))
  }
}
function response(data, url, status = 200) {
  const result = new Response(typeof data === 'object' && !Buffer.isBuffer(data) ? JSON.stringify(data) : data, {status})
  Object.defineProperty(result, 'url', {value:url})
  return result
}
function updates(profile = store(), options = {}) {
  return new Updates(profile, {currentVersion:'0.7.0', releases:history, ...options})
}
async function installed(t, options = {}) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'fc-update-')))
  t.after(() => rm(home, {recursive:true, force:true}))
  const root = path.join(home, 'Programs', 'Free Code')
  await mkdir(root, {recursive:true})
  await writeFile(path.join(root, 'free-code.install'), 'fixture')
  const profile = store(home)
  const requests = [], launches = [], progress = []
  const service = updates(profile, {
    root, localAppData:home, platform:'win32', arch:'x64',
    request:async url => {
      requests.push(url)
      return response(url.endsWith('/latest') ? release() : url.endsWith('/SHA256SUMS.txt')
        ? digest + '  ' + installerName + '\n' : payload, url)
    },
    launch:async (...args) => { launches.push(args) }, ...options
  })
  return {service, profile, requests, launches, progress, home, root}
}

test('release versions compare numerically and curated notes require an explicit popup flag', () => {
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1)
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0)
  assert.equal(compareVersions('1.0.0', '2.0.0'), -1)
  for (const value of ['1.0', 'v1.0.0', '1.0.0-beta', '01.0.0', '9007199254740993.0.0']) {
    assert.throws(() => compareVersions(value, '1.0.0'), /версии/)
  }
  assert.throws(() => validateReleaseNotes('1.0.0', [notes('0.7.0')]), /текущей версии/)
  assert.throws(() => validateReleaseNotes('0.7.0', [{...notes('0.7.0'), showWhatsNew:undefined}]), /запись/)
  assert.throws(() => validateReleaseNotes('0.7.0', [notes('0.7.0'), notes('0.7.0')]), /запись/)
})

test('fresh and legacy profiles establish baseline without showing what is new', () => {
  const profile = store()
  profile.set('settings', {theme:'dark'})
  assert.deepEqual(updates(profile).state().whatsNew, [])
  assert.deepEqual(updates(profile).state().whatsNew, [])
  assert.equal(profile.get('appUpdates').lastVersion, '0.7.0')
  assert.deepEqual(profile.get('settings'), {theme:'dark'})
})

test('patch release stays silent while skipped feature notes persist until acknowledged', () => {
  const profile = store()
  updates(profile)
  assert.deepEqual(updates(profile, {currentVersion:'0.7.1'}).state().whatsNew, [])
  const next = updates(profile, {currentVersion:'0.8.1'})
  assert.deepEqual(next.state().whatsNew.map(entry => entry.version), ['0.8.0'])
  assert.deepEqual(updates(profile, {currentVersion:'0.8.1'}).state().whatsNew, next.state().whatsNew)
  assert.deepEqual(next.dismissWhatsNew().whatsNew, [])
  assert.deepEqual(updates(profile, {currentVersion:'0.8.1'}).state().whatsNew, [])
  assert.equal(next.state().history.length, 4)
})

test('downgrades never show future notes or announce already acknowledged features again', () => {
  const profile = store()
  updates(profile)
  updates(profile, {currentVersion:'0.8.0'}).dismissWhatsNew()
  assert.deepEqual(updates(profile).state().whatsNew, [])
  assert.deepEqual(updates(profile, {currentVersion:'0.8.0'}).state().whatsNew, [])
})

test('check is lazy, deduplicated and cached with a forced retry', async () => {
  let count = 0, finish
  const service = updates(store(), {request:async url => {
    count++
    await new Promise(resolve => { finish = resolve })
    return response(release(), url)
  }})
  assert.equal(count, 0)
  const first = service.check(), second = service.check()
  assert.equal(service.state().checking, true)
  finish()
  for (const result of await Promise.all([first, second])) {
    assert.equal(result.checking, false)
    assert.equal(result.available.version, '0.8.0')
  }
  await service.check()
  assert.equal(count, 1)
  const forced = service.check({force:true})
  finish()
  await forced
  assert.equal(count, 2)
})

test('offline checks are nonfatal and keep a previously discovered update', async () => {
  let offline = false
  const service = updates(store(), {request:async url => {
    if (offline) throw Error('offline')
    return response(release(), url)
  }})
  await service.check()
  offline = true
  const state = await service.check({force:true})
  assert.equal(state.available.version, '0.8.0')
  assert.match(state.error, /offline/)
  assert.equal(state.checking, false)
})

test('hourly cache also throttles failed automatic checks and eventually retries', async () => {
  let time = 1, calls = 0
  const service = updates(store(), {now:() => time, request:async () => { calls++; throw Error('offline') }})
  await service.check()
  time += 60 * 60 * 1000 - 1
  await service.check()
  assert.equal(calls, 2)
  time++
  await service.check()
  assert.equal(calls, 4)
})

const relay='https://free-code-updates.freecode-kv842.workers.dev/v1/latest'
const direct='https://api.github.com/repos/22mtncode8/Free-Code/releases/latest'
test('automatic checks use Cloudflare, manual checks bypass its cache, stale data cannot hide a known update',async()=>{
  const calls=[]
  let time=1,offline=false
  const service=updates(store(),{now:()=>time,request:async(url,options)=>{
    calls.push(url)
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    if(url===relay)assert.deepEqual(options.headers,{Accept:'application/json'})
    if(offline && url===direct)throw Error('offline')
    return response(release(url===relay?'0.8.0':'0.8.1'),url)
  }})
  assert.equal((await service.check()).source,'Cloudflare')
  assert.equal((await service.check({force:true})).source,'GitHub')
  time+=3600000
  offline=true
  const state=await service.check()
  assert.equal(state.available.version,'0.8.1')
  assert.match(state.error,/offline/)
  assert.deepEqual(calls,[relay,direct,relay,direct])
})
test('relay failure, malformed, missing hashes and untrusted links fall back to the official API',async()=>{
  for(const problem of ['timeout','503','json','hash','url','draft']) {
    const calls=[]
    const service=updates(store(),{request:async url=>{
      calls.push(url)
      if(url===direct)return response(release(),url)
      if(problem==='timeout')throw new DOMException('timeout','TimeoutError')
      if(problem==='503')return response('',url,503)
      if(problem==='json')return response('{',url)
      const item=release('0.8.1')
      if(problem==='hash')delete item.assets[0].digest
      if(problem==='url')item.assets[0].browser_download_url='https://example.com/a.exe'
      if(problem==='draft')item.draft=true
      return response(item,url)
    }})
    const result=await service.check()
    assert.equal(result.source,'GitHub')
    assert.equal(result.available.version,'0.8.0')
    assert.equal(result.error,'')
    assert.deepEqual(calls,[relay,direct])
  }
})
test('manual rate limit uses the relay, cancellation never starts another request',async()=>{
  const calls=[],controller=new AbortController()
  const service=updates(store(),{request:async url=>{
    calls.push(url)
    if(calls.length===3)controller.abort()
    return url===direct ? response('',url,429) : response(release(),url)
  }})
  assert.equal((await service.check({force:true})).source,'Cloudflare')
  const state=await service.check({force:true,signal:controller.signal})
  assert.match(state.error,/прервана/)
  assert.deepEqual(calls,[direct,relay,direct])
})

test('drafts, prereleases, old versions, malformed versions and repositories with no release stay hidden', async () => {
  for (const item of [release('0.7.0'), release('0.6.9'), release('0.8.0-beta'),
    {...release(), draft:true}, {...release(), prerelease:true}, {...release(), tag_name:'vNaN.1.0'}, null]) {
    const service = updates(store(), {request:async url => response(item || '', url, item ? 200 : 404)})
    assert.equal((await service.check()).available, null)
    assert.equal(service.state().error, '')
  }
})

test('untrusted release URLs and oversized metadata cannot authorize installation', async () => {
  const service = updates(store(), {request:async url => response({...release(), html_url:'https://example.com'}, url)})
  assert.equal((await service.check()).available, null)
  assert.match(service.state().error, /источник/)
  const large = updates(store(), {request:async url => response(' '.repeat(1024 * 1024 + 1), url)})
  assert.match((await large.check()).error, /слишком большое/)
})

test('only an owned standard Windows installation with uploaded release assets can install', async t => {
  const {service, profile, root, home} = await installed(t)
  await service.check()
  assert.equal(service.state().canInstall, true)
  for (const options of [{platform:'linux'}, {arch:'arm64'}, {root:path.dirname(root)}, {localAppData:path.dirname(home)}]) {
    const other = updates(profile, {root, localAppData:home, platform:'win32', arch:'x64',
      request:service.request, ...options})
    await other.check()
    assert.equal(other.state().canInstall, false)
    await assert.rejects(other.install(), /вручную/)
  }
  for (const corrupt of [item => { item.assets[0].state = 'new' },
    item => { item.assets[0].browser_download_url = 'https://example.com/setup.exe' },
    item => { item.assets[0].digest = ['sha256:'+digest] },
    item => { item.assets[0].size = 2 ** 31 }, item => { item.assets.push(item.assets[0]) }]) {
    const item = release()
    corrupt(item)
    service.request = async url => response(item, url)
    assert.equal((await service.check({force:true})).canInstall, false)
  }
})

test('install downloads on demand, verifies exact release checksum and launches once', async t => {
  const {service, requests, launches, progress} = await installed(t)
  await service.check()
  assert.equal(requests.length, 1)
  const result = await service.install({progress:event => progress.push(event)})
  assert.equal(result.launched, true)
  assert.equal(result.installing, true)
  assert.equal(launches.length, 1)
  assert.deepEqual(launches[0][1], ['--update', String(process.pid)])
  assert.deepEqual(await readFile(launches[0][0]), payload)
  assert.ok(requests.slice(1).every(url => url.startsWith(repository + '/releases/download/v0.8.0/')))
  assert.equal(progress.at(-1).phase, 'verify')
  await assert.rejects(service.install(), /уже выполняется/)
})

test('cancellation before download does not launch or leave the update busy', async t => {
  const {service, launches} = await installed(t)
  await service.check()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(service.install({signal:controller.signal}), {name:'AbortError'})
  assert.equal(launches.length, 0)
  assert.equal(service.state().installing, false)
})

test('checksum mismatch, duplicate checksum entries and launch failure preserve retry', async t => {
  for (const problem of ['hash', 'duplicate', 'launch']) {
    const fixture = await installed(t)
    const {service, launches} = fixture
    const request = service.request
    service.request = async url => {
      if (problem === 'hash' && url.endsWith('.exe')) return response(Buffer.alloc(payload.length), url)
      if (problem === 'duplicate' && url.endsWith('/SHA256SUMS.txt')) return response((digest + '  ' + installerName + '\n').repeat(2), url)
      return request(url)
    }
    if (problem === 'launch') service.launch = async () => { throw Error('spawn failed') }
    await service.check()
    await assert.rejects(service.install())
    assert.equal(service.state().installing, false)
    assert.ok(service.state().error)
    assert.equal(launches.length, 0)
    service.request = request
    service.launch = async (...args) => { launches.push(args) }
    assert.equal((await service.install()).launched, true)
    assert.equal(launches.length, 1)
  }
})

test('published GitHub digests bind both SHA256SUMS and installer before handoff', async t => {
  for (const problem of ['wrong-sums','wrong-installer','malformed','valid']) {
    const {service,launches,requests}=await installed(t)
    const item=release()
    const sums=createHash('sha256').update(digest+'  '+installerName+'\n').digest('hex')
    item.assets[0].digest=problem==='malformed'?'sha1:abc':'sha256:'+(problem==='wrong-installer'?'a'.repeat(64):digest)
    item.assets[1].digest='sha256:'+(problem==='wrong-sums'?'b'.repeat(64):sums)
    const request=service.request
    service.request=async url=>url.endsWith('/latest')?response(item,url):request(url)
    const state=await service.check()
    assert.equal(state.canInstall,problem!=='malformed')
    if(problem==='valid') await service.install()
    else {
      await assert.rejects(service.install())
      assert.ok(!requests.some(url=>url.endsWith('.exe')))
    }
    assert.equal(launches.length,Number(problem==='valid'))
  }
})

test('handoff requires a current Windows installation and a settled check',async t=>{
  const {service,launches,root}=await installed(t)
  await service.check()
  const refreshing=service.check({force:true})
  await assert.rejects(service.install(),/окончания проверки/)
  await refreshing
  await rm(path.join(root,'free-code.install'))
  await assert.rejects(service.install(),/Папка приложения/)
  assert.equal(launches.length,0)
  assert.equal(service.state().installing,false)
})
