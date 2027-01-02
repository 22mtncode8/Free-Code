import path from 'node:path'
import { lstat } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { estimateModels, GiB } from '../../public/model-sizes.mjs'
import { models, modelAssets, obtainWeights } from '../models/catalog.mjs'
import { rememberVerifiedGGUF } from '../models/gguf-integrity.mjs'
import { capability, parameterCount } from '../../public/capabilities.mjs'
import { listModels, withLocalRuntime } from '../models/index.mjs'
import { directMLModel, setupDirectML } from '../models/directml.mjs'
import { directMLDownloads } from '../models/directml-runtime.mjs'
import { modelSettings, settings } from '../settings.mjs'
import { check, choice, object } from '../validate.mjs'
import { diskSpace, modelFolder, registered, sameFile, modelPath } from '../models/storage.mjs'
import { packageTools } from './download.mjs'
import { isManagedServerPath, remainingRuntime, setupLlamaRuntime } from './llama-runtime.mjs'
import { remainingDiffusion } from './diffusion.mjs'
import { inspectHardware } from './hardware.mjs'
import { kitKey, trial } from './kit-trial.mjs'
import { setupLanguage, setupPlugin } from './index.mjs'

const phi={...directMLModel,role:'analysis',standalone:true,projector:0,visionDownload:0,download:directMLModel.bytes}
const byId=id=>id===phi.id?phi:models.find(entry=>entry.id===id)
const legacy=new Set(['q35-08','q35-2','q35-4','m3-3','coder-05','coder-15'])
const noSpace='Не хватает места на диске'
const changed='Настройки изменились. Повторите установку.'

// File sizes are only a download estimate. packageTools verifies every digest,
// even for a complete file found in the local cache.
async function remaining(home,item) {
  if (!item) return 0
  const file=path.join(home,'runtime','packages',item.folder||'',item.file)
  const size=async name=>{
    const stat=await lstat(name).catch(()=>null)
    return stat?.isFile() && stat.nlink===1 ? stat.size : 0
  }
  if (await size(file)===item.bytes) return 0
  const part=await size(file+'.part')
  return part<=item.bytes ? item.bytes-part : item.bytes
}

// Each tier stays visible even on an underpowered computer. A disabled
// download explains exactly what is missing. Never relabel a small fallback
// as one of the larger options.
export function recommend(data) {
  const h=data.hardware
  const vram=Math.max(0,...h.gpus.map(card=>card.vramBytes))/GiB
  const profile=(analysis,code='',image='none',vision=true)=>({analysis,code,image,vision,device:'auto'})
  const fits=p=>{
    const cost=estimateModels(data,p)
    return cost.space && cost.memory
  }
  const quickOptions=[profile('q35-9','coder-7'),profile('q35-9'),profile('q35-9','','none',false)]
  const mediumOptions=[
    profile('q38-27','coder-14','photo'),profile('q38-27','coder-14'),profile('q38-27')
  ]
  const topOptions=[
    ...(h.ramBytes>=768*GiB && data.models.some(entry=>entry.id==='ds41-flash')?
      [profile('ds41-flash','coder-next','photo'),profile('ds41-flash','','photo'),profile('ds41-flash')]:[]),
    ...(h.ramBytes>=96*GiB?[profile('q4-35','coder-next','photo')]:[]),
    profile('q4-35','coder-30','photo'),profile('q4-35','coder-30'),
    profile('q4-35','','photo'),profile('q4-35')
  ]
  const pick=list=>list.find(p=>fits(p) && data.tests?.[kitKey(p)]?.passed) || list.find(fits) || list.at(-1)
  const profiles={quick:pick(quickOptions),balanced:pick(mediumOptions),max:pick(topOptions)}
  if (h.d3d12 && vram>=5 && data.models.some(entry=>entry.id===phi.id)) {
    const direct={...profile(phi.id,'','none',false),device:'gpu'}
    if (fits(direct)) profiles.directml=direct
  }
  return profiles
}

export function recommendedTier(data,presets) {
  const h=data.hardware
  const vram=Math.max(0,...h.gpus.map(card=>card.vramBytes))
  const powerful=vram>=40*GiB || h.avx2 && h.threads>=24 && h.ramBytes>=64*GiB
  const priority=powerful?['max','balanced','quick']:vram>=6*GiB || h.threads>=8?
    ['balanced','quick','max']:['quick','balanced','max']
  return priority.find(key=>{
    const p=presets[key]
    const cost=estimateModels(data,p)
    const result=data.tests?.[kitKey(p)]
    return cost.space && cost.memory && (result?result.passed:key==='quick')
  }) || null
}

