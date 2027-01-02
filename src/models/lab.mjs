import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { totalmem, freemem } from 'node:os'
import { open, unlink, rename, readdir, mkdtemp, rm } from 'node:fs/promises'
import { check } from '../validate.mjs'
import { enginePlan, prepareEngine, runEngine } from '../engines/isolate.mjs'
import { packageTools } from '../setup/download.mjs'
import { describe, diskSpace, fileInfo, modelFolder, modelPath, subdirectory } from './storage.mjs'
import { sourceInfo, sourceAssets, resolveOrigin } from './origins.mjs'
import { languageEntry, registerLocal, registeredModels, inspectLocalFile, verifyRegistered } from './local-registry.mjs'
import { diskTarget, diskMemory, diskPreview, diskReadEstimate } from '../../public/disk-targets.mjs'
import { diskSettings, transformersMemory } from './python-runtime.mjs'

const MiB=1024**2
const sum=items=>items.reduce((n,f)=>n+f.bytes,0)
const reserve=256*MiB

// A small private fixture in the selected directory. The OS may keep it
// entirely in cache, so this is an optimistic throughput measurement only.
export async function measureStorage(home,signal,readOnlyFile) {
  if(!readOnlyFile)check(await diskSpace(home)>reserve+16*MiB,'Недостаточно места для проверки чтения')
  const target=readOnlyFile||path.join(home,'.free-code-read-'+randomUUID()+'.tmp')
  const handle=await open(target,readOnlyFile?'r':'wx+',0o600)
  const buffer=randomBytes(MiB)
  try {
    if(!readOnlyFile) {
      for(let i=0;i<16;i++) {
        signal?.throwIfAborted()
        await handle.writeFile(buffer)
      }
      await handle.sync()
    }
    const start=performance.now()
    for(let i=0;i<16;i++) {
      signal?.throwIfAborted()
      const {bytesRead}=await handle.read(buffer,0,buffer.length,i*MiB)
      check(bytesRead===MiB,'Не удалось измерить чтение диска')
    }
    const seconds=Math.max(.001,(performance.now()-start)/1000)
    return {bytes:16*MiB,seconds,mbps:Math.round(16/seconds),cached:true}
  } finally { await handle.close();if(!readOnlyFile)await unlink(target) }
}

export function resources({kind,sourceBytes,download,engine,free,profileFree,sameVolume,options,target,ram=totalmem(),available=freemem()}) {
  const conversion=0
  const output=kind==='disk'?0:Math.ceil(sourceBytes*1.04)+16*MiB
  const peak=download+output+conversion
  const neededRam=kind==='disk'?diskMemory(sourceBytes,options||diskSettings(),target):transformersMemory(sourceBytes)
  const freeAfter=free-peak-(sameVolume?engine.peak:0)
  const diskBlocked=freeAfter<reserve || profileFree<engine.peak+reserve
  const blocked=diskBlocked?'Недостаточно места на диске':
    neededRam>ram*.88 || neededRam>available*.93?'Недостаточно свободной оперативной памяти':''
  return {conversion,output,peak,neededRam,ram,available,free,profileFree,sameVolume,diskBlocked,blocked}
}

