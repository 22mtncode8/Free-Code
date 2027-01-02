import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir } from 'node:fs/promises'
import { openStore } from '../src/store.mjs'
import { modelSettings } from '../src/settings.mjs'
import { registerLocal, languageEntry, inspectLocalFile, assignRegistered, registeredModels,
  verifyRegistered, restoreRegistered } from '../src/models/local-registry.mjs'
import { relocateRegistered } from '../src/models/library.mjs'
import { addFolder, modelFolder } from '../src/models/storage.mjs'

const noop=()=>{}
const signal=new AbortController().signal
async function fixture(t) {
  const temp=await mkdtemp(path.join(tmpdir(),'fc-смена папки-'))
  const home=path.join(temp,'Профиль')
  const store=await openStore(home)
  t.after(async()=>{store.close();await rm(temp,{recursive:true,force:true,maxRetries:3})})
  const root=path.join(temp,'Источник')
  const target=path.join(temp,'Дополнительная библиотека')
  await mkdir(root)
  await mkdir(target)
  const destination=await addFolder(store,target)
  const gguf=path.join(root,'часть 1.gguf')
  const mmproj=path.join(root,'зрение.gguf')
  await writeFile(gguf,'0123456789')
  await writeFile(mmproj,'projector')
  const files=await Promise.all([gguf,mmproj].map(file=>inspectLocalFile(root,path.basename(file),signal)))
  const profile=modelSettings({provider:'llama',model:'fixture',gguf,mmproj,vision:true,parameterCount:7e9})
  const item=registerLocal(store,languageEntry({name:'fixture',profile,root,files,external:true}))
  return {store,temp,root,gguf,mmproj,item,files,id:item.id,destination}
}

test('copy and switch an imported GGUF with its projector, current roles and saved API fallback',async t=>{
  const {store,gguf,mmproj,id,destination}=await fixture(t)
  await assignRegistered(store,{id},signal)
  await assignRegistered(store,{id,role:'vision'},signal)
  store.set('beforeApi',store.config())
  await relocateRegistered(store,{id,destination},noop,signal)
  const [moved]=registeredModels(store)
  assert.equal(moved.id,id)
  assert.equal(moved.external,false)
  assert.equal(moved.folderId,destination)
  await verifyRegistered(store,moved,signal,{full:true})
  const config=store.config()
  assert.equal(moved.profile.gguf,config.model.gguf)
  assert.equal(moved.profile.mmproj,config.routing.vision.mmproj)
  assert.equal(store.get('beforeApi').model.gguf,config.model.gguf)
  assert.notEqual(config.model.gguf,gguf)
  assert.equal(await readFile(gguf,'utf8'),'0123456789')
  assert.equal(await readFile(mmproj,'utf8'),'projector')
  assert.equal(await readFile(config.routing.vision.mmproj,'utf8'),'projector')
  await assert.rejects(relocateRegistered(store,{id,destination},noop,signal),/другую/)
})

test('interruption or a changed source leaves the live assignment and the original intact',async t=>{
  const {store,item,id,destination,gguf}=await fixture(t)
  await assignRegistered(store,{id},signal)
  const controller=new AbortController()
  await assert.rejects(relocateRegistered(store,{id,destination},e=>{
    if(e.phase==='copy')controller.abort()
  },controller.signal),{name:'AbortError'})
  assert.equal(store.config().model.gguf,gguf)
  assert.equal(registeredModels(store)[0].root,item.root)
  const files=await readdir((await modelFolder(store,destination)).home,{recursive:true})
  assert.ok(!files.some(f=>f.endsWith('.tmp')))
  await writeFile(gguf,'012345678X')
  await assert.rejects(relocateRegistered(store,{id,destination},noop,signal),/изменены|контрольная сумма/)
  assert.equal(store.config().model.gguf,gguf)
})

test('moving an original preserves rollback from a derived model',async t=>{
  const {store,id,destination,gguf,item,temp}=await fixture(t)
  await assignRegistered(store,{id},signal)
  const dir=path.join(temp,'Готовая копия')
  await mkdir(dir)
  await writeFile(path.join(dir,'config.json'),'{}')
  const source=registerLocal(store,languageEntry({name:'raw',provider:'transformers',root:dir,
    files:[await inspectLocalFile(dir,'config.json',signal)],context:2048,parameters:7e9}))
  await writeFile(path.join(dir,'copy.bin'),'data')
  const copy=registerLocal(store,languageEntry({name:'copy',provider:'transformers',root:dir,
    files:[await inspectLocalFile(dir,'copy.bin',signal),source.files[0]],context:2048,parameters:7e9,
    original:source.id,originalGGUF:gguf,originalSHA:item.files[0].sha}))
  await assignRegistered(store,{id:copy.id},signal)
  await relocateRegistered(store,{id,destination},noop,signal)
  const moved=registeredModels(store).find(e=>e.id===id)
  assert.notEqual(moved.profile.gguf,gguf)
  assert.equal(store.config().model.engineId,copy.id)
  await restoreRegistered(store,{id:copy.id},signal)
  assert.equal(store.config().model.gguf,moved.profile.gguf)
  assert.equal(store.config().model.mmproj,moved.profile.mmproj)
})
