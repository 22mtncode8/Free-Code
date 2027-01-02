import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { models, modelFiles } from '../src/models/catalog.mjs'
import { directMLDownloads, directMLModel } from '../src/models/directml-runtime.mjs'

// The test runner isolates this file. Bind small fixtures before the catalog
// is indexed so the real copy, SHA and runtime verification code runs.
const spec=text=>({bytes:Buffer.byteLength(text),sha:createHash('sha256').update(text).digest('hex')})
const model=models.find(m=>m.id==='q35-9')
Object.assign(model,spec('weights'))
Object.assign(model.projector,spec('projector'))
const parts=directMLDownloads.filter(f=>f.folder).map(f=>({...f,...spec(f.file)}))
const hook=registerHooks({resolve(name,context,next) {
  if(name==='./directml-runtime.mjs' && context.parentURL.endsWith('/models/library.mjs')) {
    const source='export const directMLModel='+JSON.stringify(directMLModel)+',directMLDownloads='+JSON.stringify(parts)
    return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(source)}
  }
  return next(name,context)
}})
const { openStore }=await import('../src/store.mjs')
const { modelSettings }=await import('../src/settings.mjs')
const { relocateLocal,removeLocal,relocateRegistered }=await import('../src/models/library.mjs')
hook.deregister()
const { addFolder,modelPath }=await import('../src/models/storage.mjs')
const { verifyGGUFProfile }=await import('../src/models/gguf-integrity.mjs')
const { inspectLocalFile,registerLocal,languageEntry,lookupLocal,assignRegistered,restoreRegistered,forgetRegistered }=
  await import('../src/models/local-registry.mjs')
const signal=new AbortController().signal
const noop=()=>{}

async function fixture(t,catalog=false) {
  const temp=await mkdtemp(path.join(tmpdir(),'fc-rollback-'))
  const store=await openStore(path.join(temp,'profile'))
  t.after(async()=>{store.close();await rm(temp,{recursive:true,force:true,maxRetries:3})})
  const destination=await addFolder(store,temp)
  const [gguf,mmproj]=modelFiles(model,true).map(f=>catalog?modelPath(store.home,f):path.join(temp,f.file))
  const root=path.dirname(gguf)
  await mkdir(root,{recursive:true})
  await writeFile(gguf,'weights')
  await writeFile(mmproj,'projector')
  const files=await Promise.all([gguf,mmproj].map(f=>inspectLocalFile(root,path.basename(f),signal)))
  const profile=modelSettings({provider:'llama',model:model.name,gguf,mmproj,vision:true,parameterCount:9e9,
    accessSource:catalog?'catalog':'registry'})
  const input=languageEntry({name:model.name,profile,root,files,external:true})
  const makeCopy=async()=>{
    if(catalog)store.configure({model:profile})
    else await assignRegistered(store,{id:registerLocal(store,input).id},signal)
    await verifyGGUFProfile(store,store.config().model,signal)
    const add=async(name,extra={})=>{
      const dir=path.join(temp,name)
      await mkdir(dir)
      await writeFile(path.join(dir,'weights.safetensors'),name)
      return registerLocal(store,languageEntry({name,provider:'transformers',root:dir,
        files:[await inspectLocalFile(dir,'weights.safetensors',signal)],context:2048,parameters:9e9,...extra}))
    }
    const original=await add('original')
    const copy=await add('copy',{original:original.id,originRef:catalog?'catalog:profile:'+model.id:input.id,
      originalGGUF:gguf,originalSHA:files[0].sha})
    await assignRegistered(store,{id:copy.id},signal)
    return copy
  }
  return {store,destination,gguf,mmproj,input,makeCopy}
}

