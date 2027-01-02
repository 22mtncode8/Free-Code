import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {serveFeed} from '../scripts/update-feed-worker.mjs'

const origin = 'https://updates.example.org'
const repo = 'https://github.com/22mtncode8/Free-Code'
const endpoint = origin + '/v1/latest'
function release() {
  return {
    tag_name:'v0.8.1', html_url:repo + '/releases/tag/v0.8.1', draft:false, prerelease:false,
    body:'Обновление', author:{login:'example'},
    assets:['Free-Code-Setup-x64.exe', 'SHA256SUMS.txt', 'Free-Code-source.zip'].map(name => ({
      name, size:345, digest:'sha256:' + 'b'.repeat(64), state:'uploaded', download_count:5,
      browser_download_url:repo + '/releases/download/v0.8.1/' + name
    }))
  }
}

function fixture(get = async () => Response.json(release())) {
  const pending = [], requests = [], writes = [], saved = new Map()
  const cache = {
    async match(key) { return saved.get(key.url)?.clone() },
    async put(key, response) { writes.push(key); saved.set(key.url,response) }
  }
  const ctx = {waitUntil(promise) { pending.push(promise) }}
  async function run(url = endpoint, options = {}) {
    const response = await serveFeed(new Request(url,options),ctx,cache,(target,init) => {
      requests.push({target,init})
      return get(target,init)
    })
    await Promise.all(pending)
    return response
  }
  return {run, requests, writes, pending, cache}
}

test('update feed strips caller data, exposes only official metadata, and caches validated results for five minutes', async () => {
  const f = fixture()
  const first = await f.run(endpoint,{headers:{Authorization:'secret', Cookie:'private', Range:'bytes=0-8'}})
  assert.equal(first.status,200)
  assert.equal(first.headers.get('cache-control'),'public, max-age=300')
  const expected = release()
  delete expected.author
  expected.assets.pop()
  for (const asset of expected.assets) delete asset.download_count
  assert.deepEqual(await first.json(),expected)
  assert.deepEqual(await (await f.run()).json(),expected)
  assert.equal(f.writes.length,1)
  assert.equal(f.pending.length,1)
  assert.equal(f.writes[0].url,endpoint)
  assert.deepEqual([...f.writes[0].headers],[])
  assert.equal(f.requests.length,1)
  const [{target,init}] = f.requests
  assert.equal(target,'https://api.github.com/repos/22mtncode8/Free-Code/releases/latest')
  assert.equal(init.redirect,'error')
  assert.ok(init.signal instanceof AbortSignal)
  assert.deepEqual([...new Headers(init.headers).keys()],['accept','user-agent','x-github-api-version'])
})

test('no redirects, arbitrary lookups, upload or installer proxy on the metadata endpoint', async () => {
  const f = fixture()
  for (const url of [origin,endpoint + '?repo=other',origin + '/Free-Code-Setup-x64.exe']) {
    assert.equal((await f.run(url)).status,404)
  }
  assert.equal((await f.run(endpoint,{method:'POST'})).status,405)
  assert.equal(f.requests.length,0)
  assert.equal(f.writes.length,0)
})

test('incomplete releases and unsafe assets always fail closed without a cached error', async () => {
  for (const change of [
    r => {r.prerelease = true}, r => {r.draft = true}, r => {delete r.draft},
    r => {r.tag_name = 'v01.0.0'}, r => {r.tag_name = 'v1.2.3-beta'},
    r => {r.tag_name = 'v1.2.9007199254740992'}, r => {r.html_url = 'https://example.com'},
    r => r.assets.shift(), r => r.assets.push(r.assets[1]), r => {r.assets[0].state = 'open'},
    r => {r.assets[0].size = 2 ** 30 + 1}, r => {r.assets[1].size = 65537},
    r => {r.assets[0].size = 0}, r => {r.assets[1].size = 0.1},
    r => {r.assets[1].browser_download_url += '?redirect'}, r => {r.assets[0].browser_download_url = 'https://example.com'},
    r => {r.assets[0].digest = 'sha256:abc'}, r => {delete r.assets[1].digest}
  ]) {
    const item = release()
    change(item)
    if (item.tag_name !== 'v0.8.1') {
      item.html_url = repo + '/releases/tag/' + item.tag_name
      for (const asset of item.assets) asset.browser_download_url = repo + '/releases/download/' + item.tag_name + '/' + asset.name
    }
    const f = fixture(async () => Response.json(item))
    const result = await f.run()
    assert.equal(result.status,503,String(change))
    assert.equal(result.headers.get('cache-control'),'no-store')
    assert.equal(f.writes.length,0)
  }
})

