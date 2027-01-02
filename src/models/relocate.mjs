import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { check } from '../validate.mjs'
import { copyAssets, modelFolder, modelPath, sameFile } from './storage.mjs'
import { lookupLocal, registeredModels, inspectLocalFile, verifyRegistered } from './local-registry.mjs'
import { stopModels } from './index.mjs'
import { languageRoles } from '../../public/model-roles.mjs'

const changed='Во время копирования настройки изменились. Проверьте подключения.'
const moved=(file,changes)=>changes.find(c=>sameFile(c.from,file))?.to||file

function remap(profile,changes) {
  if (profile?.provider!=='llama') return profile
  return {...profile,gguf:moved(profile.gguf,changes),mmproj:moved(profile.mmproj,changes)}
}

function updateConfig(current,changes) {
  if(!current)return current
  const routing={...current.routing}
  for(const key of languageRoles.slice(1)) if(routing[key]) routing[key]=remap(routing[key],changes)
  return {...current,model:remap(current.model,changes),routing}
}

export function updateProjectPins(store,move) {
  for (const project of store.projects()) {
    const key='pin:'+project.id
    const pin=store.get(key)
    if (!pin) continue
    const updated=move(pin)
    if (!isDeepStrictEqual(pin,updated)) store.set(key,updated)
  }
}

// Build a commit only after every destination file has passed SHA verification.
// A saved rollback may reference the moved GGUF even if another model is active.
export async function rebaseRegistered(store,changes,folderId,signal,{onlyId,fromRef,toRef,external=false,verifiedFiles}={}) {
  const prior=registeredModels(store)
  const next=[]
  const restore=[]
  for(const item of prior) {
    let entry=item
    if(!onlyId || item.id===onlyId) {
      const paths=item.files.map(f=>path.join(item.root,f.file))
      const targets=paths.map(p=>moved(p,changes))
      if(targets.some((target,i)=>!sameFile(target,paths[i]))) {
        const root=path.dirname(targets[0])
        check(targets.every(f=>sameFile(path.dirname(f),root)),'Перенесите все части модели из её карточки.')
        const files=[]
        for(const [i,target] of targets.entries()) {
          const spec=verifiedFiles?.find(f=>sameFile(target,path.join(root,f.file))) ||
            await inspectLocalFile(root,path.basename(target),signal)
          check(spec.sha===item.files[i].sha && spec.bytes===item.files[i].bytes,'Изменена копия модели')
          files.push(spec)
        }
        entry={...entry,root,folderId,files,external,
          ...(entry.profile?{profile:remap(entry.profile,changes)}:{})}
        await verifyRegistered(store,entry,signal)
      }
    }
    const gguf=moved(entry.originalGGUF,changes)
    if(gguf!==entry.originalGGUF) {
      entry={...entry,originalGGUF:gguf}
      if(fromRef && entry.originRef===fromRef)entry.originRef=toRef
      for(const role of languageRoles) {
        const key='original:'+entry.id+':'+role
        const saved=store.get(key)
        if(saved)restore.push([key,saved,remap(saved,changes)])
      }
    }
    next.push(entry)
  }
  return ()=>{
    check(isDeepStrictEqual(registeredModels(store),prior),changed)
    for(const [key,before,after] of restore){
      check(isDeepStrictEqual(store.get(key),before),changed)
      store.set(key,after)
    }
    if(!isDeepStrictEqual(prior,next))store.set('registeredModels',next)
  }
}

// A user-selected identical copy can replace a missing drive. Keep IDs, access
// metadata, pinned projects, roles and rollback links. Never rewrite a weight.
export async function reconnectRegistered(store,item,{root,files,folderId},signal) {
  const original=store.config()
  const previous=store.get('beforeApi')
  const remaining=[...files]
  const changes=item.files.map(old=>{
    const position=remaining.findIndex(f=>f.bytes===old.bytes && f.sha===old.sha)
    check(position>=0 && (item.profile?.provider!=='llama' || position===0),changed)
    const [match]=remaining.splice(position,1)
    if (item.profile?.provider==='transformers'||item.profile?.provider==='disk') check(old.file===match.file,changed)
    return {from:path.join(item.root,old.file),to:path.join(root,match.file)}
  })
  check(!remaining.length && changes.some(c=>!sameFile(c.from,c.to)),changed)
  await verifyRegistered(store,{root,files,folderId},signal)
  const apply=await rebaseRegistered(store,changes,folderId,signal,{onlyId:item.id,external:!folderId,verifiedFiles:files})
  const next=updateConfig(original,changes)
  const beforeApi=updateConfig(previous,changes)
  await stopModels()
  signal.throwIfAborted()
  check(isDeepStrictEqual(lookupLocal(store,item.id),item) && isDeepStrictEqual(store.config(),original) &&
    isDeepStrictEqual(store.get('beforeApi'),previous),changed)
  store.transaction(()=>{
    apply()
    if (!isDeepStrictEqual(original,next)) store.configure({model:next.model,routing:next.routing})
    if (!isDeepStrictEqual(previous,beforeApi)) store.set('beforeApi',beforeApi)
    updateProjectPins(store,pin=>remap(pin,changes))
  })
}

export async function relocateRegistered(store,{id,destination},progress,signal) {
  const item=lookupLocal(store,id)
  const to=await modelFolder(store,destination)
  check(to.id!==item.folderId,'Выберите другую папку')
  await verifyRegistered(store,item,signal,{full:true})
  const original=store.config()
  const previous=store.get('beforeApi')
  // An external directory is never used as a destination for other downloads.
  // Keep the original basename so config references and multi-part GGUF still work.
  let folder='registered-'+item.id
  if(item.folderId) {
    const from=await modelFolder(store,item.folderId)
    const base=path.join(from.home,'runtime','packages')
    if(sameFile(base,item.root))folder=''
    else if(sameFile(path.dirname(item.root),base))folder=path.basename(item.root)
  }
  const specs=item.files.map(f=>({...f,folder,name:f.file}))
  const changes=specs.map(f=>({from:path.join(item.root,f.file),to:modelPath(to.home,f)}))
  check(!sameFile(item.root,path.dirname(changes[0].to)),'Выберите другую папку')
  await copyAssets(item.root,to.home,specs,progress,signal,{registeredRoot:true})
  const commit=await rebaseRegistered(store,changes,to.id,signal,{onlyId:id})
  const next=updateConfig(original,changes)
  const beforeApi=updateConfig(previous,changes)
  await stopModels()
  await modelFolder(store,to.id)
  signal.throwIfAborted()
  check(isDeepStrictEqual(store.config(),original) && isDeepStrictEqual(store.get('beforeApi'),previous) &&
    isDeepStrictEqual(lookupLocal(store,id),item),changed)
  store.transaction(()=>{
    commit()
    if (!isDeepStrictEqual(original,next)) store.configure({model:next.model,routing:next.routing})
    if (!isDeepStrictEqual(previous,beforeApi)) store.set('beforeApi',beforeApi)
    updateProjectPins(store,pin=>remap(pin,changes))
  })
  return {id,folderId:to.id,original:item.folderId}
}
