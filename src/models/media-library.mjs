import path from 'node:path'
import { freemem } from 'node:os'
import { randomUUID } from 'node:crypto'
import { check } from '../validate.mjs'
import { enginePlan, prepareEngine } from '../engines/isolate.mjs'
import { speechArchives, speechRuntime } from '../plugins/media/speech-runtime.mjs'
import { runtimePaths, visualArchive } from '../setup/diffusion.mjs'
import { packageTools } from '../setup/download.mjs'
import { mediaRoles } from '../../public/model-roles.mjs'
import { spaceShortfall } from '../../public/model-sizes.mjs'
import { prepareSpeech } from './speech-models.mjs'
import { mediaSpec, requireMemory, runMedia } from './media-inference.mjs'
import { mediaOptions, mediaSourceFor } from './media-options.mjs'
import { probeImage, visualCli } from './visual-runtime.mjs'
import { inspectLocalFile, registeredModels, registerLocal, verifyRegistered } from './local-registry.mjs'
import { defaultFolder, describe, diskSpace, fileInfo, folderList, modelFolder, modelPath, safeDirectory } from './storage.mjs'

const total=(files,field='bytes')=>files.reduce((sum,f)=>sum+f[field],0)
const runtimeKey=spec=>spec.engine||spec.role
async function remaining(home,asset) {
  const {ready,partial=0}=await describe(home,asset)
  return ready?0:asset.bytes-partial
}

export async function mediaRuntimePlan(store,spec,signal) {
  if(spec.engine==='onnx') return enginePlan(store,'media')
  const {archive,folder,bytes}=speechArchives[spec.role]||
    {archive:visualArchive,folder:runtimePaths(store.home,false).dir,bytes:65000000}
  const installed=await safeDirectory(path.join(store.home,'runtime',folder)).catch(()=>null)
  if (installed) {
    try {
      if(speechArchives[spec.role]) await speechRuntime(store.home,spec.role,signal)
      else await visualCli(store,signal)
      return {download:0,expanded:0,peak:0}
    } catch {signal?.throwIfAborted()}
  }
  const download=await remaining(store.home,archive)
  return {download,expanded:bytes,peak:download+bytes}
}

export function mediaLimits({ram,available,remaining,free,profileFree,sameVolume,runtime}) {
  const profileShort=spaceShortfall(runtime.peak,profileFree)
  const targetShort=spaceShortfall(remaining+(sameVolume?runtime.peak:0),free)
  const short=Math.max(profileShort,targetShort)
  const blocked=short?'Не хватает места на диске':ram>available*.9?'Мало свободной оперативной памяти':null
  return {short,blocked}
}

export function pickForHardware(options) {
  const order=['fit','quality','fast']
  return mediaRoles.map(role=>options.filter(o=>o.role===role && !o.blocked)
    .sort((a,b)=>order.indexOf(a.tier)-order.indexOf(b.tier))[0]?.id).filter(Boolean)
}

export async function mediaCatalog(store,folderId,signal) {
  const folder=await modelFolder(store,folderId)
  const [folders,free,profileFree,source,profile]=await Promise.all([folderList(store),diskSpace(folder.home),
    diskSpace(store.home),fileInfo(folder.home),fileInfo(store.home)])
  const resources={available:freemem(),free,profileFree,sameVolume:source.dev===profile.dev}
  const runtimes=new Map()
  const entries=registeredModels(store).filter(e=>e.kind==='media')
  const options=await Promise.all(mediaOptions.map(async spec=>{
    const {assets,...item}=spec
    const key=runtimeKey(spec)
    if (!runtimes.has(key)) runtimes.set(key,mediaRuntimePlan(store,spec,signal))
    const [runtime,...files]=await Promise.all([runtimes.get(key),...assets.map(async a=>({
      name:a.file,bytes:a.bytes,remaining:await remaining(folder.home,a)
    }))])
    const bytes=total(assets),download=total(files,'remaining')
    const limits=mediaLimits({...resources,ram:item.ram,remaining:download,runtime})
    return {...item,runtimeBytes:runtime.download,runtimePeak:runtime.peak,files,bytes,
      remaining:download,download:download+runtime.download,...limits}
  }))
  const records=[]
  for(const entry of entries){
    const {id,name,roles,provider,root,folderId}=entry
    signal?.throwIfAborted()
    let online=true
    try {
      mediaSpec(entry,roles[0])
      await verifyRegistered(store,entry,signal)
    } catch {
      signal?.throwIfAborted()
      online=false
    }
    records.push({id,name,roles,provider,folderId,path:root,online})
  }
  return {...resources,folderId:folder.id,folders,defaultFolder:defaultFolder(store),options,
    recommended:pickForHardware(options),assigned:{...store.get('mediaModels'),...(store.get('speechUseSystem')===true?{tts:'windows-sapi'}:{})},
    entries:records}
}

