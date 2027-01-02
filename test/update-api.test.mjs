import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { startServer } from '../src/server.mjs'
import { releaseMarkdown } from '../scripts/release-notes.mjs'

const notes=(version,showWhatsNew)=>({version,showWhatsNew,title:'Выпуск '+version,changes:['Изменение '+version]})
const history=[notes('1.0.0',true),notes('1.0.1',false),notes('1.1.0',true),notes('1.1.1',false)]
const repo='https://github.com/22mtncode8/Free-Code'
const payload=Buffer.from('MZ test fixture only')
const hash=createHash('sha256').update(payload).digest('hex')
function response(data,url) {
  const value=new Response(typeof data==='object'&&!Buffer.isBuffer(data)?JSON.stringify(data):data)
  Object.defineProperty(value,'url',{value:url})
  return value
}
async function fixture(t) {
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'fc-update-http-')))
  const install=path.join(root,'Programs','Free Code')
  await mkdir(install,{recursive:true})
  await writeFile(path.join(install,'free-code.install'),'test fixture')
  let app, calls=0, launches=0, closed=0, fail=false
  const options={currentVersion:'1.0.0',releases:history,platform:'win32',arch:'x64',root:install,localAppData:root,
    launch:async()=>{launches++},
    request:async url=>{
      calls++
      if (fail) throw Error('offline fixture')
      if (url.endsWith('/latest')) return response({tag_name:'v1.1.1',draft:false,prerelease:false,
        html_url:repo+'/releases/tag/v1.1.1',body:'Новые возможности',assets:[
          {name:'Free-Code-Setup-x64.exe',size:payload.length},{name:'SHA256SUMS.txt',size:100}
        ].map(asset=>({...asset,state:'uploaded',browser_download_url:repo+'/releases/download/v1.1.1/'+asset.name,
          digest:'sha256:'+(asset.name.endsWith('.exe')?hash:createHash('sha256').update(hash+'  Free-Code-Setup-x64.exe\n').digest('hex'))}))},url)
      return response(url.endsWith('.txt')?hash+'  Free-Code-Setup-x64.exe\n':payload,url)
    }}
  async function restart(version='1.0.0',onUpdate=()=>{closed++}) {
    await app?.close()
    app=await startServer({home:path.join(root,'profile'),updates:{...options,currentVersion:version},onUpdate})
    return app
  }
  await restart()
  t.after(async()=>{await app?.close();await rm(root,{recursive:true,force:true,maxRetries:3})})
  async function post(url,input,authorized=true) {
    return fetch(app.origin+url,{method:'POST',headers:{'Content-Type':'application/json',
      Authorization:authorized?'Bearer '+app.token:'invalid'},body:JSON.stringify(input)})
  }
  async function api(op,params={}) {
    const res=await post('/api',{op,...params})
    const data=await res.json()
    assert.equal(res.status,200,JSON.stringify(data))
    return data
  }
  return {get app(){return app},restart,post,api,stats:()=>({calls,launches,closed}),offline:value=>{fail=value}}
}

test('update HTTP endpoints require the session token and startup does not fetch or download',async t=>{
  const f=await fixture(t)
  assert.equal((await f.api('state')).updates.currentVersion,'1.0.0')
  assert.deepEqual((await f.api('updateState')).whatsNew,[])
  for (const op of ['updateState','checkUpdates','installUpdate','dismissWhatsNew']) {
    assert.equal((await f.post('/api',{op},false)).status,403)
  }
  assert.equal((await f.post('/stream',{op:'installUpdate'},false)).status,403)
  assert.equal(f.stats().calls,0)
  const found=await f.api('checkUpdates')
  assert.equal(found.available.version,'1.1.1')
  assert.equal(found.canInstall,true)
  assert.deepEqual(f.stats(),{calls:1,launches:0,closed:0})
})

