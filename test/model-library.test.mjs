import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, link, symlink, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { models, modelFiles } from '../src/models/catalog.mjs'
import { directMLFiles } from '../src/setup/image-directml.mjs'
import { library, downloadLocal, removeLocal } from '../src/models/library.mjs'
import { API } from '../src/api.mjs'
import { openStore } from '../src/store.mjs'
import { GiB, spaceShortfall, tooLargeForRAM } from '../public/model-sizes.mjs'

test('the library and the backend agree on download reserves and memory thresholds',()=>{
  assert.equal(spaceShortfall(0,0),0)
  assert.equal(spaceShortfall(7*GiB,7.25*GiB),0)
  assert.equal(spaceShortfall(7*GiB,7.25*GiB-1),1)
  assert.equal(spaceShortfall(7*GiB,5*GiB),2.25*GiB)
  assert.equal(tooLargeForRAM(7*GiB,16*GiB),false)
  assert.equal(tooLargeForRAM(7*GiB,8*GiB),true)
  assert.equal(tooLargeForRAM(7*GiB,undefined),true)
})

const spec=id=>modelFiles(models.find(m=>m.id===id),true)
async function fixture(t) {
  const home=await mkdtemp(path.join(tmpdir(),'fc-library-'))
  const store=await openStore(home)
  const folder=path.join(store.home,'runtime','packages')
  await mkdir(folder,{recursive:true})
  const api=new API(store)
  const signal=new AbortController().signal
  const get=(op,payload={})=>api.call({op,...payload},signal)
  const run=(op,payload={})=>api.stream({op,...payload},()=>{},signal)
  const row=async id=>(await get('library')).models.find(m=>m.id===id)
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  return {store,folder,api,get,run,signal,row}
}

test('library exposes only managed identifiers, counts partial files and keeps unregistered data',async t=>{
  const {store,folder,row,get,run}=await fixture(t)
  const [main,projector]=spec('q35-9')
  const own=path.join(folder,'private.gguf')
  await writeFile(own,'keep')
  await writeFile(path.join(folder,main.file+'.part'),'partial')
  await writeFile(path.join(folder,projector.file),'invalid')
  const entry=await row('q35-9')
  assert.equal(entry.remaining,main.bytes-7)
  assert.equal(entry.stored,14)
  assert.equal(entry.visionReady,false)
  assert.equal(entry.present,true)
  assert.equal(entry.ready,false)
  assert.equal(JSON.stringify(entry).includes('packages'),false)
  const before=store.config()
  await assert.rejects(run('activateLocal',{id:entry.id}),/Сначала скачайте/)
  await assert.rejects(get('removeLocal',{id:entry.id}),/Подтвердите/)
  await assert.rejects(get('removeLocal',{id:own,confirm:true}),/Выберите модель/)
  await assert.rejects(run('downloadLocal',{id:'../private.gguf'}),/Выберите модель/)
  assert.deepEqual(await get('removeLocal',{id:entry.id,confirm:true,path:own}),{removed:2})
  assert.deepEqual(store.config(),before)
  assert.deepEqual(await readdir(folder),['private.gguf'])
  assert.equal(await readFile(own,'utf8'),'keep')
})

