// This Worker serves release metadata only. Installers always come from GitHub.
const repo = 'https://github.com/22mtncode8/Free-Code'
const latest = 'https://api.github.com/repos/22mtncode8/Free-Code/releases/latest'
const installer = 'Free-Code-Setup-x64.exe'
const sums = 'SHA256SUMS.txt'
const decoder = () => new TextDecoder('utf-8', {fatal:true})

function stable(tag) {
  return typeof tag === 'string' && /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag) &&
    tag.slice(1).split('.').every(part => Number.isSafeInteger(Number(part)))
}

function asset(release, name, maximum) {
  const matches = release.assets.filter(item => item?.name === name)
  if (matches.length !== 1) throw Error('Missing or duplicate asset')
  const {size, state, browser_download_url, digest} = matches[0]
  if (state !== 'uploaded' || !Number.isSafeInteger(size) || size <= 0 || size > maximum ||
      browser_download_url !== repo + '/releases/download/' + release.tag_name + '/' + name ||
      typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/i.test(digest)) throw Error('Invalid asset')
  return {name, size, state, browser_download_url, digest}
}

function manifest(release) {
  const {tag_name, html_url, body, draft, prerelease} = release
  if (draft !== false || prerelease !== false || !stable(tag_name) ||
      html_url !== repo + '/releases/tag/' + tag_name || !Array.isArray(release.assets)) throw Error('Invalid release')
  return {
    tag_name, html_url, draft, prerelease, body:typeof body === 'string' ? body.slice(0,32000) : '',
    assets:[asset(release, installer, 1024 ** 3), asset(release, sums, 65536)]
  }
}

async function bounded(response, limit) {
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw Error('No release')
  }
  const reader = response.body.getReader()
  const data = new Uint8Array(limit)
  let bytes = 0
  try {
    while (true) {
      const {done, value} = await reader.read()
      if (done) return data.subarray(0,bytes)
      if (bytes + value.byteLength > limit) throw Error('Oversized release')
      data.set(value,bytes)
      bytes += value.byteLength
    }
  } finally { await reader.cancel().catch(() => {}) }
}

async function location(response) {
  await response.body?.cancel()
  const target = response.headers.get('Location')
  if (![301,302,303,307,308].includes(response.status) || !target) throw Error('Missing redirect')
  return target
}

// GitHub's web release page remains available when the REST API quota is exhausted.
async function webRelease(get, signal) {
  const options = {signal, redirect:'manual', headers:{'User-Agent':'Free-Code-Updates'}}
  const html_url = await location(await get(repo + '/releases/latest', options))
  const tag_name = html_url.slice((repo + '/releases/tag/').length)
  if (!stable(tag_name) || html_url !== repo + '/releases/tag/' + tag_name) throw Error('Invalid release redirect')
  const base = repo + '/releases/download/' + tag_name + '/'
  async function download(name, method) {
    const init = {...options, method}
    const response = await get(base + name, init)
    if (response.status === 200) return response
    const target = new URL(await location(response))
    if (target.origin !== 'https://release-assets.githubusercontent.com' || target.username || target.password) {
      throw Error('Invalid asset redirect')
    }
    return get(target.href, {...init, redirect:'error'})
  }
  const bytes = await bounded(await download(sums,'GET'),65536)
  const lines = decoder().decode(bytes).split(/\r?\n/).filter(line => /\s\*?Free-Code-Setup-x64\.exe$/.test(line))
  const checksum = lines.length === 1 && /^([a-f0-9]{64}) [ *]Free-Code-Setup-x64\.exe$/i.exec(lines[0])
  if (!checksum) throw Error('Invalid checksum')
  const response = await download(installer,'HEAD')
  if (response.status !== 200 || !/^\d+$/.test(response.headers.get('Content-Length'))) throw Error('Unknown size')
  const size = Number(response.headers.get('Content-Length'))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
  const hex = Array.from(hash, byte => byte.toString(16).padStart(2,'0')).join('')
  const file = (name,size,digest) => ({name,size,digest:'sha256:' + digest,state:'uploaded',browser_download_url:base + name})
  return manifest({tag_name, html_url, draft:false, prerelease:false,
    assets:[file(installer,size,checksum[1].toLowerCase()), file(sums,bytes.length,hex)]})
}

function error(status) {
  return new Response(null, {status, headers:{'Cache-Control':'no-store'}})
}

export async function serveFeed(request, ctx, cache, get) {
  const url = new URL(request.url)
  if (url.pathname !== '/v1/latest' || url.search) return error(404)
  if (request.method !== 'GET') return error(405)
  // Neither authentication headers nor conditional/range headers belong in the cache key.
  const key = new Request(url.origin + '/v1/latest')
  try {
    const hit = await cache.match(key)
    if (hit) return hit
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 6000)
    let data
    try {
      const release = await get(latest, {
        headers:{'User-Agent':'Free-Code-Updates', Accept:'application/vnd.github+json', 'X-GitHub-Api-Version':'2022-11-28'},
        signal:controller.signal, redirect:'error'
      })
      if ([403,429].includes(release.status) || release.status >= 500) {
        await release.body?.cancel()
        data = await webRelease(get, controller.signal)
      } else {
        data = manifest(JSON.parse(decoder().decode(await bounded(release,1024 * 1024))))
      }
    } finally { clearTimeout(timer); controller.abort() }
    const response = Response.json(data, {headers:{'Cache-Control':'public, max-age=300'}})
    ctx.waitUntil(cache.put(key, response.clone()).catch(() => console.warn('Update cache write failed')))
    return response
  } catch {
    return error(503)
  }
}

export default {
  fetch(request, env, ctx) { return serveFeed(request, ctx, caches.default, fetch) }
}
