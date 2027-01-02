import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { fileInfo, modelFolder, sameFile, safeDirectory } from './storage.mjs'
import { checksum } from '../setup/download.mjs'
import { modelSettings, defaults } from '../settings.mjs'
import { models, modelAssets } from './catalog.mjs'
import { check } from '../validate.mjs'
import { languageRoles, mediaRoles, requireRole } from '../../public/model-roles.mjs'

const changed='Файлы модели изменены. Проверьте и подключите её заново.'
const managed=new Set(['disk','transformers'])
const roleList=['default','analysis','code']
export const registeredModels=store=>store.get('registeredModels')||[]
export const isPrivateEngine=p=>managed.has(p?.provider)

export function lookupLocal(store,id) {
  const item=registeredModels(store).find(e=>e.id===id)
  check(item,'Модель не зарегистрирована в этом профиле')
  return item
}
export function listLocalProfiles(store) {
  return registeredModels(store).filter(e=>e.kind==='language' && e.profile).map(({id,name,profile})=>({id,name,profile}))
}

export function modelIdentity(config,entry) {
  if (!config || !entry?.profile || config.provider!==entry.profile.provider) return false
  if (config.provider==='llama') return sameFile(config.gguf,entry.profile.gguf)
  return isPrivateEngine(config) && config.engineId===entry.id
}

export function assignedRoles(store,item) {
  const config=store.config()
  if(item.kind==='media') {
    const active=store.get('mediaModels')||{}
    return mediaRoles.filter(k=>active[k]===item.id)
  }
  return languageRoles.filter(k=>modelIdentity(k==='default'?config.model:config.routing[k],item))
}

function fingerprint(info) {
  return [info.size,info.mtimeMs,info.ctimeMs,info.ino].join('/')
}

export async function inspectLocalFile(root,file,signal) {
  check(typeof file==='string' && !/[\\/:]/.test(file) && !['','.','..'].includes(file) && !/[. ]$/.test(file),changed)
  const target=path.join(root,file)
  const info=await fileInfo(target)
  check(info?.isFile() && !info.isSymbolicLink() && info.nlink===1 && info.size>0,changed)
  const sha=await checksum(target,signal)
  check(fingerprint(await fileInfo(target))===fingerprint(info),changed)
  return {file,bytes:info.size,sha,stamp:fingerprint(info)}
}

export async function verifyRegistered(store,item,signal,{full=false}={}) {
  if(item.folderId) await modelFolder(store,item.folderId)
  await safeDirectory(item.root)
  if (isPrivateEngine(item.profile)) {
    const files=await readdir(item.root)
    const allowed=new Set(item.files.map(f=>f.file))
    check(!files.some(n=>!allowed.has(n) && !/^(?:README(?:\.md)?|LICENSE(?:\.txt)?|\.gitattributes)$/i.test(n)),
      'В папке весов есть файлы, не входящие в проверенный набор. Выберите отдельную папку модели.')
  }
  for(const spec of item.files) {
    signal?.throwIfAborted()
    check(typeof spec.file==='string' && !/[\\/:]/.test(spec.file) && !['','.','..'].includes(spec.file) &&
      !/[. ]$/.test(spec.file),changed)
    const file=path.join(item.root,spec.file)
    const info=await fileInfo(file)
    check(info?.isFile() && !info.isSymbolicLink() && info.nlink===1 && info.size===spec.bytes,changed)
    // Keep cold disk inference sparse after the initial full download/import verification.
    if(full || !spec.stamp || fingerprint(info)!==spec.stamp) check(await checksum(file,signal)===spec.sha,changed)
  }
  return item
}

export function validateRegistered(config,store) {
  if(!isPrivateEngine(config)) return
  const item=lookupLocal(store,config.engineId)
  const p=item.profile
  check(p?.provider===config.provider && p.model===config.model && p.parameterCount===config.parameterCount &&
    config.context<=p.context && !config.vision,'Параметры не соответствуют проверенной модели')
  requireRole(item,'default')
  return item
}

