import { createHash } from 'node:crypto'
import { lstat, realpath, writeFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { paths, splitPath } from '../paths.mjs'
import { check } from '../validate.mjs'
import { locks } from '../design-sources/resources.mjs'

// Only these three reviewed packages. A lock upgrade requires a new review
// of the archive format, limits and package layout before enabling this path.
const frozen=JSON.stringify(locks.react)
const expected='9ac46977b315791cacc70bef245d23dec9db5d73567ddca37faa27628937eff9'
export const pinnedReact=lock=>lock===locks.react && JSON.stringify(lock)===frozen &&
  createHash('sha256').update(frozen).digest('hex')===expected

const invalid='Некорректный архив пакета React.'
const compressed=2*1024**2
const unpacked=8*1024**2
const zero=bytes=>bytes.every(b=>b===0)

// A narrow ustar reader for the pinned npm archives only. No directories,
// extended metadata, link entries, path prefixes or filesystem attributes.
export function reactEntries(tar) {
  check(tar.length<=unpacked && tar.length%512===0,invalid)
  const entries=new Map(),names=new Set()
  let at=0
  while (tar[at]) {
    const h=tar.subarray(at,at+512)
    const end=h.indexOf(0)
    check(h[156]===48 && h.toString('hex',257,265)==='7573746172003030' &&
      end>0 && end<100 && zero(h.subarray(end,100)) && zero(h.subarray(157,257)) && zero(h.subarray(345)),invalid)
    const name=h.toString('latin1',0,end)
    check(/^package\/[a-zA-Z0-9_-][a-zA-Z0-9._/-]*$/.test(name) && !names.has(name.toLowerCase()),invalid)
    const relative=name.slice(8)
    check(splitPath(relative).length<=4 && names.size<128,invalid)
    names.add(name.toLowerCase())
    const value=h.toString('latin1',124,136).replace(/[\0 ]+$/,'')
    check(/^[0-7]{1,11}$/.test(value),invalid)
    const size=parseInt(value,8)
    at+=512
    check(size<=2*1024**2 && at+size<=tar.length,invalid)
    entries.set(relative,tar.subarray(at,at+size))
    at+=Math.ceil(size/512)*512
  }
  check(at+1024<=tar.length && zero(tar.subarray(at)) && entries.has('package.json'),invalid)
  return entries
}

async function download(entry,signal,request) {
  const response=await request(entry.resolved,{signal,credentials:'omit',redirect:'error',headers:{'accept-encoding':'identity'}})
  check(response.status===200 && response.body && !response.redirected &&
    (!response.url || response.url===entry.resolved),'Реестр npm не вернул пакет React.')
  if (Number(response.headers.get('content-length'))>compressed) {
    await response.body.cancel()
    throw Error(invalid)
  }
  const chunks=[]
  let size=0
  for await (const chunk of response.body) {
    signal.throwIfAborted()
    size+=chunk.length
    check(size<=compressed,invalid)
    chunks.push(chunk)
  }
  const bytes=Buffer.concat(chunks)
  check('sha512-'+createHash('sha512').update(bytes).digest('base64')===entry.integrity,'Не совпала контрольная сумма пакета React.')
  return reactEntries(gunzipSync(bytes,{maxOutputLength:unpacked}))
}

export async function installPinnedReact(tmp,signal,request=fetch) {
  check(pinnedReact(locks.react),'Изменился комплект React. Для установки требуется npm.')
  const {packages}=JSON.parse(frozen)
  check((await lstat(tmp)).isDirectory(),invalid)
  const ctx=paths(await realpath(tmp))
  const limit=AbortSignal.any([signal,AbortSignal.timeout(90000)])
  for (const name of ['react','react-dom','scheduler']) {
    limit.throwIfAborted()
    const folder='node_modules/'+name
    const entry=packages[folder]
    check(entry.resolved==='https://registry.npmjs.org/'+name+'/-/'+name+'-'+entry.version+'.tgz',invalid)
    const files=await download(entry,limit,request).catch(error=>{
      signal.throwIfAborted()
      if (limit.aborted || error instanceof TypeError) throw Error('Не удалось получить пакет React из реестра npm.')
      throw error
    })
    const meta=JSON.parse(files.get('package.json').toString('utf8'))
    check(meta.name===name && meta.version===entry.version && meta.license===entry.license,invalid)
    for (const [file,content] of files) {
      limit.throwIfAborted()
      await writeFile(await ctx.output(folder+'/'+file),content,{flag:'wx',signal:limit})
    }
  }
}
