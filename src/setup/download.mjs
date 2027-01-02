import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, realpath, rename, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

const exec = promisify(execFile)
const reserve = 128 * 1024 * 1024
const badDownload = 'Не удалось скачать компонент'
const badHash = 'Не совпадает контрольная сумма'

async function checkSpace(dir,bytes) {
  const {bavail,bsize}=await statfs(dir,{bigint:true})
  if (bavail*bsize<BigInt(bytes+reserve)) throw Error('Недостаточно места на диске')
}

const regular = name => {
  if (!/^[a-z0-9][a-z0-9_.+-]{0,173}[a-z0-9]$/i.test(name) || /^(con|nul|prn|aux|com\d|lpt\d)(\.|$)/i.test(name)) {
    throw Error('Недопустимое имя компонента')
  }
  return name
}

async function inspect(file, directory = false) {
  const stat = await lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (stat && (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink!==1))) {
    throw Error('Небезопасный путь к компоненту')
  }
  return stat
}

async function folder(parent, name) {
  const dir = path.join(parent, regular(name))
  await mkdir(dir).catch(e=>{ if (e.code!=='EEXIST') throw e })
  if (!await inspect(dir,true)) throw Error('Нужна папка компонентов')
  return dir
}

export async function checksum(file, signal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file,{signal})) hash.update(chunk)
  return hash.digest('hex')
}

function downloadError(message, retry = false) {
  return Object.assign(Error(message), { retry })
}

async function transfer({url,bytes,name}, file, start, {request,progress,signal}) {
  const slow = new AbortController()
  const combined = AbortSignal.any([signal,slow.signal])
  const timer = setTimeout(()=>slow.abort(),90000)
  const headers = { 'Accept-Encoding':'identity' }
  if (start) headers.Range='bytes='+start+'-'
  let response
  try {
    response = await request(url,{headers,signal:combined,credentials:'omit',referrerPolicy:'no-referrer'})
    if (!response.url?.startsWith('https://') || !response.body || ![200,206].includes(response.status)) {
      throw downloadError(badDownload+' · '+name+' · HTTP '+response.status,[408,429,500,502,503,504].includes(response.status))
    }
    // A server can ignore Range. Start again in that case, never append a full response.
    if (response.status===200) start=0
    else if (response.headers.get('content-range')!=='bytes '+start+'-'+(bytes-1)+'/'+bytes) {
      throw downloadError('Некорректный диапазон загрузки · '+name)
    }
    const length=response.headers.get('content-length')
    if (length && Number(length)!==bytes-start) throw downloadError('Неверный размер файла · '+name)
    let size=start, last=-1
    await pipeline(response.body,async function* (chunks) {
      for await (const chunk of chunks) {
        timer.refresh()
        size+=chunk.length
        if (size>bytes) throw downloadError('Неверный размер файла · '+name)
        const percent=Math.floor(size/bytes*100)
        if (percent!==last) {
          progress({phase:'download',component:name,percent,loaded:size,bytes})
          last=percent
        }
        yield chunk
      }
    },createWriteStream(file,{flags:start?'a':'w'}),{signal:combined})
    if (size!==bytes) throw downloadError(badDownload+' · '+name,true)
  } catch (error) {
    signal.throwIfAborted()
    if (error.retry!==undefined) throw error
    if (error.code==='ENOSPC') throw Error('Недостаточно места на диске')
    if (error.code && !/^ECONN|^ETIMEDOUT|^UND_ERR/.test(error.code) && !slow.signal.aborted) throw error
    throw downloadError(badDownload+' · '+name,true)
  } finally {
    clearTimeout(timer)
    await response?.body?.cancel().catch(()=>{})
  }
}