export function languageEntry({source,provider,root,folderId,files,profile,name,parameters,context,external=false,...data}) {
  const id=randomUUID()
  const model=profile||modelSettings({provider,model:name,engineId:id,context,parameterCount:parameters,device:'cpu',temperature:0})
  return {...data,id,name,kind:'language',source,root,folderId,files,external,profile:model,
    roles:model.vision?[...roleList,'vision']:roleList}
}

export function registerLocal(store,item) {
  const all=registeredModels(store)
  const existing=all.find(e=>e.kind===item.kind && sameFile(e.root,item.root) && e.files[0]?.file===item.files[0]?.file)
  if(existing) {
    // A verified second import may add the matching projector. Keep the
    // original identity and leave existing text-only assignments untouched.
    if(existing.profile?.provider==='llama' && item.profile?.provider==='llama' &&
      !existing.profile.vision && item.profile.vision && item.files.length===existing.files.length+1) {
      const projector=item.files.at(-1)
      const trusted=models.some(model=>{
        const assets=modelAssets(model,true)
        return assets.projector?.sha===projector.sha && assets.projector.bytes===projector.bytes &&
          assets.weights.length===existing.files.length && assets.weights.every((w,i)=>
            w.sha===existing.files[i].sha && w.sha===item.files[i].sha && w.bytes===item.files[i].bytes &&
            existing.files[i].file===item.files[i].file)
      })
      check(trusted && sameFile(item.profile.gguf,existing.profile.gguf) &&
        sameFile(item.profile.mmproj,path.join(existing.root,projector.file)),changed)
      const updated={...existing,files:item.files,roles:[...roleList,'vision'],
        profile:{...existing.profile,vision:true,mmproj:item.profile.mmproj}}
      store.set('registeredModels',all.map(entry=>entry.id===existing.id?updated:entry))
      return updated
    }
    check(isDeepStrictEqual(existing.files.map(x=>x.sha),item.files.map(x=>x.sha)),changed)
    return existing
  }
  check(all.length<512,'Слишком много подключённых моделей')
  store.set('registeredModels',[...all,item])
  return item
}

export function activeMedia(store,role) {
  check(mediaRoles.includes(role),'Выберите назначение для медиамодели')
  const id=store.get('mediaModels')?.[role]
  if (!id) return
  const item=lookupLocal(store,id)
  requireRole(item,role)
  return item
}

export async function assignRegistered(store,{id,role='default'},signal) {
  if (id==='windows-sapi') check(role==='tts' && process.platform==='win32','Системную речь можно назначить только для озвучки в Windows.')
  if ((!id || id==='windows-sapi') && mediaRoles.includes(role)) {
    const assignments=store.get('mediaModels')||{}
    delete assignments[role]
    if(role==='tts') store.set('speechUseSystem',id==='windows-sapi')
    store.set('mediaModels',assignments)
    return true
  }
  const item=lookupLocal(store,id)
  requireRole(item,role)
  const before=store.config()
  await verifyRegistered(store,item,signal)
  signal?.throwIfAborted()
  check(isDeepStrictEqual(before,store.config()),'Настройки изменились. Повторите выбор.')
  if(item.kind==='media') {
    if(role==='tts') store.set('speechUseSystem',false)
    store.set('mediaModels',{...store.get('mediaModels'),[role]:item.id})
  } else {
    if(role!=='default') {
      check(before.model.provider!=='remote' && (before.model.model || before.model.gguf) &&
        !Object.values(before.routing).some(p=>p?.provider==='remote'),'Сначала подключите основную локальную модель')
    }
    const routing=before.model.provider==='remote'||Object.values(before.routing).some(p=>p?.provider==='remote')
      ?defaults.routing:before.routing
    const patch=role==='default'?{model:item.profile,routing}:{routing:{...routing,enabled:true,[role]:item.profile}}
    if (item.original) {
      const current=role==='default'?before.model:before.routing[role]
      if (current?.provider==='llama' && sameFile(current.gguf,item.originalGGUF)) {
        store.set('original:'+item.id+':'+role,current)
      }
    }
    store.installModels(patch)
  }
  return true
}