for(const catalog of [false,true]) {
  const kind=catalog?'catalog':'registered'
  test(kind+' GGUF rollback protects the original and survives relocation',async t=>{
    const {store,destination,gguf,makeCopy,input}=await fixture(t,catalog)
    const copy=await makeCopy()
    if (catalog) await assert.rejects(removeLocal(store,{id:model.id,confirm:true}),/восстанов|копи/)
    else assert.throws(()=>forgetRegistered(store,{id:input.id,confirm:true}),/восстанов|копи/)
    if(catalog)await relocateLocal(store,{id:model.id,destination},noop,signal)
    else await relocateRegistered(store,{id:input.id,destination},noop,signal)
    const updated=lookupLocal(store,copy.id)
    assert.equal(updated.originRef,catalog?'catalog:'+destination+':'+model.id:input.id)
    assert.notEqual(updated.originalGGUF,gguf)
    await restoreRegistered(store,{id:copy.id},signal)
    assert.equal(store.config().model.gguf,updated.originalGGUF)
    await verifyGGUFProfile(store,store.config().model,signal)
  })
  test(kind+' rollback refuses missing GGUF and damaged projector without switching providers',async t=>{
    const {store,gguf,mmproj,makeCopy}=await fixture(t,catalog)
    const copy=await makeCopy()
    const before=store.config()
    await writeFile(mmproj,'different')
    await assert.rejects(restoreRegistered(store,{id:copy.id},signal),/GGUF|зрения/)
    assert.deepEqual(store.config(),before)
    await writeFile(mmproj,'projector')
    await rm(gguf)
    await assert.rejects(restoreRegistered(store,{id:copy.id},signal),/GGUF/)
    assert.deepEqual(store.config(),before)
  })
  test(kind+' relocation preserves an exact project pin with projector',async t=>{
    const {store,destination,input}=await fixture(t,catalog)
    if(catalog)store.configure({model:input.profile})
    else await assignRegistered(store,{id:registerLocal(store,input).id},signal)
    const project=store.projects()[0].id
    store.set('pin:'+project,store.config().model)
    if(catalog)await relocateLocal(store,{id:model.id,destination},noop,signal)
    else await relocateRegistered(store,{id:input.id,destination},noop,signal)
    const profile=store.projectConfig(project).model
    assert.notEqual(profile.mmproj,input.profile.mmproj)
    await verifyGGUFProfile(store,profile,signal)
  })
}

test('orphaned registry profile cannot be restored even if the file survived',async t=>{
  const {store,input,makeCopy}=await fixture(t)
  const copy=await makeCopy()
  store.set('registeredModels',store.get('registeredModels').filter(e=>e.id!==input.id))
  await assert.rejects(restoreRegistered(store,{id:copy.id},signal),/GGUF/)
  assert.equal(store.config().model.engineId,copy.id)
})

test('verified vision import extends the same text entry and keeps its current assignment',async t=>{
  const {store,input}=await fixture(t)
  const text=registerLocal(store,languageEntry({...input,profile:{...input.profile,vision:false,mmproj:''},files:input.files.slice(0,1)}))
  await assignRegistered(store,{id:text.id},signal)
  const [main,projector]=input.files
  assert.throws(()=>registerLocal(store,{...input,files:[main,{...projector,sha:spec('different').sha}]}),/изменены/)
  assert.equal(lookupLocal(store,text.id).profile.vision,false)
  const vision=registerLocal(store,input)
  assert.equal(vision.id,text.id)
  assert.ok(vision.roles.includes('vision'))
  assert.equal(store.config().model.vision,false)
  await verifyGGUFProfile(store,store.config().model,signal)
  await assignRegistered(store,{id:text.id,role:'vision'},signal)
  await verifyGGUFProfile(store,store.config().routing.vision,signal)
})

test('DirectML pin round trips to the profile without a stale folderId',async t=>{
  const {store,destination}=await fixture(t)
  for(const part of parts) {
    const file=modelPath(store.home,part)
    await mkdir(path.dirname(file),{recursive:true})
    await writeFile(file,part.file)
  }
  store.configure({model:{provider:'directml',model:directMLModel.name}})
  const project=store.projects()[0].id
  store.set('pin:'+project,store.config().model)
  const id=directMLModel.id
  await relocateLocal(store,{id,destination},noop,signal)
  assert.equal(store.projectConfig(project).model.folderId,destination)
  await relocateLocal(store,{id,folderId:destination,destination:'profile'},noop,signal)
  assert.equal(store.projectConfig(project).model.folderId,undefined)
})