test('persisted profile shows skipped feature notes once and patch notes only in history',async t=>{
  const f=await fixture(t)
  await f.restart('1.0.1')
  assert.deepEqual((await f.api('updateState')).whatsNew,[])
  await f.restart('1.1.1')
  const state=await f.api('updateState')
  assert.deepEqual(state.whatsNew.map(entry=>entry.version),['1.1.0'])
  assert.deepEqual(state.history.map(entry=>entry.version),['1.1.1','1.1.0','1.0.1','1.0.0'])
  await f.restart('1.1.1')
  assert.deepEqual((await f.api('updateState')).whatsNew,state.whatsNew)
  assert.deepEqual((await f.api('dismissWhatsNew')).whatsNew,[])
  await f.restart('1.1.1')
  assert.deepEqual((await f.api('updateState')).whatsNew,[])
})

test('failed update check preserves chats and available update, and manual retry recovers',async t=>{
  const f=await fixture(t)
  const before=await f.api('state')
  await f.api('checkUpdates')
  f.offline(true)
  const state=await f.api('checkUpdates',{force:true})
  assert.ok(state.error)
  assert.equal(state.available.version,'1.1.1')
  assert.deepEqual((await f.api('state')).chats,before.chats)
  f.offline(false)
  assert.equal((await f.api('checkUpdates',{force:true})).error,'')
})

test('install refuses active work, streams progress, blocks new tasks, and hands off only once',async t=>{
  const f=await fixture(t)
  await f.api('checkUpdates')
  const {api}=f.app
  api.agent.active.set('fixture',new AbortController())
  const refused=await f.post('/api',{op:'installUpdate'})
  assert.equal(refused.status,400)
  assert.equal(f.stats().launches,0)
  assert.equal(api.maintenance,false)
  api.agent.active.delete('fixture')
  let ready
  const handedOff=new Promise(resolve=>{ready=resolve})
  api.onUpdate=()=>ready()
  const result=await f.post('/stream',{op:'installUpdate'})
  const events=(await result.text()).trim().split('\n').map(line=>JSON.parse(line))
  assert.ok(events.some(event=>event.type==='updateProgress'))
  assert.equal(events.find(event=>event.type==='update').result.launched,true)
  assert.equal(events.at(-1).type,'end')
  assert.equal(api.maintenance,true)
  assert.equal(api.transferring,true)
  await assert.rejects(api.stream({op:'run'},()=>{},new AbortController().signal),/загрузки/)
  assert.equal((await f.post('/api',{op:'installUpdate'})).status,400)
  await handedOff
  assert.equal(f.stats().launches,1)
})

test('installation failure restores task access and never requests shutdown',async t=>{
  const f=await fixture(t)
  await f.api('checkUpdates')
  f.offline(true)
  assert.equal((await f.post('/api',{op:'installUpdate'})).status,400)
  assert.equal(f.app.api.maintenance,false)
  assert.equal(f.app.api.transferring,false)
  assert.equal((await f.api('updateState')).installing,false)
  assert.equal(f.stats().launches,0)
  assert.equal(f.stats().closed,0)
})

test('published release description comes from the same curated notes and requires a version entry',()=>{
  const text=releaseMarkdown('1.0.1',history)
  assert.match(text,/Изменение 1\.0\.1/)
  assert.doesNotMatch(text,/Изменение 1\.1\.0/)
  assert.throws(()=>releaseMarkdown('2.0.0',history),/текущей версии/)
})

test('background work blocks restart after the dialog closes and failures release the guard',async t=>{
  const f=await fixture(t)
  const {api}=f.app
  await f.api('checkUpdates')
  let finish
  const working=api.backgroundAction(()=>new Promise(resolve=>{finish=resolve}))
  await assert.rejects(api.installUpdate(),/остановите выполняющиеся задачи/)
  assert.equal(f.stats().launches,0)
  finish()
  await working
  await assert.rejects(api.backgroundAction(()=>{throw Error('fixture')}),/fixture/)
  const installing=api.installUpdate()
  await assert.rejects(api.backgroundAction(()=>assert.fail('Busy action started')),/окончания обновления/)
  await installing
  assert.equal(f.stats().launches,1)
})