async function resolvePlan(store,request,signal,verify) {
  const origin=await resolveOrigin(store,request,signal,verify)
  if(origin.ambiguous) return {view:origin}
  const {kind}=request
  const folder=await modelFolder(store,request.folderId??origin.input?.folderId)
  const source=sourceInfo(origin.key)
  const target=kind==='disk'?diskTarget(origin.key):undefined
  const options=target?diskSettings(request.options??origin.input?.options,target.key):undefined
  const assets=sourceAssets(origin.key)
  const installed=origin.input||registeredModels(store).find(x=>x.source===origin.key && !x.original &&
    (kind!=='disk' || x.folderId===folder.id) &&
    x.profile?.provider===(kind==='disk'?'disk':'transformers') && x.files.length===assets.length &&
    assets.every(f=>x.files.some(spec=>spec.sha===f.sha && spec.file===f.file)))
  const input=installed && await verifyRegistered(store,installed,signal).catch(err=>{
    signal?.throwIfAborted()
    if (origin.input) throw err
    return null
  })
  const sizes=await Promise.all(assets.map(async asset=>{
    const f=input?{ready:true}:await describe(folder.home,asset)
    return {file:asset.file,bytes:asset.bytes,remaining:f.ready?0:asset.bytes-(f.partial||0)}
  }))
  const engine=await enginePlan(store,kind,{repair:request.repair===true,signal})
  const download=sizes.reduce((a,b)=>a+b.remaining,0)
  const [free,profileFree]=await Promise.all([diskSpace(folder.home),diskSpace(store.home)])
  const sameVolume=(await fileInfo(folder.home)).dev===(await fileInfo(store.home)).dev
  const plan=resources({kind,download,sourceBytes:sum(assets),engine,free,profileFree,sameVolume,options,target})
  if (target) plan.blocked=diskPreview({...plan,sourceBytes:sum(assets),key:target.key},options).blocked
  const measurement=kind==='disk'?store.get('diskTest:'+(request.id||folder.id)):undefined
  const estimate=target?diskReadEstimate(target,measurement?.mbps):undefined
  const existing=kind==='disk'?input:registeredModels(store).findLast(x=>x.originRef===origin.ref && x.folderId===folder.id &&
    x.source===origin.key && x.originalSHA===origin.sha && (x.sourceRevision===source.revision ||
      (!x.sourceRevision && x.original===input?.id)))
  return {origin,assets,folder,input,options,existing,view:{kind,name:origin.name,key:origin.key,
    file:origin.file,source:source.id,revision:source.revision,snapshot:source.snapshot,arch:source.arch,
    publisher:origin.publisher,selectedByUser:origin.selectedByUser,license:source.license,files:sizes,
    sourceBytes:sum(assets),download,engine,options,measurement,estimate,...plan,
    location:modelPath(folder.home,{file:''}),input:input?.root,existing:existing?.id,repair:request.repair===true,
    previous:existing && store.get('measured:'+existing.id)}}
}
export async function labPlan(store,request,signal) {
  return (await resolvePlan(store,request,signal,false)).view
}
export async function diskTest(store,folderId,signal,id) {
  const {input}=await resolveOrigin(store,{kind:'disk',id,folderId},signal)
  const folder=await modelFolder(store,folderId)
  let file
  if(input) {
    await verifyRegistered(store,input,signal)
    const weights=input.files.find(f=>f.file.endsWith('.safetensors') && f.bytes>=16*MiB)
    check(weights,'Не найдены проверенные веса для измерения чтения')
    file=path.join(input.root,weights.file)
  }
  const measurement=await measureStorage(folder.home,signal,file)
  store.set('diskTest:'+(id||folder.id),measurement)
  return measurement
}

function access(request,source,token) {
  if(!token) return request
  check(typeof token==='string' && /^hf_[A-Za-z0-9_-]{12,180}$/.test(token),'Проверьте ключ доступа Hugging Face')
  const base='https://huggingface.co/'+source.id+'/resolve/'+source.revision+'/'
  return (url,options)=>{
    check(url.startsWith(base),'Неизвестный источник исходных весов')
    return request(url,{...options,headers:{...options.headers,Authorization:'Bearer '+token}})
  }
}

export async function probeAccess({origin,view,assets},signal,fetcher,token,progress=()=>{}) {
  const part=view.files.filter(f=>f.remaining && f.file.endsWith('.safetensors')).sort((a,b)=>b.bytes-a.bytes)[0]
  if (!part)return
  const source=sourceInfo(origin.key)
  const request=access(fetcher,source,token)
  const asset=assets.find(a=>a.file===part.file)
  progress({phase:'checking',component:source.id})
  let response
  try {
    response=await request(asset.url,{headers:{Range:'bytes=0-0'},credentials:'omit',
      referrerPolicy:'no-referrer',signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])})
    check(response.url?.startsWith('https://'),'Не удалось проверить источник весов')
    if ([401,403].includes(response.status)) throw Error('Hugging Face требует входа или принятия лицензии. Подтвердите доступ у владельца модели и повторите загрузку.')
    check([200,206].includes(response.status),'Исходные веса недоступны · HTTP '+response.status)
    const range=response.headers?.get('content-range')
    if(range)check(range.endsWith('/'+part.bytes),'Размер исходных весов изменился. Уточните ревизию модели.')
  } catch(error) {
    signal.throwIfAborted()
    if (error instanceof TypeError || error.name==='TimeoutError')throw Error('Не удалось связаться с хранилищем весов. Проверьте подключение и повторите попытку.')
    throw error
  } finally {await response?.body?.cancel().catch(()=>{})}
}

