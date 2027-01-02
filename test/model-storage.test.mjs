import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, writeFile, readFile, rm, rename, readdir } from 'node:fs/promises'
import { openStore } from '../src/store.mjs'
import { addFolder, copyAssets, defaultFolder, folderList, modelFolder, modelPath, setDefaultFolder } from '../src/models/storage.mjs'
import { downloadLocal, library, removeLocal } from '../src/models/library.mjs'
import { models, modelFiles } from '../src/models/catalog.mjs'

const signal=new AbortController().signal
const digest=data=>createHash('sha256').update(data).digest('hex')
const asset={name:'тест',file:'tiny.gguf',bytes:3,sha:digest('abc')}
async function fixture(t) {
  const dir=await mkdtemp(path.join(tmpdir(),'fc-место для моделей-'))
  const store=await openStore(path.join(dir,'профиль'))
  const selected=path.join(dir,'другой диск')
  await mkdir(selected)
  const id=await addFolder(store,selected)
  const folder=await modelFolder(store,id)
  await mkdir(path.join(store.home,'runtime','packages'),{recursive:true})
  t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true,maxRetries:3})})
  return {store,selected,id,folder}
}

test('storage registers a native folder only once and keeps profile and per-download folders separate',async t=>{
  const {store,selected,id,folder}=await fixture(t)
  assert.equal(await addFolder(store,selected),id)
  assert.equal((await folderList(store)).length,2)
  assert.equal(defaultFolder(store),'profile')
  await setDefaultFolder(store,id)
  const obtained=[]
  const packages=({home})=>({obtain:async spec=>{obtained.push([home,spec.file])}})
  await downloadLocal(store,{id:'coder-05'},()=>{},signal,packages)
  await downloadLocal(store,{id:'coder-05',folderId:'profile'},()=>{},signal,packages)
  assert.deepEqual(obtained.map(([home])=>home),[folder.home,store.home])
  assert.equal(defaultFolder(store),id)
  await assert.rejects(downloadLocal(store,{id:'coder-05',folderId:selected},()=>{},signal,packages),/зарегистрированную/)
  await assert.rejects(addFolder(store,store.projects()[0].root),/вне рабочих/)
})

test('inventory finds partial files across drives, never deletes another copy, and rejects swapped drives',async t=>{
  const {store,id,folder}=await fixture(t)
  const file=modelFiles(models.find(m=>m.id==='coder-05'))[0]
  await mkdir(path.join(folder.home,'runtime','packages'),{recursive:true})
  const partial=modelPath(folder.home,file)+'.part'
  await writeFile(partial,'draft')
  const row=async()=>(await library(store)).models.find(m=>m.id==='coder-05')
  assert.equal((await row()).remaining,file.bytes-5)
  await writeFile(modelPath(store.home,file)+'.part','second')
  assert.equal((await row()).copies.length,2)
  await removeLocal(store,{id:'coder-05',folderId:'profile',confirm:true})
  assert.equal(await readFile(partial,'utf8'),'draft')
  await setDefaultFolder(store,id)
  await rename(folder.home,folder.home+'-detached')
  await mkdir(folder.home)
  await assert.rejects(modelFolder(store,id),/недоступна/)
  assert.equal((await library(store)).folders.find(f=>f.id===id).online,false)
  await assert.rejects(downloadLocal(store,{id:'coder-05'},()=>{},signal),/недоступна/)
  assert.deepEqual(await readdir(folder.home),[])
})

test('copy is verified before switch and cancellation or bad files preserve the original',async t=>{
  const {store,folder}=await fixture(t)
  const source=modelPath(store.home,asset),destination=modelPath(folder.home,asset)
  await writeFile(source,'bad')
  const copy=(s=signal,progress=()=>{})=>copyAssets(store.home,folder.home,[asset],progress,s)
  await assert.rejects(copy(),/контрольная сумма/)
  await writeFile(source,'abc')
  const controller=new AbortController()
  await assert.rejects(copy(controller.signal,e=>{if(e.phase==='copy')controller.abort()}),{name:'AbortError'})
  await assert.rejects(readFile(destination),{code:'ENOENT'})
  await copy()
  assert.equal(await readFile(destination,'utf8'),'abc')
  await writeFile(destination,'xyz')
  await assert.rejects(copy(),/контрольная сумма/)
  assert.equal(await readFile(source,'utf8'),'abc')
  assert.equal(await readFile(destination,'utf8'),'xyz')
})
