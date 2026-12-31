import path from 'node:path'
import { totalmem } from 'node:os'
import { lstat, realpath, statfs, unlink } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { models, modelAssets } from './catalog.mjs'
import { directMLDownloads, directMLModel } from './directml-runtime.mjs'
import { setupDirectML } from './directml.mjs'
import { listModels, stopModels, withLocalRuntime } from './index.mjs'
import { checksum, packageTools } from '../setup/download.mjs'
import { setupLlamaRuntime } from '../setup/llama-runtime.mjs'
import { inspectHardware } from '../setup/hardware.mjs'
import { catalogProfile } from '../setup/model-set.mjs'
import { diffusionWeights } from '../setup/diffusion.mjs'
import { directMLFiles } from '../setup/image-directml.mjs'
import { setupPlugin } from '../setup/index.mjs'
import { checkRemoteChange } from './remote.mjs'
import { modelSettings, defaults, settings } from '../settings.mjs'
import { check, choice } from '../validate.mjs'
import { capability, pluginAllowed, limitedNotice } from '../../public/capabilities.mjs'
import { spaceShortfall, tooLargeForRAM } from '../../public/model-sizes.mjs'

const modelEntries=models.map(entry=>({...entry,...modelAssets(entry,true),capability:capability(entry)}))
const images=['fast','photo'].flatMap(quality=>[
  {id:'image-'+quality,role:'image',quality,device:'cpu',name:diffusionWeights(quality)[0].name,weights:diffusionWeights(quality)},
  {id:'image-'+quality+'-dml',role:'image',quality,device:'gpu',name:quality==='photo'?'Realistic Vision 1.4':'SDXS-512 DreamShaper',
    weights:directMLFiles(quality).slice(1)}
])
// Releases before the shared package cache kept the starter GGUF one
// directory higher. Offer management only if that exact file still exists.
const starter=modelEntries.find(entry=>entry.id==='coder-05')
const entries=[...modelEntries,
  {...starter,id:'starter',weights:starter.weights.map(asset=>({...asset,legacy:true}))},
  {...directMLModel,role:'analysis',capability:'basic',standalone:true,weights:directMLDownloads.filter(f=>f.folder)},
  ...images]
const roles=['default','code','analysis','vision']
const changed='Настройки изменились. Повторите установку.'
const invalid='Небезопасный путь к компоненту'
const missing='Сначала скачайте модель'
const select=id=>{
  const entry=entries.find(m=>m.id===id)
  check(entry,'Выберите модель из списка')
  return entry
}
const filesOf=entry=>entry.projector?[...entry.weights,entry.projector]:entry.weights
const pathFor=(home,file)=>path.join(home,'runtime',file.legacy?'':'packages',file.folder||'',file.file)
const normal=file=>process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file)

function assigned(store,entry,{model,routing}=store.config()) {
  if (entry.role==='image') {
    const saved=store.get('components')?.image
    return saved?.backend==='native' && saved.quality===entry.quality &&
      (saved.engine==='directml')===(entry.device==='gpu') && store.get('installed').includes('image')?['image']:[]
  }
  const names=new Set(filesOf(entry).map(asset=>normal(pathFor(store.home,asset))))
  return roles.filter(role=>{
    const p=role==='default'?model:routing[role]
    if (entry.standalone) return p?.provider==='directml'
    return p?.provider==='llama' && [p.gguf,p.mmproj].some(file=>file && names.has(normal(file)))
  })
}

async function stat(name) {
  return lstat(name).catch(error=>{ if(error.code!=='ENOENT') throw error })
}

// No path supplied by a chat or browser is ever resolved here. Check every
// enclosing directory, including Windows junctions, before accessing a file.
async function describe(home,asset) {
  let parent=home
  for(const name of ['runtime',!asset.legacy && 'packages',asset.folder].filter(Boolean)){
    parent=path.join(parent,name)
    const folder=await stat(parent)
    if (!folder) return {size:0,ready:false,files:[]}
    check(folder.isDirectory() && !folder.isSymbolicLink() && normal(await realpath(parent))===normal(parent),invalid)
  }
  const base=pathFor(home,asset)
  const files=[]
  let size=0,ready=false,partial=0
  for(const file of [base,base+'.part']){
    const info=await stat(file)
    if (!info) continue
    check(info.isFile() && !info.isSymbolicLink() && info.nlink===1,invalid)
    files.push(file)
    size+=info.size
    if(file===base) ready=info.size===asset.bytes
    else partial=info.size<=asset.bytes?info.size:0
  }
  return {files,size,ready,partial}
}
async function inspect(store,entry) {
  const parts=await Promise.all(filesOf(entry).map(f=>describe(store.home,f)))
  const main=parts.slice(0,entry.weights.length)
  const vision=entry.projector?parts.at(-1):null
  const bytes=entry.weights.reduce((sum,f)=>sum+f.bytes,0)
  return {
    id:entry.id,name:entry.name,role:entry.role,capability:entry.capability,device:entry.device,
    bytes,stored:parts.reduce((sum,f)=>sum+f.size,0),ready:main.every(f=>f.ready),
    remaining:main.reduce((sum,f,i)=>sum+(f.ready?0:entry.weights[i].bytes-(f.partial||0)),0),
    parts:main.length,vision:entry.projector?.bytes||0,visionReady:!!vision?.ready,
    visionRemaining:vision&&!vision.ready?entry.projector.bytes-(vision.partial||0):0,
    present:parts.some(f=>f.files.length),roles:assigned(store,entry)
  }
}