async function retrieve(store,plan,progress,signal,fetcher,token) {
  const {folder,assets,input,view,origin,options}=plan
  if (input) return input
  const source=sourceInfo(origin.key)
  const request=access(fetcher,source,token)
  const {obtain}=packageTools({home:folder.home,signal,progress,request})
  const files=[]
  for(const spec of assets) {
    signal.throwIfAborted()
    let file
    try { file=await obtain(spec) }
    catch (error) {
      if (/HTTP (401|403)\b/.test(error.message)) throw Error('Hugging Face требует входа или принятия лицензии. Подтвердите доступ у владельца модели и повторите загрузку.')
      throw error
    }
    const info=await fileInfo(file)
    files.push({file:spec.file,bytes:spec.bytes,sha:spec.sha,stamp:[info.size,info.mtimeMs,info.ctimeMs,info.ino].join('/')})
  }
  const disk=view.kind==='disk'
  return languageEntry({name:disk?origin.name:source.id.split('/').pop()+' · оригинал',source:origin.key,
    provider:disk?'disk':'transformers',folderId:folder.id,root:path.dirname(modelPath(folder.home,assets[0])),
    files,parameters:source.parameters,context:source.context,options,...(disk?{originRef:origin.ref}:{})})
}

// A repeated run can be deterministic. Only reuse a complete, verified
// derivative of the same original, in the chosen library, for the same source.
export async function matchingCopy(store,plan,input,files,signal) {
  const prior=plan.existing
  if(!prior || prior.original!==input.id || prior.folderId!==plan.folder.id ||
      prior.source!==plan.origin.key || prior.originRef!==plan.origin.ref ||
      prior.originalSHA!==plan.origin.sha || prior.profile?.provider!=='transformers' ||
      prior.files.length!==files.length || !files.every(f=>prior.files.some(p=>
        p.file===f.file && f.bytes===p.bytes && f.sha===p.sha)))return
  try { await verifyRegistered(store,prior,signal,{full:true}) }
  catch {signal.throwIfAborted();return}
  return registeredModels(store).find(x=>x.id===prior.id && x.root===prior.root)
}

async function createCopy(store,plan,input,progress,signal) {
  const {origin,folder,view}=plan
  const base=await subdirectory(await subdirectory(folder.home,'runtime'),'packages')
  const dir=await mkdtemp(path.join(base,'process-'))
  const source=sourceInfo(origin.key)
  const memoryMiB=Math.ceil(view.neededRam/MiB)
  const target=path.join(base,'heretic-'+origin.key+'-'+randomUUID())
  try {
    const comparison=await runEngine(store,'heretic','heretic',{model:input.root,output:dir},
      {signal,memoryMiB,timeout:6*60*60*1000,onEvent:e=>{if(e.kind==='stage')progress(e)}})
    signal.throwIfAborted()
    const files=[]
    for(const file of (await readdir(dir)).sort()) {
      check(/^(?:[A-Za-z0-9_+-]+\.(?:json|txt|jinja|safetensors)|model\.safetensors\.index\.json)$/.test(file),
        'Неожиданный файл в обработанной модели')
      files.push(await inspectLocalFile(dir,file,signal))
    }
    check(files.some(f=>f.file.endsWith('.safetensors')),'Результат не содержит весов')
    progress({phase:'test',component:'Free Code · CPU'})
    const probe=await runEngine(store,'heretic','inference',{model:dir,context:source.context,maxTokens:10,
      messages:[{role:'user',content:'Reply with the word Hello.'}]},{signal,memoryMiB,timeout:900000})
    check(probe.text?.trim(),'Копия не прошла контрольный запуск')
    signal.throwIfAborted()
    await modelFolder(store,folder.id)
    const previous=await matchingCopy(store,plan,input,files,signal)
    signal.throwIfAborted()
    if(previous)return {previous,comparison,probe:probe.text,sourceRevision:source.revision}
    await rename(dir,target)
    return languageEntry({name:origin.name+' · Heretic',source:origin.key,provider:'transformers',
      root:target,folderId:folder.id,files,parameters:source.parameters,context:source.context,comparison,
      original:input.id,originRef:origin.ref,sourceRevision:source.revision,
      originalGGUF:origin.file,originalSHA:origin.sha,selectedByUser:origin.selectedByUser===true,probe:probe.text})
  } finally { await rm(dir,{recursive:true,force:true,maxRetries:3}) }
}