test('all shard paths, inactive assignments, the legacy starter and active chats block deletion',async t=>{
  const {store,api,folder,row,get}=await fixture(t)
  const assets=spec('q4-35')
  for (const asset of assets) await writeFile(path.join(folder,asset.file),'x')
  const gguf=path.join(folder,assets[1].file)
  const profile={provider:'llama',model:'test',gguf}
  store.configure({model:{model:'other'},routing:{enabled:false,analysis:profile,code:profile}})
  assert.deepEqual((await row('q4-35')).roles,['code','analysis'])
  const args={id:'q4-35',confirm:true}
  await assert.rejects(get('removeLocal',args),/отключите/)
  await get('disconnectLocal',args)
  assert.equal(store.config().model.model,'other')
  assert.equal(store.config().routing.analysis,null)
  api.agent.active.set('running',new AbortController())
  await assert.rejects(get('removeLocal',args),/остановите/)
  api.agent.active.clear()
  api.transferring=true
  await assert.rejects(get('removeLocal',args),/загрузки/)
  api.transferring=false
  assert.deepEqual(await get('removeLocal',args),{removed:4})
  const old=path.join(store.home,'runtime',spec('coder-05')[0].file)
  await writeFile(old,'starter')
  store.configure({model:{...profile,gguf:old}})
  assert.deepEqual((await row('starter')).roles,['default'])
  await assert.rejects(get('removeLocal',{id:'starter',confirm:true}),/отключите/)
  await get('disconnectLocal',{id:'starter',confirm:true})
  assert.equal(store.config().model.model,'')
  await get('removeLocal',{id:'starter',confirm:true})
  assert.equal(await row('starter'),undefined)
})

test('active DirectML pictures protect their weights, disabling does not remove shared binaries or other plugins',async t=>{
  const {store,folder,row,get}=await fixture(t)
  const [runtime,...images]=directMLFiles('photo')
  for (const asset of [runtime,...images]) await writeFile(path.join(folder,asset.file),'x')
  store.installPlugin('image',{sdEngine:'native',imageQuality:'photo'},{backend:'native',engine:'directml',quality:'photo'})
  const args={id:'image-photo-dml',confirm:true}
  assert.deepEqual((await row(args.id)).roles,['image'])
  await assert.rejects(get('removeLocal',args),/отключите/)
  await get('disconnectLocal',args)
  assert.deepEqual(store.get('installed'),['files','code'])
  assert.equal((await row(args.id)).stored,images.length)
  assert.deepEqual(await get('removeLocal',args),{removed:images.length})
  assert.deepEqual(await readdir(folder),[runtime.file])
})

test('standalone downloads use pinned specs, optional vision, abort and never change active profiles',async t=>{
  const {store,signal}=await fixture(t)
  const before=store.config()
  const records=[]
  const packages=()=>({obtain:async spec=>records.push(spec)})
  await downloadLocal(store,{id:'q35-08',vision:true},()=>{},signal,packages)
  assert.deepEqual(records,spec('q35-08'))
  await assert.rejects(downloadLocal(store,{id:'coder-7',vision:true},()=>{},signal,packages),/изображения/)
  const ctrl=new AbortController()
  ctrl.abort()
  await assert.rejects(downloadLocal(store,{id:'coder-05'},()=>{},ctrl.signal,packages),{name:'AbortError'})
  assert.equal(records.length,2)
  assert.deepEqual(store.config(),before)
})

test('library does not touch files behind a hardlink or directory junction',async t=>{
  const {store,folder}=await fixture(t)
  const [main,vision]=spec('q35-08')
  const outside=path.join(store.home,'keep.txt')
  await writeFile(outside,'original')
  const regular=path.join(folder,main.file)
  await writeFile(regular,'retained')
  await link(outside,path.join(folder,vision.file))
  await assert.rejects(removeLocal(store,{id:'q35-08',confirm:true}),/Небезопасный/)
  assert.equal(await readFile(outside,'utf8'),'original')
  assert.equal(await readFile(regular,'utf8'),'retained')
  const phi='phi3-dml-5f5f794'
  const privateDir=path.join(store.home,'private')
  await mkdir(privateDir)
  await writeFile(path.join(privateDir,'config.json'),'unchanged')
  await symlink(privateDir,path.join(folder,phi),process.platform==='win32'?'junction':'dir')
  await assert.rejects(removeLocal(store,{id:'phi-dml',confirm:true}),/Небезопасный/)
  assert.equal(await readFile(path.join(privateDir,'config.json'),'utf8'),'unchanged')
  await assert.rejects(library(store),/Небезопасный/)
})
