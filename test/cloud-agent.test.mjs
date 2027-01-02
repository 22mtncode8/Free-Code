import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { cloudWindow } from '../src/models/cloud-chain.mjs'

test('the agent hands the complete current turn to the cloud router before choosing a sliding window',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'fc-cloud-agent-'))
  const model={provider:'remote',model:'openrouter/free',profileId:crypto.randomUUID(),cloudId:crypto.randomUUID(),context:2048}
  const store=await openStore(home,{model,mode:'agent',routing:{enabled:false},projectContext:false,
    permissions:{read:'allow',write:'allow'},responseLanguage:'ru'})
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true})})
  const root=store.projects()[0].root
  await writeFile(path.join(root,'details.txt'),'BEGIN_INPUT'+'x'.repeat(2620)+'END_INPUT')
  store.set('installed',['files'])
  const calls=[]
  const action='{"args":{"path":"."},"tool":"files.list"}'
  const agent=new Assistant(store,catalog,async(_model,messages)=>{
    calls.push(structuredClone(messages))
    return calls.length===1?action:'Готово'
  })
  const routes=[]
  await agent.run({chat:store.chats()[0].id,text:'Проверь данные',attachments:['details.txt'],plain:true},
    event=>{if(event.type==='route')routes.push(event.route)},AbortSignal.timeout(10000))
  assert.deepEqual(routes.map(route=>route.provider),['remote','remote'])
  assert.ok(!JSON.stringify(routes).includes(model.profileId))
  assert.equal(calls.length,2)
  assert.match(calls[0].at(-1).content,/END_INPUT/)
  assert.match(calls[1].at(-3).content,/BEGIN_INPUT.+END_INPUT/)
  assert.equal(calls[1].at(-2).content,action)
  assert.match(calls[1].at(-1).content,/Tool result/)
  assert.throws(()=>cloudWindow(calls[1],2048,512),/контекст/)
  assert.deepEqual(cloudWindow(calls[1],16384,1024).messages,calls[1])
})

test('cloud format recovery keeps the attached input and malformed reply in the same live turn',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'fc-cloud-repair-'))
  const model={provider:'remote',model:'openrouter/free',profileId:crypto.randomUUID(),cloudId:crypto.randomUUID(),context:4096}
  const store=await openStore(home,{model,mode:'agent',routing:{enabled:false},projectContext:false,
    permissions:{read:'allow',write:'allow'},responseLanguage:'ru'})
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true})})
  await writeFile(path.join(store.projects()[0].root,'brief.txt'),'BEGIN_INPUT'+'x'.repeat(2700)+'END_INPUT')
  store.set('installed',['files'])
  const calls=[]
  const bad='{"tool":"files.list"}'
  const agent=new Assistant(store,catalog,async(config,messages)=>{
    calls.push({start:config.cloudTurnStart,messages:structuredClone(messages)})
    return calls.length===1?bad:'Готово'
  })
  await agent.run({chat:store.chats()[0].id,text:'Проверь данные',attachments:['brief.txt'],plain:true},
    ()=>{},AbortSignal.timeout(10000))
  assert.equal(calls.length,2)
  const {start,messages}=calls[1]
  assert.equal(start,messages.length-3)
  assert.match(messages[start].content,/BEGIN_INPUT.+END_INPUT/)
  assert.equal(messages[start+1].content,bad)
  assert.match(messages.at(-1).content,/Original task/)
  assert.throws(()=>cloudWindow(messages,2600,512,start),/контекст/)
  assert.deepEqual(cloudWindow(messages,16384,1024,start).messages,messages)
})