export async function library(store) {
  const {bavail,bsize}=await statfs(store.home)
  const models=await Promise.all(entries.map(entry=>inspect(store,entry)))
  return {free:bavail*bsize,ram:totalmem(),models:models.filter(m=>m.id!=='starter'||m.present||m.roles.length)}
}

export async function downloadLocal(store,{id,vision=false},progress,signal,packages=packageTools) {
  const entry=select(id==='starter'?'coder-05':id)
  check(typeof vision==='boolean' && (!vision || entry.projector),'Модель не принимает изображения')
  const info=await inspect(store,entry)
  const {bavail,bsize}=await statfs(store.home)
  const total=info.remaining+(vision?info.visionRemaining:0)
  check(!spaceShortfall(total,bavail*bsize),'Не хватает места на диске')
  const {obtain}=packages({home:store.home,signal,progress})
  for(const f of vision?filesOf(entry):entry.weights) {
    signal.throwIfAborted()
    await obtain(f)
  }
  return {id}
}

export async function activateLocal(store,{id,role='default',vision=false},progress,signal) {
  const entry=select(id)
  const original=store.config()
  const info=await inspect(store,entry)
  check(info.ready && typeof vision==='boolean' && (!vision || info.visionReady),missing)
  const {home}=store
  const done=()=>{
    signal.throwIfAborted()
    const current=store.config()
    check(isDeepStrictEqual(original.model,current.model) && isDeepStrictEqual(original.routing,current.routing),changed)
  }
  if (entry.role==='image') {
    check(pluginAllowed(original.model,'image'),limitedNotice)
    const paths={sdEngine:'native',imageQuality:entry.quality,imageDevice:entry.device}
    const config=settings({paths},original)
    const {paths:installed,...component}=await setupPlugin('image',{home,config,progress,signal,preferDirectML:entry.device==='gpu'})
    done()
    check(isDeepStrictEqual(original.paths,store.config().paths),changed)
    check((component.engine==='directml')===(entry.device==='gpu'),'Не удалось задействовать GPU')
    store.installPlugin('image',{...installed,...paths},component)
    return {id,device:component.device}
  }
  choice(role,roles,'Назначить для')
  check(role!=='vision'||vision,'Модель не принимает изображения')
  if (role!=='default') check((original.model.model || original.model.gguf) && original.model.provider!=='remote' &&
    !Object.values(original.routing).some(p=>p?.provider==='remote'),'Сначала подключите основную локальную модель')
  const hardware=await inspectHardware(home)
  check(!tooLargeForRAM(info.bytes+(vision?info.vision:0),hardware.ramBytes),'Для этой модели может не хватить памяти')
  const env={home,signal,progress,hardware,device:'auto'}
  let profile,status
  if (entry.standalone) {
    profile=modelSettings(await setupDirectML({...env,withDevice:work=>withLocalRuntime(signal,work,true)}))
    status={device:'gpu'}
  } else {
    for(const f of vision?filesOf(entry):entry.weights) {
      progress({phase:'verify',component:f.name})
      check(await checksum(pathFor(home,f),signal)===f.sha,'Не совпадает контрольная сумма · '+f.name)
    }
    const engine=await setupLlamaRuntime(env)
    const gguf=pathFor(home,entry.weights[0])
    profile=catalogProfile(entry,engine,gguf,vision?pathFor(home,entry.projector):'')
    progress({phase:'test',component:entry.name})
    ;[status]=await listModels(profile,signal)
    check(status,'Модель не найдена')
  }
  done()
  if(role==='default') {
    store.installModels({model:profile,routing:{...defaults.routing}})
  } else {
    store.installModels({routing:{...original.routing,enabled:true,[role]:profile}})
  }
  return {id,device:status.device,acceleration:status.acceleration,gpuCount:status.gpuCount}
}

export async function disconnectLocal(store,{id,confirm}) {
  check(confirm===true,'Подтвердите отключение модели')
  const entry=select(id)
  await stopModels()
  const active=assigned(store,entry)
  check(active.length,changed)
  store.transaction(()=>{
    if (active.includes('image')){
      const components=store.get('components')||{}
      delete components.image
      store.set('components',components)
      store.set('installed',store.get('installed').filter(key=>key!=='image'))
    } else {
      const routing=Object.fromEntries(active.filter(r=>r!=='default').map(r=>[r,null]))
      const before=store.config()
      const patch=active.includes('default') ? {model:defaults.model,routing:defaults.routing,taskMode:'normal'} : {routing}
      checkRemoteChange(store,before,settings(patch,before))
      store.configure(patch)
    }
  })
  return true
}

export async function removeLocal(store,{id,confirm}) {
  check(confirm===true,'Подтвердите удаление модели')
  const entry=select(id)
  const allowed=()=>check(!assigned(store,entry).length,'Сначала отключите модель')
  allowed()
  let removed=0
  // Only unlink the registered weight files and their partial downloads.
  // Never delete a directory, a shared inference runtime or an imported file.
  const all=await Promise.all(filesOf(entry).map(asset=>describe(store.home,asset)))
  const previous=store.get('beforeApi')
  if (previous && entry.role!=='image' && assigned(store,entry,previous).length) store.set('beforeApi',null)
  for(const parts of all){
    for(const file of parts.files) {
      allowed()
      await unlink(file)
      removed++
    }
  }
  return {removed}
}
