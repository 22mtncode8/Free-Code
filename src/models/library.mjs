import path from 'node:path'
import { protectsRollback, registeredModels } from './local-registry.mjs'
import { rememberVerifiedGGUF } from './gguf-integrity.mjs'
import { rebaseRegistered, updateProjectPins } from './relocate.mjs'
export { relocateRegistered } from './relocate.mjs'
import { totalmem } from 'node:os'
import { unlink } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { modelAssets } from './catalog.mjs'
import { downloadable, sourceForHash } from './origins.mjs'
import { directMLDownloads, directMLModel } from './directml-runtime.mjs'
import { setupDirectML } from './directml.mjs'
import { listModels, stopModels, withLocalRuntime } from './index.mjs'
import { packageTools } from '../setup/download.mjs'
import { setupLlamaRuntime } from '../setup/llama-runtime.mjs'
import { inspectHardware } from '../setup/hardware.mjs'
import { catalogProfile } from '../setup/model-set.mjs'
import { diffusionWeights } from '../setup/diffusion.mjs'
import { directMLFiles } from '../setup/image-directml.mjs'
import { setupPlugin } from '../setup/index.mjs'
import { registered, folderList, defaultFolder, modelFolder, diskSpace, sameFile, modelPath as pathFor, describe, copyAssets, verifyAsset } from './storage.mjs'
import { checkRemoteChange } from './remote.mjs'
import { modelSettings, defaults, settings } from '../settings.mjs'
import { check, choice } from '../validate.mjs'
import { capability, pluginAllowed, limitedNotice } from '../../public/capabilities.mjs'
import { spaceShortfall, tooLargeForRAM } from '../../public/model-sizes.mjs'

const modelEntries=downloadable.map(entry=>({...entry,...modelAssets(entry,true),capability:capability(entry)}))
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
const missing='Сначала скачайте модель'
const select=id=>{
  const entry=entries.find(m=>m.id===id)
  check(entry,'Выберите модель из списка')
  return entry
}
const filesOf=entry=>entry.projector?[...entry.weights,entry.projector]:entry.weights
function assigned(store,entry,folder,{model,routing}=store.config()) {
  if (entry.role==='image') {
    const saved=store.get('components')?.image
    return !store.get('mediaModels')?.generateImage && saved?.backend==='native' && (saved.folderId||'profile')===folder.id && saved.quality===entry.quality &&
      (saved.engine==='directml')===(entry.device==='gpu') && store.get('installed').includes('image')?['image']:[]
  }
  const names=filesOf(entry).map(asset=>pathFor(folder.home,asset))
  return roles.filter(role=>{
    const p=role==='default'?model:routing[role]
    if (entry.standalone) return p?.provider==='directml' && (p.folderId||'profile')===folder.id
    return p?.provider==='llama' && [p.gguf,p.mmproj].some(file=>names.some(name=>sameFile(name,file)))
  })
}

async function inspect(store,entry,folder) {
  const parts=await Promise.all(filesOf(entry).map(f=>describe(folder.home,f)))
  const main=parts.slice(0,entry.weights.length)
  const vision=entry.projector?parts.at(-1):null
  const bytes=entry.weights.reduce((sum,f)=>sum+f.bytes,0)
  return {
    id:entry.id,name:entry.name,role:entry.role,capability:entry.capability,device:entry.device,
    bytes,stored:parts.reduce((sum,f)=>sum+f.size,0),ready:main.every(f=>f.ready),
    remaining:main.reduce((sum,f,i)=>sum+(f.ready?0:entry.weights[i].bytes-(f.partial||0)),0),
    heretic:entry.id!=='starter' && !!sourceForHash(entry.weights[0]?.sha),
    parts:main.length,vision:entry.projector?.bytes||0,visionReady:!!vision?.ready,
    visionRemaining:vision&&!vision.ready?entry.projector.bytes-(vision.partial||0):0,
    present:parts.some(f=>f.files.length),roles:assigned(store,entry,folder),folderId:folder.id
  }
}