// The model CDN can stall on a multi-gigabyte response. Keep only a small
// window in memory and append complete ranges in order so .part is resumable.
async function rangedTransfer(spec,file,start,options,block) {
  const {request,signal,progress}=options
  const {url,bytes,name}=spec
  const batch=new AbortController()
  const combined=AbortSignal.any([signal,batch.signal])
  async function part(first) {
    const last=Math.min(bytes,first+block)-1
    const length=last-first+1
    const idle=new AbortController()
    const timer=setTimeout(()=>idle.abort(),90000)
    const headers={'Accept-Encoding':'identity',Range:'bytes='+first+'-'+last}
    let response
    try {
      response=await request(url,{headers,signal:AbortSignal.any([combined,idle.signal]),credentials:'omit',referrerPolicy:'no-referrer'})
      if (!response.url?.startsWith('https://')) throw downloadError(badDownload+' · '+name)
      if (response.status===200) throw Object.assign(downloadError(badDownload),{wholeFile:true})
      if (response.status!==206) {
        throw downloadError(badDownload+' · '+name+' · HTTP '+response.status,[408,429,500,502,503,504].includes(response.status))
      }
      if (!response.body) throw downloadError(badDownload+' · '+name,true)
      if (response.headers.get('content-range')!=='bytes '+first+'-'+last+'/'+bytes) {
        throw downloadError('Некорректный диапазон загрузки · '+name)
      }
      const result=Buffer.allocUnsafe(length)
      let n=0
      for await (const chunk of response.body) {
        timer.refresh()
        if (n+chunk.length>length) throw downloadError('Неверный размер файла · '+name)
        result.set(chunk,n)
        n+=chunk.length
      }
      if (n!==length) throw downloadError(badDownload+' · '+name,true)
      return result
    } catch (error) {
      signal.throwIfAborted()
      if (error.retry!==undefined) throw error
      throw downloadError(badDownload+' · '+name,true)
    } finally {
      clearTimeout(timer)
      await response?.body?.cancel().catch(()=>{})
    }
  }
  async function retryRange(first) {
    for (let attempt=0;;attempt++) {
      combined.throwIfAborted()
      try { return await part(first) }
      catch (error) {
        combined.throwIfAborted()
        if (!error.retry || attempt===2) throw error
        await delay(700*2**attempt,undefined,{signal:combined})
      }
    }
  }
  async function* chunks() {
    const queue=[]
    let cursor=start,loaded=start
    while (loaded<bytes) {
      while (queue.length<3 && cursor<bytes) {
        queue.push(retryRange(cursor).catch(error=>({error})))
        cursor+=block
      }
      const data=await queue.shift()
      if (data.error) throw data.error
      signal.throwIfAborted()
      yield data
      loaded+=data.length
      progress({phase:'download',component:name,loaded,bytes,percent:Math.floor(loaded/bytes*100)})
    }
  }
  try {
    await pipeline(chunks(),createWriteStream(file,{flags:start?'a':'w'}),{signal})
  } catch (error) {
    batch.abort()
    signal.throwIfAborted()
    if (error.code==='ENOSPC') throw Error('Недостаточно места на диске')
    if (error.wholeFile) return transfer(spec,file,0,options)
    // Each failed range already had a separate retry budget. Preserve .part
    // and let a later user retry resume from the last successful range.
    if (error.retry) error.retry=false
    throw error
  } finally { batch.abort() }
}

