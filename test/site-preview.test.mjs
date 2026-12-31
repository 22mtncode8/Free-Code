import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { API } from '../src/api.mjs'
import { openStore } from '../src/store.mjs'

async function demo(t) {
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-preview-'))
  const store=await openStore(home,{mode:'agent',permissions:{read:'allow',browser:'ask',web:'ask',launch:'ask'}})
  const api=new API(store)
  t.after(async()=>{await api.previews.close();store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  const chat=store.chats()[0].id
  const root=store.projects()[0].root
  await mkdir(path.join(root,'demo'))
  await writeFile(path.join(root,'demo','index.html'),'<html><link rel="stylesheet" href="/theme.css"><h1>Local page</h1></html>')
  await writeFile(path.join(root,'demo','theme.css'),'h1 {color: green}')
  await writeFile(path.join(root,'demo','.env'),'private')
  await writeFile(path.join(root,'demo','credentials.json'),'{}')
  const seq=store.add(chat,'tool','created',{tool:'files.create',path:'demo/index.html'}).seq
  const call=(patch={})=>api.call({op:'sitePreview',chat,seq,...patch},AbortSignal.timeout(60000))
  return {store,call,chat,root}
}

test('local link comes from verified HTML tool metadata, isolates the app and respects live permissions',async t=>{
  const {store,call,chat}=await demo(t)
  const {url,entry}=await call()
  assert.equal(entry,'demo/index.html')
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}\/$/)
  assert.match(await (await fetch(url)).text(),/Local page/)
  assert.equal((await fetch(new URL(url).origin)).status,403)
  assert.equal((await fetch(url+'theme.css')).status,200)
  assert.equal((await fetch(url+'.env')).status,404)
  assert.equal((await fetch(url+'credentials.json')).status,404)
  assert.equal((await fetch(url,{headers:{origin:'https://example.org'}})).status,403)
  assert.equal((await call()).url,url)
  await assert.rejects(call({capture:true}))
  const forged=store.add(chat,'assistant','site',{tool:'files.create',path:entry}).seq
  await assert.rejects(call({seq:forged}))
  store.configure({permissions:{read:'deny'}})
  await assert.rejects(call({confirmed:true}))
  assert.equal((await fetch(url)).status,403)
  assert.equal(JSON.stringify(store.messages(chat)).includes(url),false)
})

test('real screenshot comes from a temporary browser, no clicks on the page', {
  skip:!process.env.FREE_CODE_TEST_NATIVE,timeout:85000
},async t=>{
  const {call,store}=await demo(t)
  const result=await call({capture:true,confirmed:true})
  assert.match(result.screenshot||'',/^data:image\/jpeg;base64,\/9j\//,result.warning)
  store.configure({permissions:{browser:'deny'}})
  await assert.rejects(call({capture:true,confirmed:true}))
})