export async function library(store,{folderId=defaultFolder(store)}={}) {
  const folders=await folderList(store)
  check(folders.some(f=>f.id===folderId),'Выберите зарегистрированную папку моделей')
  const sources=registered(store)
  const online=sources.filter((_,i)=>folders[i].online)
  const target=folders.find(f=>f.id===folderId && f.online)||folders[0]
  const preferred=store.get('modelLocations')||{}
  const models=await Promise.all(entries.map(async entry=>{
    const rows=await Promise.all(online.filter(f=>!entry.weights[0].legacy||f.id==='profile')
      .map(f=>inspect(store,entry,f)))
    const copies=rows.filter(m=>m.present || m.roles.length)
    const primary=copies.find(m=>m.roles.length) || copies.find(m=>m.folderId===preferred[entry.id]) || copies.find(m=>m.folderId===target.id) ||
      copies.find(m=>m.ready) || copies[0] || rows.find(m=>m.folderId===target.id) || rows[0]
    return {...primary,copies:copies.map(m=>m.folderId),locations:rows.map(m=>({
      folderId:m.folderId,ready:m.ready,visionReady:m.visionReady,remaining:m.remaining,visionRemaining:m.visionRemaining,
      stored:m.stored,roles:m.roles,present:m.present
    }))}
  }))
  return {free:target.free,folderId:target.id,defaultFolder:defaultFolder(store),folders,ram:totalmem(),
    models:models.filter(m=>m.id!=='starter'||m.present||m.roles.length)}
}

export async function downloadLocal(store,{id,vision=false,folderId},progress,signal,packages=packageTools) {
  const entry=select(id==='starter'?'coder-05':id)
  check(typeof vision==='boolean' && (!vision || entry.projector),'Модель не принимает изображения')
  const folder=await modelFolder(store,folderId)
  const info=await inspect(store,entry,folder)
  const total=info.remaining+(vision?info.visionRemaining:0)
  check(!spaceShortfall(total,await diskSpace(folder.home)),'Не хватает места на диске')
  const {obtain}=packages({home:folder.home,signal,progress})
  for(const f of vision?filesOf(entry):entry.weights) {
    signal.throwIfAborted()
    await obtain(f)
  }
  store.set('modelLocations',{...store.get('modelLocations'),[entry.id]:folder.id})
  return {id}
}

