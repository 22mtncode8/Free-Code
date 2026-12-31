import path from 'node:path'
import { lstat } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { estimateModels, GiB } from '../../public/model-sizes.mjs'
import { models, modelAssets, obtainWeights } from '../models/catalog.mjs'
import { capability } from '../../public/capabilities.mjs'
import { listModels, withLocalRuntime } from '../models/index.mjs'
import { directMLModel, setupDirectML } from '../models/directml.mjs'
import { directMLDownloads } from '../models/directml-runtime.mjs'
import { modelSettings, settings } from '../settings.mjs'
import { check, choice, object } from '../validate.mjs'
import { packageTools } from './download.mjs'
import { isManagedServerPath, remainingRuntime, setupLlamaRuntime } from './llama-runtime.mjs'
import { remainingDiffusion } from './diffusion.mjs'
import { inspectHardware } from './hardware.mjs'
import { setupLanguage, setupPlugin } from './index.mjs'

const phi={...directMLModel,role:'analysis',standalone:true,projector:0,visionDownload:0,download:directMLModel.bytes}
const byId=id=>id===phi.id?phi:models.find(entry=>entry.id===id)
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
  const gpu=/^1\.[01](?:\.|$)/.test(h.vulkan)?0:vram
  const fastCpu=h.avx2===true && h.threads>=12
  const profile=(analysis,code='',image='none',vision=true)=>({analysis,code,image,vision,device:'auto'})
  const fits=p=>{
    const cost=estimateModels(data,p)
    return cost.space && cost.memory
  }
  const quickOptions=[profile('q35-08','coder-05'),profile('q35-08'),profile('q35-08','','none',false)]
  const mediumOptions=[
    ...(gpu>=16 || (fastCpu && h.ramBytes>=48*GiB)?[profile('q38-27','coder-14','photo'),profile('q38-27','','photo')]:[]),
    ...(gpu>=10 || fastCpu?[profile('m3-14','coder-14','photo')]:[]),
    ...['photo','fast'].map(image=>profile('q35-9','coder-7',image)),
    profile('q35-9','','photo'),profile('q35-9','','fast'),profile('q35-9','coder-7'),
    profile('q35-9'),profile('m3-8','','none',false)
  ]
  const topOptions=[
    ...(h.ramBytes>=768*GiB && data.models.some(entry=>entry.id==='ds41-flash')?
      [profile('ds41-flash','coder-next','photo'),profile('ds41-flash','','photo'),profile('ds41-flash')]:[]),
    ...(h.ramBytes>=96*GiB?[profile('q4-35','coder-next','photo')]:[]),
    profile('q4-35','','photo'),profile('q4-35')
  ]
  const pick=list=>list.find(fits)||list[0]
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
    const cost=estimateModels(data,presets[key])
    return cost.space && cost.memory
  }) || null
}

export async function modelOptions(home,{refresh=false}={}) {
  const hardware=await inspectHardware(home,{refresh})
  const entries=await Promise.all(models.map(async entry=>{
    const {id,name,role,bytes}=entry
    const {weights,projector}=modelAssets(entry,true)
    const costs=await Promise.all(weights.map(item=>remaining(home,item)))
    return {id,name,role,bytes,projector:projector?.bytes||0,capability:capability(entry),parts:weights.length,
      download:costs.reduce((sum,n)=>sum+n,0),visionDownload:await remaining(home,projector)}
  }))
  if (hardware.platform==='win32' && hardware.arch==='x64') {
    const left=await Promise.all(directMLDownloads.map(item=>remaining(home,item)))
    entries.push({...phi,download:left.reduce((sum,size)=>sum+size,0)})
  }
  const pending=item=>remaining(home,item)
  const [runtimeSizes,diffusionSizes]=await Promise.all([remainingRuntime(pending),remainingDiffusion(pending)])
  const data={hardware,models:entries,runtimeSizes,diffusionSizes}
  const presets=recommend(data)
  return {...data,presets,recommended:recommendedTier(data,presets)}
}

export function catalogProfile(entry,engine,gguf,mmproj) {
  return modelSettings({...engine,provider:'llama',model:entry.name,gguf,mmproj,vision:!!mmproj,
    context:entry.context,temperature:entry.role==='code'?0.2:0.35})
}

// An indication of the saved settings, never a substitute for checking files,
// checksums and device startup when the user requests repair.
export function configuredModels(store) {
  const {model,routing,paths}=store.config()
  if (!routing.enabled || routing.analysis || routing.vision) return null
  const {home}=store
  const device=routing.code?.device || model.device
  function match(profile,role) {
    if (profile.provider==='directml' && role==='analysis') return phi.id
    const {llamaPath,vision}=profile
    if (!isManagedServerPath(home,llamaPath)) return
    const entry=models.find(item=>item.role===role && item.name===profile.model)
    if (!entry) return
    const {weights,projector}=modelAssets(entry,vision)
    const gguf=path.join(home,'runtime','packages',weights[0].file)
    const mmproj=projector?path.join(home,'runtime','packages',projector.file):''
    if (isDeepStrictEqual(profile,catalogProfile(entry,{llamaPath,device},gguf,mmproj))) return entry.id
  }
  const analysis=match(model,'analysis')
  const code=routing.code?match(routing.code,'code'):''
  if (!analysis || code===undefined) return null
  const saved=store.get('components')?.image
  const image=paths.sdEngine==='native' && paths.imageDevice===device && saved?.backend==='native' &&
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
  const data=await options(home)
  const cost=estimateModels(data,selection)
  check(cost.space,noSpace)
  check(cost.memory,'Для этой модели может не хватить памяти')
  const env={home,device,progress,signal,hardware:data.hardware}
  const engine=analysis===phi.id && !code ? null : await runtime(env)
  const {obtain}=packages(env)
  const statuses={}
  async function prepare(id,visual,role) {
    const entry=byId(id)
    if (entry.standalone) {
      const connected=await directml({...env,withDevice:work=>withLocalRuntime(signal,work,true)})
      statuses[role]={model:entry.name,device:'gpu'}
      return modelSettings(connected)
    }
    const {gguf,mmproj}=await obtainWeights(entry,visual,obtain)
    const profile=catalogProfile(entry,engine,gguf,mmproj)
    signal.throwIfAborted()
    progress({phase:'test',component:entry.name})
    const [info]=await test(profile,signal)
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
    component=metadata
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
