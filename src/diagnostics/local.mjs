import { randomBytes } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { splitPath } from '../paths.mjs'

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

export function checkEntry(entry) {
  const parts=splitPath(entry)
  if (parts.some(p=>denied.test(p)) || !/\.html$/i.test(entry)) throw Error('Укажите локальный HTML в папке игры')
  return parts.join('/')
}

// Automated tests use a private header. Previews use a separate loopback
// origin with an unguessable path and recheck project access on each request.
export async function serveGame(ctx, entry,{shared=false,permitted}={}) {
  const parents=checkEntry(entry).split('/')
  const file=parents.pop()
  const token=randomBytes(32).toString('hex')
  const headers={'x-free-code-check':token}
  const prefix='/'+token+'/'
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
        if (raw==='/') used=0
      } else if (req.headers['x-free-code-check']!==token) return reject(403)
      const url=decodeURIComponent(raw)
      if (!url.startsWith('/') || url.includes('\\')) return reject(404)
      const parts=splitPath(url==='/' ? file : url.slice(1))
      const ext=path.extname(parts.at(-1)).toLowerCase()
      if (parts.some(p=>denied.test(p)) || !Object.hasOwn(mime,ext)) return reject(404)
      if (['.json','.bin'].includes(ext) && !/^(?:assets|data|sprites|levels|models)$/i.test(parts[0])) return reject(404)
      const name=[...parents,...parts].join('/')
      const target=await ctx.input(name)
      const handle=await open(target,'r')
      try {
        const info=await handle.stat()
        if (!info.isFile() || info.nlink!==1 || info.size>16*1024**2 || (used+=info.size)>64*1024**2) return reject(413)
        const current=await stat(await ctx.input(name))
        if (info.ino!==current.ino || info.dev!==current.dev) return reject(403)
        const data=req.method==='HEAD' ? undefined : await handle.readFile({signal:ctx.signal})
        res.writeHead(200,{
          'Content-Type':mime[ext], 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
          'Cross-Origin-Resource-Policy':'same-origin', 'Referrer-Policy':shared?'same-origin':'no-referrer',
          'Content-Security-Policy':policy, 'Permissions-Policy':'camera=(), microphone=(), geolocation=()'
        })
        res.end(data)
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
  return {origin,headers,url:shared?origin+prefix:undefined,close:()=>new Promise(resolve=>{
    server.close(resolve)
    server.closeAllConnections()
  })}
}