export async function runLab(store,request,progress,signal,fetcher=fetch) {
  const plan=await resolvePlan(store,request,signal,true)
  const {kind}=request
  const {view,folder,existing}=plan
  check(!view.ambiguous,'Укажите точную модификацию исходных весов')
  if (existing && kind==='heretic' && !request.repeat) {
    await verifyRegistered(store,existing,signal,{full:true})
    return {id:existing.id,reused:true,comparison:existing.comparison}
  }
  check(!view.blocked,view.blocked)
  check(request.confirm===true,'Подтвердите локальную обработку')
  const additions=Number(!plan.input)+Number(kind==='heretic')
  check(registeredModels(store).length+additions<=512,'Слишком много подключённых моделей')
  signal.throwIfAborted()
  await probeAccess(plan,signal,fetcher,request.accessToken,progress)
  await prepareEngine(store,kind,{signal,progress,request:fetcher,repair:request.repair===true})
  await modelFolder(store,folder.id)
  const input=await retrieve(store,plan,progress,signal,fetcher,request.accessToken)
  await verifyRegistered(store,input,signal)
  if (kind==='disk') {
    const target=diskTarget(plan.origin.key)
    progress({phase:'test',component:target.name+' · CPU'})
    const test=await runEngine(store,'disk','disk',{model:input.root,...plan.options,context:input.profile.context,
      maxTokens:4,template:target.template,messages:[{role:'user',content:'Hello!'}]},
      {signal,timeout:plan.options.timeoutSeconds*1000,memoryMiB:plan.options.limitGiB*1024,
        onEvent:e=>{if(e.kind==='prefill')progress({phase:'test',component:target.name+' · '+e.current+' / '+e.total,percent:e.percent})}})
    const first=test.rounds[0]
    const routes=(test.promptTokens+first.tokens-1)*target.layers*target.selected
    check(test.layers===target.layers && test.expertCount===target.experts*target.layers && first.routed===routes &&
      first.tokens>0 && test.text?.trim(),'Модель не прошла пробный запуск')
    signal.throwIfAborted()
    const entry=registerLocal(store,input)
    store.set('registeredModels',registeredModels(store).map(e=>e.id===entry.id?{...e,options:plan.options}:e))
    store.set('measured:'+entry.id,{...test.rounds[0],peakRam:test.peakRam,cacheBytes:test.cacheBytes,kvBytes:test.kvBytes,
      limit:test.limit,cpuSeconds:test.cpuSeconds,at:Date.now()})
    return {id:entry.id,metrics:test.rounds[0]}
  }
  const original=registerLocal(store,input)
  const result=await createCopy(store,plan,original,progress,signal)
  if(result.previous) {
    signal.throwIfAborted()
    const {previous,comparison,probe,sourceRevision}=result
    const entries=registeredModels(store)
    check(entries.some(e=>e.id===previous.id && e.root===previous.root),'Список моделей изменился. Повторите проверку.')
    store.set('registeredModels',entries.map(e=>e.id===previous.id?{...e,comparison,probe,sourceRevision}:e))
    return {id:previous.id,original:original.id,comparison,identical:true}
  }
  try {
    signal.throwIfAborted()
    const entry=registerLocal(store,result)
    return {id:entry.id,original:original.id,comparison:entry.comparison}
  } catch(error) {
    // Only the fresh directory returned by createCopy belongs to this failed operation.
    if(!registeredModels(store).some(entry=>entry.root===result.root))
      await rm(result.root,{recursive:true,force:true,maxRetries:3})
    throw error
  }
}