export async function modelOptions(home,{refresh=false,modelHome=home,tests={}}={}) {
  const hardware={...await inspectHardware(home,{refresh})}
  if (!sameFile(modelHome,home)) {
    hardware.profileFree=hardware.freeDiskBytes
    hardware.freeDiskBytes=await diskSpace(modelHome)
  }
  const entries=await Promise.all(models.map(async entry=>{
    const {id,name,role,bytes}=entry
    const {weights,projector}=modelAssets(entry,true)
    const costs=await Promise.all(weights.map(item=>remaining(modelHome,item)))
    return {id,name,role,bytes,projector:projector?.bytes||0,capability:capability(entry),parts:weights.length,
      manualOnly:legacy.has(entry.id),
      download:costs.reduce((sum,n)=>sum+n,0),visionDownload:await remaining(modelHome,projector)}
  }))
  if (hardware.platform==='win32' && hardware.arch==='x64') {
    const left=await Promise.all(directMLDownloads.map(item=>remaining(item.folder?modelHome:home,item)))
    entries.push({...phi,download:left.reduce((sum,size)=>sum+size,0)})
  }
  const pending=item=>remaining(/\.(zip|nupkg|whl)$/i.test(item.file)?home:modelHome,item)
  const [runtimeSizes,diffusionSizes]=await Promise.all([remainingRuntime(pending),remainingDiffusion(pending)])
  const data={hardware,models:entries,runtimeSizes,diffusionSizes}
  const tested={...data,tests}
  const presets=recommend(tested)
  const trials=Object.fromEntries(['quick','balanced','max'].map(key=>[key,tests[kitKey(presets[key])]||null]))
  return {...data,presets,trials,recommended:recommendedTier(tested,presets)}
}

export async function checkModelKit(store,input,progress,signal) {
  const p=validateSelection(input.selection)
  check(input.confirm===true && p.vision,'Для запуска выберите комплект со зрением и подтвердите проверку.')
  const folder=await modelFolder(store,input.folderId)
  const data=await modelOptions(store.home,{modelHome:folder.home,refresh:true})
  const cost=estimateModels(data,{...p,image:'none'})
  check(cost.memory,'Для этой модели может не хватить памяти')
  const result=await trial(store.home,folder.home,p,progress,signal)
  signal.throwIfAborted()
  const tests=Object.entries(store.get('testedModelKits')||{}).filter(([key])=>key!==result.key).slice(-23)
  store.set('testedModelKits',Object.fromEntries([...tests,[result.key,result]]))
  return result
}

export function catalogProfile(entry,engine,gguf,mmproj) {
  return modelSettings({...engine,provider:'llama',model:entry.name,gguf,mmproj,vision:!!mmproj,
    accessSource:'catalog',parameterCount:entry.parameterCount || parameterCount(entry.name),
    context:entry.context,temperature:entry.role==='code'?0.2:0.35})
}

// An indication of the saved settings, never a substitute for checking files,
// checksums and device startup when the user requests repair.
export function configuredModels(store,folderId) {
  const {model,routing,paths}=store.config()
  if (!routing.enabled || routing.analysis || routing.vision) return null
  const {home}=store
  const device=routing.code?.device || model.device
  function match(profile,role) {
    if (profile.provider==='directml' && role==='analysis') {
      if (!folderId || (profile.folderId||'profile')===folderId) return phi.id
      return
    }
    const {llamaPath,vision}=profile
    if (!isManagedServerPath(home,llamaPath)) return
    const entry=models.find(item=>item.role===role && item.name===profile.model)
    if (!entry) return
    const {weights,projector}=modelAssets(entry,vision)
    const location=registered(store).find(f=>sameFile(profile.gguf,modelPath(f.home,weights[0])))
    if (!location || folderId && location.id!==folderId) return
    const gguf=modelPath(location.home,weights[0])
    const mmproj=projector?modelPath(location.home,projector):''
    const expected=catalogProfile(entry,{llamaPath,device},gguf,mmproj)
    // Older catalog installs predate the optional access metadata.
    if (!profile.accessSource) delete expected.accessSource
    if (!profile.parameterCount) delete expected.parameterCount
    if (isDeepStrictEqual(profile,expected)) return entry.id
  }
  const analysis=match(model,'analysis')
  const code=routing.code?match(routing.code,'code'):''
  if (!analysis || code===undefined) return null
  const saved=store.get('components')?.image
  const image=paths.sdEngine==='native' && paths.imageDevice===device && saved?.backend==='native' &&
    (!folderId || (saved.folderId||'profile')===folderId) && !store.get('mediaModels')?.generateImage &&
    saved.quality===paths.imageQuality && saved.requestedDevice===device && store.get('installed').includes('image')
    ? saved.quality : 'none'
  return {analysis,code,vision:model.vision,image,device}
}

