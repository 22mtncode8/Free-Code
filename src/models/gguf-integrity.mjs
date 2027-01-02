// Guard the weights at the runtime boundary, independent of the selected
// chat route. Never accept a digest, a path binding or a stamp from the UI.
import path from 'node:path'
import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { check } from '../validate.mjs'
import { checksum } from '../setup/download.mjs'
import { registered, modelFolder, modelPath, safeDirectory, sameFile } from './storage.mjs'
import { registeredModels, modelIdentity } from './local-registry.mjs'
import { modelAssets } from './catalog.mjs'
import { downloadable } from './origins.mjs'
import { orderedGGUF } from './gguf-import.mjs'

const changed='Файлы GGUF изменились. Проверьте комплект и подключите модель заново.'
const mismatch='Модуль зрения не соответствует подключённой модели. Выберите совместимый проектор или отключите зрение.'
const metadata=file=>'gguf-check.v1:'+createHash('sha256').update(process.platform==='win32'?file.toLowerCase():file).digest('hex')
const catalog=downloadable.map(entry=>({entry,...modelAssets(entry,true)}))
const absolute=file=>typeof file==='string' && path.isAbsolute(file) && !/^[\\/]{2}/.test(file) && /\.gguf$/i.test(file)

export async function folderForPath(store,root) {
  const match=registered(store).filter(f=>f.id!=='profile').find(f=>{
    const rel=path.relative(f.home,root)
    return !rel || rel!=='..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel)
  })
  if (match) return modelFolder(store,match.id)
}

async function stamp(file,expected) {
  const stat=await lstat(file,{bigint:true}).catch(()=>null)
  check(stat?.isFile() && !stat.isSymbolicLink() && stat.nlink===1n && stat.size>0n &&
    (!expected || stat.size===BigInt(expected.bytes)),changed)
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/')
}

async function verifyFile(store,file,spec,signal,receipt=false) {
  signal?.throwIfAborted()
  const key=metadata(file)
  const prior=store.get(key)
  const before=await stamp(file,spec)
  const expected=spec?.sha||prior?.sha
  if (prior?.stamp===before && prior.sha===expected) return 0
  let trusted=receipt
  if (!prior && spec?.stamp && !trusted) {
    // Imported files already went through an all-byte SHA pass. Reuse its
    // fingerprint until the first change, then require a fresh digest.
    const info=await lstat(file)
    trusted=spec.stamp===[info.size,info.mtimeMs,info.ctimeMs,info.ino].join('/')
  }
  const sha=trusted?spec.sha:await checksum(file,signal)
  signal?.throwIfAborted()
  check((!expected || sha===expected) && before===await stamp(file,spec),changed)
  store.set(key,{stamp:before,sha})
  return trusted?0:1
}

// The catalog installer has just verified each digest. Capture that receipt
// once so the first turn need not scan all model bytes a second time.
export async function rememberVerifiedGGUF(store,folder,file,spec,signal) {
  await modelFolder(store,folder.id)
  check(sameFile(file,modelPath(folder.home,spec)),changed)
  await verifyFile(store,file,spec,signal,true)
}

function boundCatalog(store,gguf) {
  for (const row of catalog) {
    if (path.basename(gguf).toLowerCase()!==row.weights[0].file.toLowerCase()) continue
    for (const folder of registered(store)) {
      if (sameFile(gguf,modelPath(folder.home,row.weights[0]))) return {...row,folder}
      if (folder.id==='profile' && row.entry.id==='coder-05' &&
          sameFile(gguf,modelPath(folder.home,{...row.weights[0],legacy:true}))) return {...row,folder}
    }
  }
}

export function checkProjector(config,entry) {
  if (config.vision) check(entry.profile.vision && sameFile(config.mmproj,entry.profile.mmproj),mismatch)
}

export async function verifyGGUFProfile(store,profile,signal) {
  if (!store || profile?.provider!=='llama' || !profile.gguf) return
  const {gguf,vision,mmproj}=profile
  const item=registeredModels(store).find(e=>modelIdentity(profile,e))
  // Legacy unbound names still go through llama.cpp's absolute path check.
  if (!path.isAbsolute(gguf) && !item && !profile.accessSource) return
  check(absolute(gguf),changed)
  const root=path.dirname(gguf)
  await safeDirectory(root)
  await folderForPath(store,root)
  const files=orderedGGUF([path.basename(gguf)],true)
  check(sameFile(gguf,path.join(root,files[0])),changed)
  const catalogEntry=boundCatalog(store,gguf)
  let specs
  if (profile.accessSource==='catalog' && !catalogEntry) {
    // A confirmed reconnect may have kept a catalog role while moving an
    // identical registered copy to a newly named external directory.
    const original=catalog.find(row=>row.entry.name===profile.model)
    check(original && item && original.weights.length===files.length &&
      original.weights.every((w,i)=>w.sha===item.files[i]?.sha) &&
      (!vision || original.projector?.sha===item.files.at(-1)?.sha),changed)
  }
  if (profile.accessSource==='registry') check(item && profile.parameterCount===item.profile.parameterCount,changed)
  if (item && (!catalogEntry || profile.accessSource==='registry')) {
    check(item.kind==='language' && sameFile(item.root,root),changed)
    if (item.folderId) await modelFolder(store,item.folderId)
    checkProjector(profile,item)
    specs=item.files
    check(specs.length===files.length+(item.profile.mmproj?1:0),changed)
  } else if (catalogEntry) {
    const {folder,weights,projector}=catalogEntry
    await modelFolder(store,folder.id)
    check(weights.length===files.length,changed)
    if (vision) check(projector && sameFile(mmproj,modelPath(folder.home,projector)),mismatch)
    specs=vision?[...weights,projector]:weights
  }
  if (vision && mmproj) {
    check(absolute(mmproj),mismatch)
    if (specs) check(sameFile(root,path.dirname(mmproj)),mismatch)
    else {
      await safeDirectory(path.dirname(mmproj))
      await folderForPath(store,path.dirname(mmproj))
    }
    files.push(path.basename(mmproj))
  }
  let scanned=0
  for (const [i,name] of files.entries()) {
    const file=vision && mmproj && i===files.length-1?mmproj:path.join(root,name)
    const spec=specs?.[i]
    if (specs) check(spec && sameFile(file,path.join(root,spec.file)),changed)
    scanned+=await verifyFile(store,file,spec,signal)
  }
  return scanned
}

export async function verifyChangedProfiles(store,prior,next,signal) {
  const pairs=[[prior.model,next.model],...['analysis','code','vision'].map(k=>[prior.routing[k],next.routing[k]])]
  for(const [a,b] of pairs) {
    if (b?.provider==='llama' && ['provider','gguf','mmproj','vision','accessSource','parameterCount'].some(k=>a?.[k]!==b[k])) {
      await verifyGGUFProfile(store,b,signal)
    }
  }
}