test('failed or oversized upstream responses permit an immediate healthy retry', async () => {
  for (const fail of [
    () => { throw Error('private upstream error') },
    () => new Response(null,{status:429}), () => new Response('invalid JSON'),
    () => Response.json(release(),{headers:{'Content-Length':'1048577'}}),
    () => Response.json({...release(),body:'a'.repeat(1048577)})
  ]) {
    let retry = false
    const f = fixture(async () => retry ? Response.json({...release(),body:'a'.repeat(33000)}) : fail())
    const result = await f.run()
    assert.equal(result.status,503)
    assert.equal(await result.text(),'')
    assert.equal(f.writes.length,0)
    retry = true
    assert.equal((await (await f.run()).json()).body.length,32000)
    assert.equal(f.writes.length,1)
  }
})

test('a stalled GitHub request aborts and cannot populate the cache', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const f = fixture((_url,{signal}) => new Promise((resolve,reject) => {
    signal.addEventListener('abort',() => reject(signal.reason),{once:true})
  }))
  const result = f.run()
  await Promise.resolve()
  t.mock.timers.tick(6000)
  assert.equal((await result).status,503)
  assert.equal(f.writes.length,0)
})

const setup = 'Free-Code-Setup-x64.exe'
const sums = 'SHA256SUMS.txt'
const digest = '2a'.repeat(32)
const checksums = digest + '  ' + setup + '\r\n' + '1'.repeat(64) + '  other.zip\r\n'
const base = repo + '/releases/download/v0.8.1/'
const assets = 'https://release-assets.githubusercontent.com/'
function webFixture({status = 403, tag = repo + '/releases/tag/v0.8.1', cdn = assets, file = checksums, size = '41698816'} = {}) {
  const redirect = location => new Response(null,{status:302, headers:{location}})
  return fixture(async url => {
    if (url.startsWith('https://api.github.com/')) return new Response(null,{status})
    if (url === repo + '/releases/latest') return redirect(tag)
    if (url === base + sums || url === base + setup) return redirect(cdn + url.slice(base.length) + '?signature=temporary')
    if (url === assets + sums + '?signature=temporary') return new Response(file)
    if (url === assets + setup + '?signature=temporary') return new Response(null,{headers:{'Content-Length':size}})
    throw Error('Unexpected request')
  })
}

test('API rate limits or outages use only official web metadata and HEAD for the installer', async () => {
  for (const status of [403,429,500,503]) {
    const f = webFixture({status})
    const response = await f.run(endpoint,{headers:{Authorization:'secret', Cookie:'private'}})
    assert.equal(response.status,200)
    const data = await response.json()
    assert.equal(data.tag_name,'v0.8.1')
    assert.equal(data.body,'')
    assert.deepEqual(data.assets,[
      {name:setup,size:41698816,state:'uploaded',browser_download_url:base + setup,digest:'sha256:' + digest},
      {name:sums,size:Buffer.byteLength(checksums),state:'uploaded',browser_download_url:base + sums,
        digest:'sha256:' + createHash('sha256').update(checksums).digest('hex')}
    ])
    assert.equal(f.writes.length,1)
    assert.equal(f.requests.length,6)
    for (const {target,init} of f.requests.slice(1)) {
      assert.equal(init.redirect,target.startsWith(assets) ? 'error' : 'manual')
      assert.equal(init.method || 'GET',target.includes(setup) ? 'HEAD' : 'GET')
      assert.deepEqual([...new Headers(init.headers).keys()],['user-agent'])
    }
  }
})

test('web fallback rejects unsafe redirects, broken checksums and unknown sizes', async () => {
  for (const options of [
    {tag:'https://example.org/releases/tag/v0.8.1'}, {tag:repo + '/releases/tag/v0.8.1-rc'},
    {tag:repo + '/releases/tag/v0.8.1?x=1'}, {cdn:'https://release-assets.githubusercontent.com.example.org/'},
    {cdn:'http://release-assets.githubusercontent.com/'}, {cdn:'https://a@release-assets.githubusercontent.com/'},
    {file:checksums + checksums}, {file:'b'.repeat(65537)}, {file:'no checksum'},
    {size:'0'}, {size:'NaN'}, {size:'1073741825'}
  ]) {
    const f = webFixture(options)
    assert.equal((await f.run()).status,503)
    assert.equal(f.writes.length,0)
    if (options.cdn) assert.equal(f.requests.length,3)
    if (options.tag) assert.equal(f.requests.length,2)
  }
})