export function validateSelection(input) {
  const {analysis,code,vision,image,device}=object(input)
  check(byId(analysis)?.role==='analysis' && (code==='' || byId(code)?.role==='code'),'Выберите модель из списка')
  check(typeof vision==='boolean' && (!vision || byId(analysis).projector),'Модель не принимает изображения')
  choice(image,['none','fast','photo'],'Stable Diffusion')
  choice(device,['auto','gpu','cpu'],'CPU / GPU')
  check(analysis!==phi.id || device!=='cpu','DirectML · GPU')
  check(image==='none' || analysis!==phi.id && capability(byId(analysis))!=='basic','Для этого плагина выберите среднюю или топовую модель')
  return {analysis,code,vision,image,device}
}

function unchanged(original,latest,images=false) {
  check(isDeepStrictEqual(original.model,latest.model) && isDeepStrictEqual(original.routing,latest.routing)
    && (!images || isDeepStrictEqual(original.paths,latest.paths)),changed)
}

export async function installModels(store,input,progress,signal,{setup=setupPlugin,options=modelOptions,
  runtime=setupLlamaRuntime,packages=packageTools,test=listModels,directml=setupDirectML}={}) {
  const selection=validateSelection(input)
  const {analysis,code,vision,image,device}=selection
  const original=store.config()
  const installed=store.get('installed').includes('image')
  const home=store.home
  const folder=await modelFolder(store,input.folderId)
  const data=await options(home,{modelHome:folder.home})
  const cost=estimateModels(data,selection)
  check(cost.space,noSpace)
  check(cost.memory,'Для этой модели может не хватить памяти')
  const env={home,modelHome:folder.home,folderId:folder.id,device,progress,signal,hardware:data.hardware}
  const engine=analysis===phi.id && !code ? null : await runtime(env)
  const {obtain}=packages({...env,home:folder.home})
  const statuses={}
  async function prepare(id,visual,role) {
    const entry=byId(id)
    if (entry.standalone) {
      const connected=await directml({...env,withDevice:work=>withLocalRuntime(signal,work,true)})
      statuses[role]={model:entry.name,device:'gpu'}
      return modelSettings(connected)
    }
    const {gguf,mmproj}=await obtainWeights(entry,visual,async spec=>{
      const file=await obtain(spec)
      if (packages===packageTools) await rememberVerifiedGGUF(store,folder,file,spec,signal)
      return file
    })
    const profile=catalogProfile(entry,engine,gguf,mmproj)
    signal.throwIfAborted()
    progress({phase:'test',component:entry.name})
    const [info]=await test({...profile,remoteStore:store},signal)
    check(info,'Модель не найдена')
    const {device,gpuName,offloadedLayers,totalLayers,fallback,acceleration,gpuCount,fallbackReason}=info
    statuses[role]={model:entry.name,device,gpuName,offloadedLayers,totalLayers,fallback,acceleration,gpuCount,fallbackReason}
    return profile
  }
  const coding=code?await prepare(code,false,'code'):null
  const main=await prepare(analysis,vision,'analysis')
  const patch={model:main,routing:{enabled:true,code:coding,analysis:null,vision:null}}
  let component
  if (image!=='none') {
    const config=settings({paths:{imageQuality:image,imageDevice:device,sdEngine:'native'}},original)
    const result=await setup('image',{...env,config,language:setupLanguage(config)})
    const {paths,...metadata}=result
    check(metadata.backend==='native','Установка не завершена')
    patch.paths={...paths,imageQuality:image,imageDevice:device,sdEngine:'native'}
    component=folder.id==='profile'?metadata:{...metadata,folderId:folder.id}
  }
  signal.throwIfAborted()
  unchanged(original,store.config(),!!component)
  if (component) check(installed===store.get('installed').includes('image'),changed)
  store.installModels(patch,component)
  return statuses
}

export async function upgradeRuntime(store,device,progress,signal) {
  choice(device,['auto','gpu','cpu'],'CPU / GPU')
  const original=store.config()
  const home=store.home
  const hardware=await inspectHardware(home)
  const engine=await setupLlamaRuntime({home,device,hardware,progress,signal})
  signal.throwIfAborted()
  unchanged(original,store.config())
  return engine
}