export function protectsRollback(store,files) {
  const includes=file=>file && files.some(candidate=>sameFile(candidate,file))
  return registeredModels(store).some(entry=>entry.original && (includes(entry.originalGGUF) ||
    languageRoles.some(role=>{
      const saved=store.get('original:'+entry.id+':'+role)
      return includes(saved?.gguf) || includes(saved?.mmproj)
    })))
}

export function forgetRegistered(store,{id,confirm}) {
  check(confirm===true,'Подтвердите отключение модели')
  const item=lookupLocal(store,id)
  check(!assignedRoles(store,item).length,'Сначала отключите назначение модели')
  const previous=store.get('beforeApi')
  check(!previous || ![previous.model,...Object.values(previous.routing)].some(p=>modelIdentity(p,item)),
    'Эта модель используется в предыдущих локальных настройках')
  check(!registeredModels(store).some(e=>e.original===id || e.original && e.originRef===id) &&
    !protectsRollback(store,item.files.map(f=>path.join(item.root,f.file))),
    'Модель нужна для восстановления. Сначала уберите производную копию из списка.')
  store.set('registeredModels',registeredModels(store).filter(e=>e.id!==id))
  return true
}

export async function restoreRegistered(store,{id,role='default'},signal) {
  const item=lookupLocal(store,id)
  check(item.original && assignedRoles(store,item).includes(role),'Выберите используемую копию модели')
  const original=lookupLocal(store,item.original)
  requireRole(original,role)
  const key='original:'+id+':'+role
  const saved=store.get(key)
  if (!item.originalGGUF && !saved) return assignRegistered(store,{id:original.id,role},signal)
  const unavailable='Не удалось восстановить исходный GGUF. Проверьте диск, все части модели и модуль зрения в библиотеке. Для перехода на Safetensors выберите исходную модель вручную.'
  check(saved?.provider==='llama' && sameFile(saved.gguf,item.originalGGUF),unavailable)
  const config=store.config()
  const prior=registeredModels(store)
  try {
    if(item.originRef && !item.originRef.startsWith('catalog:')) {
      const imported=lookupLocal(store,item.originRef)
      check(modelIdentity(saved,imported) && imported.files[0].sha===item.originalSHA,changed)
    }
    const { verifyGGUFProfile }=await import('./gguf-integrity.mjs')
    await verifyGGUFProfile(store,saved,signal)
    check(await checksum(saved.gguf,signal)===item.originalSHA,changed)
  } catch (cause) {
    signal?.throwIfAborted()
    throw Error(unavailable,{cause})
  }
  signal?.throwIfAborted()
  check(isDeepStrictEqual(store.config(),config) && isDeepStrictEqual(registeredModels(store),prior) &&
    isDeepStrictEqual(store.get(key),saved),'Настройки модели изменились')
  store.installModels(role==='default'?{model:saved}:{routing:{...config.routing,[role]:saved}})
  return true
}

export function registeredView(store) {
  return registeredModels(store).map(item=>({
    id:item.id,name:item.name,kind:item.kind,roles:item.roles,provider:item.profile?.provider||item.provider,
    path:item.root,external:item.external,source:item.source,folderId:item.folderId,
    options:item.options,bytes:item.files.reduce((s,f)=>s+f.bytes,0),active:assignedRoles(store,item),
    measured:store.get('measured:'+item.id),comparison:item.comparison,original:item.original,
    canProcess:item.kind==='language' && !item.original && item.profile.provider!=='disk' && !!(item.source||item.candidates?.length)
  }))
}
