import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {settings} from '../src/settings.mjs'
import {openStore} from '../src/store.mjs'
import {API} from '../src/api.mjs'
import {runContinuous} from '../src/continuous.mjs'
import {continuousAllowed,remoteRecipients} from '../public/capabilities.mjs'
import {MessageQueue} from '../public/queue.mjs'
import {setLanguage} from '../public/i18n.mjs'

globalThis.location={hash:''}
globalThis.document={querySelector:()=>({addEventListener(){}})}
const storage=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage')
Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:()=>null}})
const {modesFor,continuousNotice}=await import('../public/continuous-ui.mjs')
if(storage)Object.defineProperty(globalThis,'sessionStorage',storage)
else delete globalThis.sessionStorage
delete globalThis.location
delete globalThis.document

const local=settings({mode:'agent',model:{model:'fixture',parameterCount:9e9},taskMode:'continuous'})
const cloud={provider:'remote',model:'fixture',capability:'top',profileId:crypto.randomUUID(),vision:true}
const shown=config=>modesFor(config).some(([id])=>id==='continuous')
const remotePatch=role=>role==='default'?{model:cloud}:{routing:{enabled:true,[role]:cloud}}

test('local-only notice uses Russian or the English fallback',()=>{
  for(const [code,expected] of [['ru',/локальным/],['en',/local models/],['ar',/local models/]]) {
    setLanguage({responseLanguage:code})
    assert.match(continuousNotice(),expected)
  }
})

for(const role of ['default','analysis','code','vision']) test('cloud blocks continuous in '+role+' even for a top profile',async()=>{
  const patch=remotePatch(role)
  const config=settings(patch,local)
  assert.equal(config.taskMode,'normal')
  assert.equal(continuousAllowed(config),false)
  assert.equal(shown(config),false)
  assert.throws(()=>settings({...patch,taskMode:'continuous'},local),/локальн/)
  await assert.rejects(runContinuous({config}),/локальн/)
  await assert.rejects(runContinuous({config:local,analysis:config}),/локальн/)
})

test('inactive cloud role keeps local execution available until routing is enabled',()=>{
  let config=settings({routing:{enabled:false,analysis:cloud}},local)
  assert.ok(shown(config))
  assert.equal(config.taskMode,'continuous')
  config=settings({routing:{enabled:true}},config)
  assert.equal(config.taskMode,'normal')
  assert.ok(!shown(config))
  config=settings({routing:{analysis:null}},config)
  assert.equal(config.taskMode,'normal')
  assert.ok(shown(config))
  config=settings({taskMode:'continuous',model:{parameterCount:32e9}},config)
  assert.equal(config.taskMode,'continuous')
  assert.equal(settings({model:cloud},config).taskMode,'normal')
})

test('legacy cloud plan stays stopped after restart, queue replay and project selection',async t=>{
  const home=await mkdtemp(join(tmpdir(),'fc-cloud-plan-'))
  let store=await openStore(home,local)
  const chat=store.chats()[0]
  const userSeq=store.add(chat.id,'user','fixture').seq
  const config={...settings({model:cloud},local),taskMode:'continuous'}
  store.saveSettings(config)
  store.saveCheckpoint(chat.id,{userSeq,model:config.model,routing:config.routing,state:{phase:'stopped'}})
  store.close()
  store=await openStore(home)
  let calls=0
  const api=new API(store,async()=>{calls++;return 'fixture'})
  t.after(async()=>{await api.previews.close();store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  const signal=AbortSignal.timeout(5000)
  const call=(op,input={})=>api.call({op,chat:chat.id,project:chat.project,...input},signal)
  assert.equal(api.state().config.taskMode,'normal')
  assert.equal(await call('checkpoint'),null)
  await assert.rejects(call('settings',{patch:{taskMode:'continuous'}}),/локальн/)
  await assert.rejects(call('pinModel',{role:'default'}),/локальн/)
  const run=input=>api.stream({op:'run',chat:chat.id,expectedRemote:remoteRecipients(store.config()),...input},()=>{},signal)
  await assert.rejects(run({continuePlan:true}),/план/)
  const item={id:'q',chat:chat.id,project:chat.project,text:'fixture',files:[],taskMode:'continuous',continuePlan:true}
  const queue=new MessageQueue({getItem:()=>JSON.stringify([item]),setItem:()=>{}},[chat])
  const [queued]=queue.list(chat.id)
  assert.equal(queued.continuePlan,undefined)
  assert.equal(queued.taskMode,undefined)
  await run({...queued,telegram:true,taskMode:'continuous'})
  assert.equal(calls,0)
  assert.match(store.messages(chat.id).at(-1).content,/локальные модели/)
  store.configure({model:local.model,routing:{enabled:false,code:cloud},taskMode:'continuous'})
  const selected=store.config()
  store.set('pin:'+chat.project,selected.routing.code)
  assert.throws(()=>store.projectConfig(chat.project),/локальн/)
  store.set('pin:'+chat.project,null)
  store.saveCheckpoint(chat.id,{userSeq,model:selected.model,routing:selected.routing,state:{phase:'stopped'},request:{text:'fixture'}})
  assert.ok(await call('checkpoint'))
  await assert.rejects(run({continuePlan:true,telegram:true}),/план/)
  assert.equal(calls,0)
  store.configure({model:cloud})
  const events=[]
  await api.stream({op:'run',...queued,expectedRemote:remoteRecipients(store.config()),taskMode:'continuous'},event=>events.push(event),signal)
  assert.equal(calls,1)
  assert.ok(!events.some(event=>event.message?.detail?.continuous || event.type==='plan'))
  assert.equal(store.config().taskMode,'normal')
})

test('an old local tab cannot submit a private message after a cloud role became active',async t=>{
  const home=await mkdtemp(join(tmpdir(),'fc-stale-route-'))
  const store=await openStore(home,{...local,...remotePatch('code'),taskMode:'normal'})
  let sent=0
  const api=new API(store,async()=>{sent++;return 'fixture'})
  t.after(async()=>{await api.previews.close();store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  const chat=store.chats()[0].id
  for(const payload of [{},{expectedRemote:''},{expectedRemote:'outdated'}]) {
    await assert.rejects(api.stream({op:'run',chat,text:'private',...payload},()=>{},AbortSignal.timeout(2500)),/получател/)
  }
  assert.equal(sent,0)
  assert.deepEqual(store.messages(chat),[])
})

test('removing an active remote role waits for running tasks even with a local primary',async t=>{
  const home=await mkdtemp(join(tmpdir(),'fc-active-role-'))
  const store=await openStore(home,{...local,...remotePatch('analysis'),taskMode:'normal'})
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true})})
  const api=new API(store)
  const id=store.chats()[0].id
  api.agent.active.set(id,new AbortController())
  try {
    for(const routing of [{enabled:false},{analysis:null}]) {
      await assert.rejects(api.call({op:'settings',patch:{routing}}),/остановите/)
      assert.equal(store.config().routing.analysis.provider,'remote')
    }
  } finally { api.agent.active.delete(id) }
  await api.call({op:'settings',patch:{routing:{enabled:false}}})
  assert.equal(store.config().routing.enabled,false)
})