export async function probeMediaImport(store,{root,files,folderId},progress=()=>{},signal) {
  const spec=mediaSourceFor(files)
  check(spec,'Нужен проверенный комплект медиамодели. Сверьте все файлы, версию и SHA-256.')
  // Import order differs from download order, e.g. a decoder may sort first.
  const ordered=spec.assets.map(a=>files.find(f=>f.bytes===a.bytes && f.sha===a.sha))
  const item={id:randomUUID(),name:spec.name,kind:'media',provider:spec.id,roles:[spec.role],
    root,files:ordered,folderId,external:!folderId}
  mediaSpec(item,spec.role)
  requireMemory(spec)
  await verifyRegistered(store,item,signal)
  const runtime=await mediaRuntimePlan(store,spec,signal)
  check(!spaceShortfall(runtime.peak,await diskSpace(store.home)),'Не хватает места для движка в профиле')
  if (spec.engine==='onnx') {
    await prepareEngine(store,'media',{signal,progress})
    progress({phase:'test',component:item.name})
    const {peakRam,wallSeconds,size,shape}=await runMedia(store,item,spec.role,{probe:true},signal,progress)
    item.probe={peakRam,wallSeconds,size,shape}
  } else if (spec.role==='generateImage') item.probe=await probeImage(store,item,progress,signal)
  else if (spec.role==='generateVideo') {
    const {probeVideo}=await import('./video-models.mjs')
    item.probe=await probeVideo(store,item,progress,signal)
  } else await prepareSpeech(store,item,progress,signal)
  signal?.throwIfAborted()
  await verifyRegistered(store,item,signal)
  return item
}

export async function downloadMedia(store,{id,role,folderId,confirm},progress=()=>{},signal=new AbortController().signal) {
  const spec=mediaOptions.find(item=>item.id===id)
  check(spec && spec.role===role,'Несовместимая медиамодель. Выберите модель для этой задачи.')
  check(confirm===true && typeof folderId==='string','Подтвердите загрузку в выбранную папку.')
  const folder=await modelFolder(store,folderId)
  const info=(await mediaCatalog(store,folder.id,signal)).options.find(item=>item.id===id)
  check(!info.blocked,info.blocked)
  const {obtain}=packageTools({home:folder.home,signal,progress})
  const root=path.dirname(modelPath(folder.home,spec.assets[0]))
  const files=[]
  for(const a of spec.assets) {
    await modelFolder(store,folder.id)
    const file=await obtain(a)
    check(path.dirname(file)===root,'Файлы комплекта находятся в разных папках.')
    const result=await inspectLocalFile(root,a.file,signal)
    check(result.sha===a.sha && result.bytes===a.bytes,'Файл изменился после загрузки.')
    files.push(result)
  }
  const item=await probeMediaImport(store,{root,files,folderId:folder.id},progress,signal)
  signal.throwIfAborted()
  const saved=registerLocal(store,item)
  return {id:saved.id,name:saved.name,role,probe:item.probe}
}
