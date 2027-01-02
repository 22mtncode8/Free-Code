import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cloudChatConfig, cloudProviders } from '../public/cloud-catalog.mjs'
import { remoteRecipients } from '../public/capabilities.mjs'
import { cloudChat, cloudModel, cloudPlan, cloudVisionRecipients } from '../src/models/cloud-chain.mjs'
import { API } from '../src/api.mjs'
import { openStore } from '../src/store.mjs'

async function setup(t) {
  const dir=await mkdtemp(join(tmpdir(),'fc-provider-'))
  const store=await openStore(dir)
  const api=new API(store)
  t.after(async()=>{await api.previews.close();store.close();await rm(dir,{recursive:true,force:true,maxRetries:3})})
  const profiles=cloudProviders.map(p=>({service:p.id,id:randomUUID(),models:p.models.map(m=>m.id)}))
  const routes=profiles.flatMap(p=>p.models.map(model=>({model,service:p.service,keyIds:[p.id]})))
  const plan=cloudPlan({routes,consent:true,freeTier:true},profiles)
  store.set('cloudPlan',plan)
  store.configure({model:cloudModel(plan),routing:{enabled:false},taskMode:'normal'})
  const {id:chat,project}=store.chats()[0]
  const select=(service,previous='auto',extra={})=>api.call({op:'cloudService',chat,service,previous,cloudId:plan.id,...extra})
  const config=()=>store.projectConfig(project,chat)
  const run=(model,stream,messages=[{role:'user',content:'hello'}])=>cloudChat({
    store,config:model,messages,onToken:()=>{},connect:async id=>profiles.find(p=>p.id===id),stream
  })
  return {api,store,chat,project,select,config,plan,run,profiles}
}

test('a chat chooses only approved services and stale tabs or queued auto recipients fail closed',async t=>{
  const {api,store,chat,project,select,config,plan}=await setup(t)
  const other=store.createChat(project)
  const before=remoteRecipients(config())
  await assert.rejects(select('custom'))
  await assert.rejects(select('google','auto',{cloudId:randomUUID()}))
  api.agent.active.set(chat,new AbortController())
  await assert.rejects(select('google'),/завершения/)
  api.agent.active.delete(chat)
  await select('openrouter')
  assert.notEqual(remoteRecipients(config()),before)
  assert.equal(remoteRecipients(store.projectConfig(project,other.id)),before)
  await assert.rejects(select('google','auto'))
  await assert.rejects(api.stream({op:'run',chat,text:'private',expectedRemote:before},()=>{},AbortSignal.timeout(2000)),/получателей/)
  assert.equal(store.messages(chat).length,0)
  await select('google','openrouter')
  const state=api.state()
  assert.deepEqual(cloudChatConfig(state.config,state.remote.cloud,chat),config())
  assert.equal(config().model.cloudService,'google')
  assert.equal(config().model.vision,true)
  assert.deepEqual(cloudVisionRecipients(store,config().model),[{service:'google',model:'gemini-3.1-flash-lite'}])
  await select('auto','google')
  assert.equal(remoteRecipients(config()),before)
  assert.deepEqual(store.get('cloudPlan').routes,plan.routes)
})

test('forced service restricts both retries and images and refuses stale model objects',async t=>{
  const {select,config,run,store}=await setup(t)
  const auto=config().model
  await select('zai')
  const selected=config().model
  await assert.rejects(run(auto,()=>assert.fail('stale auto')),/изменилось/)
  const seen=[]
  await assert.rejects(run(selected,async(p,json)=>{
    seen.push([p.service,json.model])
    assert.equal(json.provider,undefined)
    throw Object.assign(Error('limited'),{apiStatus:429})
  }),/Нет доступной/)
  assert.deepEqual(seen,[['zai','glm-4.7-flash'],['zai','glm-4.6v-flash']])
  await select('nvidia','zai')
  assert.equal(config().model.vision,false)
  assert.throws(()=>cloudVisionRecipients(store,selected))
  await assert.rejects(run(config().model,()=>assert.fail('image leaked'),[
    {role:'user',content:[{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}]}
  ]),/изображений/)
  const turns=[{role:'user',content:'question'},{role:'user',content:'feedback'}]
  await run(config().model,async(p,json)=>{
    assert.equal(p.service,'nvidia')
    assert.deepEqual(json.messages,[{role:'user',content:'question\n\nfeedback'}])
    assert.equal(json.provider,undefined)
    assert.equal(json.reasoning_effort,undefined)
    assert.ok(json.temperature>0 && json.max_tokens<=32768)
    return 'ok'
  },turns)
  assert.equal(turns[0].content,'question')
})

test('new providers use explicit consent and Google reasoning uses the selected effort',async t=>{
  const {select,config,run,profiles,plan,store}=await setup(t)
  for(const service of ['google','nvidia']) {
    assert.throws(()=>cloudPlan({routes:plan.routes.filter(r=>r.service===service),consent:true},profiles),/тариф/)
  }
  await select('google')
  store.configure({effort:'max'})
  await run(config().model,async(p,json)=>{
    assert.equal(p.service,'google')
    assert.equal(json.reasoning_effort,'high')
    assert.equal(json.provider,undefined)
    assert.equal(json.model,'gemini-3.1-flash-lite')
    return 'ok'
  })
})
