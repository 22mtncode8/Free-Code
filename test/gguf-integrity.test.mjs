import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, writeFile, rm, utimes, rename } from 'node:fs/promises'
import { openStore } from '../src/store.mjs'
import { modelSettings } from '../src/settings.mjs'
import { modelFiles, models } from '../src/models/catalog.mjs'
import { addFolder, modelFolder, modelPath } from '../src/models/storage.mjs'
import { languageEntry, inspectLocalFile, registerLocal } from '../src/models/local-registry.mjs'
import { verifyGGUFProfile, verifyChangedProfiles } from '../src/models/gguf-integrity.mjs'
import { checkedSettings } from '../src/model-access.mjs'
import { listModels, chat } from '../src/models/index.mjs'

const signal=new AbortController().signal
async function fixture(t) {
  const temp=await mkdtemp(path.join(tmpdir(),'fc-weight-check-'))
  const store=await openStore(path.join(temp,'profile'))
  t.after(async()=>{store.close();await rm(temp,{recursive:true,force:true,maxRetries:3})})
  const drive=path.join(temp,'модели')
  await mkdir(drive)
  const folderId=await addFolder(store,drive)
  const folder=await modelFolder(store,folderId)
  const root=path.join(folder.home,'example')
  await mkdir(root)
  const names=['model-00001-of-00002.gguf','model-00002-of-00002.gguf','mmproj.gguf']
  const files=[]
  for(const name of names) {
    await writeFile(path.join(root,name),'GGUF sample data')
    files.push(await inspectLocalFile(root,name,signal))
  }
  const [gguf,part,mmproj]=names.map(n=>path.join(root,n))
  const profile=modelSettings({provider:'llama',model:'fixture',gguf,mmproj,vision:true,accessSource:'registry',parameterCount:7e9})
  const entry=registerLocal(store,languageEntry({name:'fixture',profile,root,folderId,files}))
  return {store,temp,folder,entry,profile,root,part,gguf,mmproj}
}
test('checks every registered shard and the exact projector, rehashing only changed files',async t=>{
  const {store,profile,part,mmproj}=await fixture(t)
  assert.equal(await verifyGGUFProfile(store,profile,signal),0)
  assert.equal(await verifyGGUFProfile(store,profile,signal),0)
  await utimes(part,new Date(11000),new Date(11000))
  assert.equal(await verifyGGUFProfile(store,profile,signal),1)
  assert.equal(await verifyGGUFProfile(store,profile,signal),0)
  await writeFile(mmproj,'GGUF Sample data')
  await assert.rejects(verifyGGUFProfile(store,profile,signal),/изменились/)
  const text={...profile,vision:false,mmproj:''}
  assert.equal(await verifyGGUFProfile(store,text,signal),0)
  await writeFile(part,'GGUF Sample data')
  await assert.rejects(verifyGGUFProfile(store,text,signal),/изменились/)
  await assert.rejects(listModels({...text,remoteStore:store},signal),/изменились/)
  await assert.rejects(chat({...text,remoteStore:store},[],()=>{},signal),/изменились/)
})
test('binds persisted registry permissions to an exact local input and folder identity',async t=>{
  const {store,profile,folder,part}=await fixture(t)
  const proposed={...profile,parameterCount:70e9,accessSource:'catalog'}
  const before=store.config()
  assert.throws(()=>checkedSettings(store,{model:{...proposed,mmproj:part}},before),/проектор/)
  const next=checkedSettings(store,{model:proposed},before)
  assert.equal(next.model.parameterCount,7e9)
  assert.equal(next.model.accessSource,'registry')
  await verifyChangedProfiles(store,before,next,signal)
  await rename(path.join(folder.home,'.free-code-library'),path.join(folder.home,'disconnected'))
  await assert.rejects(verifyChangedProfiles(store,before,next,signal),/недоступна/)
  await assert.rejects(verifyGGUFProfile(store,profile,signal),/недоступна/)
})
test('older unregistered profiles can establish a stable fingerprint, changed files fail closed after restart',async t=>{
  const {store,temp}=await fixture(t)
  const gguf=path.join(temp,'old.gguf')
  await writeFile(gguf,'GGUF local data')
  const profile=modelSettings({provider:'llama',gguf,model:'old'})
  assert.equal(await verifyGGUFProfile(store,profile,signal),1)
  assert.equal(await verifyGGUFProfile(store,profile,signal),0)
  await writeFile(gguf,'GGUF Xocal data')
  const second=await openStore(store.home)
  try {
    await assert.rejects(verifyGGUFProfile(second,profile,signal),/изменились/)
  } finally { second.close() }
})
test('an older catalog profile cannot silently load a different model with the same catalog filename',async t=>{
  const {store}=await fixture(t)
  const model=models.find(m=>m.id==='q35-9')
  const [asset]=modelFiles(model)
  const gguf=modelPath(store.home,asset)
  await mkdir(path.dirname(gguf),{recursive:true})
  await writeFile(gguf,'GGUF wrong payload')
  await assert.rejects(verifyGGUFProfile(store,{provider:'llama',model:model.name,gguf},signal),/изменились/)
})