export async function activateLocal(store,{id,role='default',vision=false,folderId},progress,signal) {
  const entry=select(id)
  const original=store.config()
  const folder=await modelFolder(store,folderId)
  const info=await inspect(store,entry,folder)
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
    const {paths:installed,...component}=await setupPlugin('image',{home,modelHome:folder.home,config,progress,signal,preferDirectML:entry.device==='gpu'})
    done()
    check(isDeepStrictEqual(original.paths,store.config().paths),changed)
    check((component.engine==='directml')===(entry.device==='gpu'),'Не удалось задействовать GPU')
    store.installPlugin('image',{...installed,...paths},{...component,folderId:folder.id})
    return {id,device:component.device}
  }
  choice(role,roles,'Назначить для')
  check(role!=='vision'||vision,'Модель не принимает изображения')
  if (role!=='default') check((original.model.model || original.model.gguf) && original.model.provider!=='remote' &&
    !Object.values(original.routing).some(p=>p?.provider==='remote'),'Сначала подключите основную локальную модель')
  const hardware=await inspectHardware(home)
  check(!tooLargeForRAM(info.bytes+(vision?info.vision:0),hardware.ramBytes),'Для этой модели может не хватить памяти')
  const env={home,modelHome:folder.home,folderId:folder.id,signal,progress,hardware,device:'auto'}
  let profile,status
  if (entry.standalone) {
    profile=modelSettings(await setupDirectML({...env,withDevice:work=>withLocalRuntime(signal,work,true)}))
    status={device:'gpu'}
  } else {
    for(const f of vision?filesOf(entry):entry.weights) {
      progress({phase:'verify',component:f.name})
      const verified=await verifyAsset(folder.home,f,signal)
      await rememberVerifiedGGUF(store,folder,verified,f,signal)
    }
    const engine=await setupLlamaRuntime(env)
    const gguf=pathFor(folder.home,entry.weights[0])
    profile=catalogProfile(entry,engine,gguf,vision?pathFor(folder.home,entry.projector):'')
    progress({phase:'test',component:entry.name})
    ;[status]=await listModels({...profile,remoteStore:store},signal)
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

export async function disconnectLocal(store,{id,confirm,folderId}) {
  check(confirm===true,'Подтвердите отключение модели')
  const entry=select(id)
  await stopModels()
  const active=assigned(store,entry,await modelFolder(store,folderId))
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

export async function removeLocal(store,{id,confirm,folderId}) {
  check(confirm===true,'Подтвердите удаление модели')
  const entry=select(id)
  const folder=await modelFolder(store,folderId)
  check(!entry.weights[0].legacy || folder.id==='profile',missing)
  const targets=filesOf(entry).map(asset=>pathFor(folder.home,asset))
  const allowed=()=>{
    check(!assigned(store,entry,folder).length,'Сначала отключите модель')
    check(!protectsRollback(store,targets),
      'Эти файлы нужны для восстановления исходной модели. Сначала уберите производную копию из списка.')
    if(entry.role==='image' && store.get('mediaModels')?.generateImage) {
      const image=store.get('components')?.image
      check(image?.backend!=='native' || image.quality!==entry.quality || (image.folderId||'profile')!==folder.id ||
        (image.engine==='directml')!==(entry.device==='gpu'),'Модель сохранена для возврата после отключения генератора. Сначала снимите назначение в разделе «Медиа».')
    }
    check(!registeredModels(store).some(item=>item.files.some(f=>targets.some(file=>sameFile(file,path.join(item.root,f.file))))),
      'Эти файлы подключены через библиотеку. Сначала уберите соответствующее назначение и запись из списка.')
  }
  allowed()
  let removed=0
  // Only unlink the registered weight files and their partial downloads.
  // Never delete a directory, a shared inference runtime or an imported file.
  const all=await Promise.all(filesOf(entry).map(asset=>describe(folder.home,asset)))
  const previous=store.get('beforeApi')
  if (previous && entry.role!=='image' && assigned(store,entry,folder,previous).length) store.set('beforeApi',null)
  for(const parts of all){
    for(const file of parts.files) {
      allowed()
      await unlink(file)
      removed++
    }
  }
  return {removed}
}

export async function relocateLocal(store,{id,folderId,destination},progress,signal) {
  const entry=select(id)
  check(id!=='starter','Сначала подключите модель из актуального каталога')
  const from=await modelFolder(store,folderId)
  const to=await modelFolder(store,destination)
  const info=await inspect(store,entry,from)
  check(info.ready,missing)
  const files=info.visionReady?filesOf(entry):entry.weights
  const original=store.config()
  const saved=store.get('components')?.image
  const previous=store.get('beforeApi')
  await copyAssets(from.home,to.home,files,progress,signal)
  const changes=files.map(f=>({from:pathFor(from.home,f),to:pathFor(to.home,f)}))
  const rebase=await rebaseRegistered(store,changes,to.id,signal,{
    fromRef:'catalog:'+from.id+':'+entry.id,toRef:'catalog:'+to.id+':'+entry.id})
  await modelFolder(store,to.id)
  await modelFolder(store,from.id)
  const remap=profile=>{
    if (!profile) return profile
    if (entry.standalone && profile.provider==='directml' && (profile.folderId||'profile')===from.id) {
      // configure merges a patch into the current profile. Keep the explicit
      // profile sentinel here so a trip back clears the prior folder ID.
      return {...profile,folderId:to.id}
    }
    if (profile.provider!=='llama') return profile
    const result={...profile}
    for (const key of ['gguf','mmproj']) {
      const file=files.find(asset=>sameFile(profile[key],pathFor(from.home,asset)))
      if (file) result[key]=pathFor(to.home,file)
    }
    return result
  }
  const patch=({model,routing})=>({model:remap(model),routing:{...routing,
    ...Object.fromEntries(roles.slice(1).map(role=>[role,remap(routing[role])]))}})
  await stopModels()
  signal.throwIfAborted()
  check(isDeepStrictEqual(original,store.config()) && isDeepStrictEqual(previous,store.get('beforeApi')) &&
    isDeepStrictEqual(saved,store.get('components')?.image),changed)
  store.transaction(()=>{
    rebase()
    if (entry.role==='image' && info.roles.length) store.saveComponent('image',{...saved,folderId:to.id})
    if (entry.role!=='image') {
      if (info.roles.length) store.configure(patch(original))
      if (previous && assigned(store,entry,from,previous).length) store.set('beforeApi',patch(previous))
      updateProjectPins(store,pin=>entry.standalone && pin.provider==='directml'?modelSettings(remap(pin)):remap(pin))
    }
    store.set('modelLocations',{...store.get('modelLocations'),[id]:to.id})
  })
  return {id,folderId:to.id,original:from.id}
}