// All descriptors are constants in trusted application modules. No URL or output
// path supplied by a chat, a skill, or an HTTP client reaches this boundary.
export function packageTools({home,progress=()=>{},signal=new AbortController().signal,request=fetch,rangeSize=8*1024*1024}) {
  if (!Number.isSafeInteger(rangeSize) || rangeSize<1 || rangeSize>32*1024*1024) throw Error('Некорректный диапазон загрузки')
  const runtime = async()=>folder(await realpath(home),'runtime')

  async function obtain(spec,canRestart=true) {
    const {name,url,file,bytes,sha}=spec
    signal.throwIfAborted()
    if (!/^https:\/\//i.test(url) || !/^[0-9a-f]{64}$/.test(sha) || !Number.isSafeInteger(bytes) || bytes<=0) {
      throw Error('Некорректное описание компонента')
    }
    const packages=await folder(await runtime(),'packages')
    const dir=spec.folder ? await folder(packages,spec.folder) : packages
    const target=path.join(dir,regular(file))
    const part=target+'.part'
    const existing=await inspect(target)
    if (existing) {
      progress({phase:'verify',component:name})
      if (existing.size===bytes && await checksum(target,signal)===sha) return target
    }
    let resumed=false
    for (let attempt=0;;attempt++) {
      signal.throwIfAborted()
      let current=(await inspect(part))?.size||0
      if (current>bytes) { await rm(part);current=0 }
      if (!attempt) resumed=current>0
      if (current===bytes) break
      await checkSpace(dir,bytes-current)
      progress({phase:'download',component:name,loaded:current,bytes,percent:Math.floor(current/bytes*100)})
      try {
        const segmented=bytes>rangeSize && ['huggingface.co','files.pythonhosted.org','download-r2.pytorch.org'].includes(new URL(url).hostname)
        const download=segmented?rangedTransfer:transfer
        await download(spec,part,current,{request,signal,progress},rangeSize)
        break
      } catch (error) {
        signal.throwIfAborted()
        if (!error.retry || attempt>=2) throw error
        await delay(800*2**attempt,undefined,{signal})
      }
    }
    progress({phase:'verify',component:name})
    if ((await inspect(part))?.size!==bytes || await checksum(part,signal)!==sha) {
      await rm(part,{force:true})
      // Only a resumed download can inherit bad bytes from an earlier run.
      if (resumed && canRestart) return obtain(spec,false)
      throw Error(badHash+' · '+name)
    }
    signal.throwIfAborted()
    await inspect(target)
    await rename(part,target)
    return target
  }

  // Verify a previously installed runtime before looking for its archive. A user
  // can clear the download cache and still enable the plugin while offline.
  async function unpack({archive,folder:name,group,entries=[],stripRoot=false,check,component=name,bytes=0,repair=true}) {
    signal.throwIfAborted()
    if (!archive || typeof check!=='function') throw Error('Архив не проверен')
    const root=await runtime()
    const base=group ? await folder(root,group) : root
    const destination=path.join(base,regular(name))
    if (await inspect(destination,true)) {
      progress({phase:'verify',component})
      try { await check(destination);return destination }
      catch (error) {
        signal.throwIfAborted()
        if (!repair) throw error
      }
    }
    const zip=await obtain(archive)
    await checkSpace(base,bytes)
    progress({phase:'extract',component})
    const temp=await mkdtemp(path.join(base,'extract-'))
    let backup
    try {
      const tar=process.platform==='win32' ? path.join(process.env.SystemRoot,'System32','tar.exe') : 'tar'
      const options=stripRoot?['--strip-components','1']:[]
      await exec(tar,['-xf',zip,'-C',temp,...options,...entries],{signal,timeout:240000,windowsHide:true})
      progress({phase:'verify',component})
      await check(temp)
      signal.throwIfAborted()
      if (await inspect(destination,true)) {
        backup=await mkdtemp(path.join(base,'previous-'))
        await rename(destination,path.join(backup,'payload'))
      }
      try {
        for (let i=0;;i++) {
          signal.throwIfAborted()
          try { await rename(temp,destination);break }
          catch (error) {
            if (i===5 || !['EPERM','EBUSY','EACCES'].includes(error.code)) throw error
            await delay(150*(i+1),undefined,{signal})
          }
        }
      } catch (error) {
        if (backup) await rename(path.join(backup,'payload'),destination)
        throw error
      }
      if (backup) await rm(backup,{recursive:true,force:true,maxRetries:3})
      return destination
    } finally { await rm(temp,{recursive:true,force:true,maxRetries:3}) }
  }
  return {obtain,unpack}
}
