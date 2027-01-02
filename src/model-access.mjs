import path from 'node:path'
import {check,object} from './validate.mjs'
import {settings} from './settings.mjs'
import {modelIdentity,registeredModels,validateRegistered} from './models/local-registry.mjs'
import {mediaRoles,requireRole} from '../public/model-roles.mjs'
import { checkProjector } from './models/gguf-integrity.mjs'

const scans=new WeakMap()
const identity=p=>JSON.stringify([p.provider,p.model,p.url,p.gguf,p.llamaPath,p.provider==='llama' && p.vision?p.mmproj:''])
const local=new Set(['ollama','openai','llama'])
const validCount=count=>Number.isSafeInteger(count) && count>0
const mediaKinds=new Set([...mediaRoles,'media','image','audio','video','embedding','embeddings','rerank','reranker','diffusion'])
const error='Для чата выберите языковую модель. Модели изображений и звука назначаются отдельно.'

export function languageModel(info) {
  if([info?.kind,info?.type,info?.role].some(value=>mediaKinds.has(value))) return false
  if(Array.isArray(info?.roles) && info.roles.length && info.roles.every(role=>mediaKinds.has(role))) return false
  const caps=info?.capabilities
  if(!Array.isArray(caps) || !caps.length) return true
  return caps.some(c=>['completion','chat','text-generation'].includes(c)) || !caps.some(c=>mediaKinds.has(c))
}

// The picker sends names back. Never trust a count, tier, plugin list, or
// assertion of a successful scan in a browser request.
export function rememberModels(store,config,items) {
  if(!local.has(config.provider)) return items
  const records=scans.get(store)||new Map()
  scans.set(store,records)
  const now=Date.now()
  for(const [key,row] of records) if(row.until<=now || row.service===config.provider+' '+config.url &&
    (config.provider!=='llama' || row.gguf===config.gguf)) records.delete(key)
  for(const item of items.slice(0,1000)) {
    const key=identity({...config,model:item.name})
    records.set(key,{service:config.provider+' '+config.url,gguf:config.gguf,until:now+15*60*1000,
      language:languageModel(item),vision:Array.isArray(item.capabilities) && item.capabilities.length>0?item.capabilities.includes('vision'):undefined,
      count:item.parameterCount})
  }
  return items.filter(languageModel).map(item=>({...item,accessSource:validCount(item.parameterCount)?'engine':'unknown'}))
}

function profileFor(store,config,prior,role) {
  if(!config) return config
  const registered=validateRegistered(config,store)
  if(registered) requireRole(registered,role)
  if(!local.has(config.provider)) return config
  const key=identity(config)
  const info=scans.get(store)?.get(key)
  if(config.provider==='llama' && config.gguf) {
    for(const entry of registeredModels(store)) {
      if(entry.kind==='media') {
        check(!entry.files?.some(file=>path.relative(path.join(entry.root,file.file),config.gguf)===''),error)
      } else if(modelIdentity(config,entry)) {
        requireRole(entry,role)
        checkProjector(config,entry)
        const count=entry.profile.parameterCount
        return {...config,parameterCount:count,accessSource:validCount(count)?'registry':'unknown'}
      }
    }
  }
  if(info?.until>Date.now()) {
    check(info.language,error)
    check(!config.vision || info.vision!==false,'Эта модель не принимает изображения')
    return {...config,parameterCount:info.count,accessSource:validCount(info.count)?'engine':'unknown'}
  }
  // Existing local installs retain their server-side profile when the user
  // adjusts temperature, context or a non-model preference.
  if(prior && identity(prior)===key) return {...config,parameterCount:prior.parameterCount,accessSource:prior.accessSource}
  return {...config,parameterCount:undefined,accessSource:'unknown'}
}

export function checkedSettings(store,input,prior) {
  const patch=object(input)
  if(!Object.hasOwn(patch,'model') && !Object.hasOwn(patch,'routing')) return settings(patch,prior)
  for(const item of [patch.model,patch.routing?.code,patch.routing?.analysis,patch.routing?.vision]) {
    if(item) check(languageModel(item),error)
  }
  // Normalize URLs and engine fields before looking up trusted metadata.
  // Validate continuous mode against the final profile, never a proposed tier.
  const next=settings({...patch,taskMode:'normal'},prior)
  const model=profileFor(store,next.model,prior.model,'default')
  const routing={...next.routing}
  for(const role of ['code','analysis','vision']) routing[role]=profileFor(store,routing[role],prior.routing[role],role)
  return settings({...patch,model,routing},prior)
}
