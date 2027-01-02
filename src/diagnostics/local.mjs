import { randomBytes } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { splitPath } from '../paths.mjs'
import { buildSite } from '../site-build.mjs'

const mime = {
  '.html':'text/html; charset=utf-8', '.css':'text/css', '.js':'text/javascript', '.mjs':'text/javascript',
  '.json':'application/json', '.wasm':'application/wasm', '.png':'image/png', '.webp':'image/webp',
  '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.avif':'image/avif', '.gif':'image/gif', '.svg':'image/svg+xml',
  '.ico':'image/x-icon', '.mp3':'audio/mpeg', '.ogg':'audio/ogg', '.wav':'audio/wav', '.webm':'video/webm',
  '.mp4':'video/mp4', '.ttf':'font/ttf', '.woff':'font/woff', '.woff2':'font/woff2',
  '.glb':'model/gltf-binary', '.gltf':'model/gltf+json', '.bin':'application/octet-stream',
}
const denied = /^(?:\.|node_modules$|__pycache__$|profiles?$|credentials?$|secrets?$|private$|keys?$|backups?$|coverage$)/i
const policy = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "media-src 'self' blob: data:",
  "connect-src 'self'", "object-src 'none'", "frame-src 'none'", "frame-ancestors 'none'",
  "worker-src 'none'", "base-uri 'none'", "form-action 'none'", "sandbox allow-scripts allow-same-origin allow-pointer-lock"
].join('; ')
const draftPolicy=[
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
  "img-src data:", "font-src data:", "media-src data:", "base-uri 'none'",
  "frame-ancestors 'none'", "form-action 'none'", "sandbox allow-scripts"
].join('; ')

export function checkEntry(entry) {
  const parts=splitPath(entry)
  if (parts.some(p=>denied.test(p)) || !/(?:\.html|(?:^|[\\/])src[\\/](?:main|index)\.[jt]sx?)$/i.test(entry)) throw Error('Укажите локальный HTML или точку входа React')
  return parts.join('/')
}

// Automated tests use a private header. Previews use a separate loopback
// origin with an unguessable path and recheck project access on each request.
export async function serveGame(ctx, entry,{shared=false,permitted,bundle,draft}={}) {
  const parents=checkEntry(entry).split('/')
  let file=parents.pop()
  if (draft!==undefined) {
    if (shared || !/\.html$/i.test(file) || typeof draft!=='string' || !draft.trim() || Buffer.byteLength(draft)>256000)
      throw Error('Для проверки нужен один HTML-документ до 256000 байт.')
  } else if (bundle===undefined && (shared || ctx.sitePreview)) bundle=await buildSite(ctx,entry)
  if (!/\.html$/i.test(file)) {
    if (!bundle) throw Error('Не удалось собрать приложение React.')
    parents.pop()
    file='index.html'
  }
  const token=randomBytes(32).toString('hex')
  const headers={'x-free-code-check':token}
  const prefix='/'+token+'/'
  const viewers=new Set()
  let version=0
  let origin, used=0
  const server=createServer(async (req,res)=>{
    const reject=code=>res.writeHead(code).end()
    if (!origin || 'http://'+req.headers.host!==origin ||
        !['GET','HEAD'].includes(req.method) || ctx.signal.aborted) return reject(403)
    try {
      let raw=req.url.split('?')[0]
      if (shared) {
        if (!permitted() || req.headers.origin && req.headers.origin!==origin) return reject(403)
        if (raw.startsWith(prefix)) raw=raw.slice(prefix.length-1)
        else if (!req.headers.referer?.startsWith(origin+prefix)) return reject(403)
        if (raw==='/__free_code_live' && req.method==='GET') {
          res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'})
          res.write('data: '+version+'\n\n')
          viewers.add(res)
          res.on('close',()=>viewers.delete(res))
          return
        }
        if (raw==='/') used=0
      } else if (req.headers['x-free-code-check']!==token) return reject(403)
      // The private draft origin has exactly one resource. Never fall back
      // to the bundle, the project filesystem or a rewritten request path.
      if (draft!==undefined && (req.url!=='/' || req.method!=='GET')) return reject(404)
      const url=decodeURIComponent(raw)
      if (!url.startsWith('/') || url.includes('\\')) return reject(404)
      const parts=splitPath(url==='/' ? file : url.slice(1))
      const ext=path.extname(parts.at(-1)).toLowerCase()
      if (parts.some(p=>denied.test(p)) || !Object.hasOwn(mime,ext)) return reject(404)
      if (['.json','.bin'].includes(ext) && !/^(?:assets|data|sprites|levels|models)$/i.test(parts[0])) return reject(404)
      const name=[...parents,...parts].join('/')
      const send=data=>{
        res.writeHead(200,{
          'Content-Type':mime[ext], 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
          'Cross-Origin-Resource-Policy':'same-origin', 'Referrer-Policy':shared?'same-origin':'no-referrer',
          'Content-Security-Policy':draft===undefined?policy:draftPolicy,
          'Permissions-Policy':'camera=(), microphone=(), geolocation=()'+(ctx.visitor?', clipboard-read=(), clipboard-write=(), fullscreen=(), payment=()':'')
        })
        // A portable React snapshot explicitly forbids network access.
        // Leave that policy intact and do not attach the live EventSource.
        if (shared && raw==='/' && data && req.headers['sec-fetch-dest']==='document' &&
            !(data.includes('id="fc-design-notices"') && data.includes('Content-Security-Policy'))) {
          res.write(data)
          res.end('<script>(()=>{const s=new EventSource("./__free_code_live");s.onmessage=e=>{if(Number(e.data)!=='+version+'){s.close();location.reload()}}})()</script>')
        } else res.end(data)
      }
      if (draft!==undefined) return send(draft)
      const virtual=bundle?.get(url==='/'?'/':url.slice(1))
      if (virtual) return send(req.method==='HEAD'?undefined:virtual)
      const target=await ctx.input(name)
      const handle=await open(target,'r')
      try {
        const info=await handle.stat()
        if (!info.isFile() || info.nlink!==1 || info.size>16*1024**2 || (used+=info.size)>64*1024**2) return reject(413)
        const current=await stat(await ctx.input(name))
        if (info.ino!==current.ino || info.dev!==current.dev) return reject(403)
        const data=req.method==='HEAD' ? undefined : await handle.readFile({signal:ctx.signal})
        send(data)
      } finally { await handle.close() }
    } catch { if (!res.headersSent) reject(404) }
  })
  server.maxConnections=16
  server.requestTimeout=10000
  await new Promise((resolve,reject)=>{
    server.once('error',reject)
    server.listen(0,'127.0.0.1',resolve)
  })
  origin='http://127.0.0.1:'+server.address().port
  function refresh(next) {
    if (next!==undefined) bundle=next
    const connected=viewers.size>0
    version++
    for (const res of viewers) res.end('data: '+version+'\n\n')
    return connected
  }
  return {origin,headers,refresh,url:shared?origin+prefix:undefined,close:()=>new Promise(resolve=>{
    server.close(resolve)
    server.closeAllConnections()
  })}
}
