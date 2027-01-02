import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { openStore } from '../src/store.mjs'
import { compressHistory } from '../src/auto-compact.mjs'
import { cloudPlan, cloudModel, cloudChat } from '../src/models/cloud-chain.mjs'

const user=content=>({role:'user',content})
const tool=content=>({role:'tool',detail:{tool:'files.read'},content})
const assistant=content=>({role:'assistant',content})
const failure=(apiStatus,retryAfterMs=0)=>Object.assign(Error('quota'),{apiStatus,retryAfterMs})
const timeout=()=>Object.assign(Error('timeout'),{name:'TimeoutError'})

function fixture(indices) {
  const keys=[
    {service:'openrouter',id:randomUUID(),models:['openrouter/free','google/gemma-4-31b-it:free']},
    {service:'groq',id:randomUUID(),models:['openai/gpt-oss-120b']}
  ]
  const all=keys.flatMap(({service,id,models})=>models.map(model=>({model,service,keyIds:[id]})))
  const plan=cloudPlan({consent:true,freeTier:true,routes:indices.map(i=>all[i])},keys)
  const config=cloudModel(plan)
  const state=new Map([['cloudPlan',plan]])
  const store={get:k=>state.get(k),set:(k,v)=>state.set(k,v),config:()=>({model:config,effort:'low'})}
  return {store,config,now:()=>100000,connect:async id=>keys.find(p=>p.id===id),
    messages:[user('new task')],onToken:()=>{}}
}

test('a later provider-wide hold supersedes a shorter earlier model pause on the first failure',async()=>{
  const options=fixture([0,1])
  const calls=[]
  const stream=async(_profile,json)=>{
    calls.push(json.model)
    if(calls.length===1)throw failure(503)
    throw failure(402,3600000)
  }
  for(let i=0;i<2;i++)await assert.rejects(cloudChat({...options,stream}),/HTTP 402.*3600 с/)
  assert.equal(calls.length,2)
})

test('a paused model with a smaller context cannot shorten the retry estimate',async()=>{
  const options=fixture([2,0])
  options.store.set('cloudWait:groq:openai/gpt-oss-120b',{code:503,until:101000})
  const stream=async()=>{throw timeout()}
  await assert.rejects(cloudChat({...options,stream,messages:[user('x'.repeat(140000))]}),/OpenRouter.*60 с/)
})

test('a long timeout on a reserve may outlast the first pause without another automatic attempt',async()=>{
  const options=fixture([0,2])
  let ms=100000,calls=0
  const stream=async()=>{calls++;ms+=120000;throw timeout()}
  await assert.rejects(cloudChat({...options,stream,now:()=>ms}),error=>{
    assert.match(error.message,/Повторите запрос/)
    assert.doesNotMatch(error.message,/через \d+ с/)
    return true
  })
  assert.equal(calls,2)
})

test('the Assistant keeps prior tool receipts with their user turn across a timeout and a smaller window',async t=>{
  const options=fixture([0,2])
  const dir=await mkdtemp(path.join(tmpdir(),'fc-cloud-boundary-'))
  const store=await openStore(dir,{model:options.config,mode:'agent',routing:{enabled:false},projectContext:false,
    permissions:{read:'allow'},responseLanguage:'ru',effort:'low'})
  t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true,maxRetries:3})})
  const chat=store.chats()[0].id
  store.set('installed',['files'])
  const previous=[user('Б'.repeat(64000)),tool('FIRST_RECEIPT'),tool('SECOND_RECEIPT'),assistant('OLD_REPLY'),
    user('Result of files.read: ACTUAL_USER'),tool('THIRD_RECEIPT'),assistant('RECENT_REPLY')]
  for(const row of previous)store.add(chat,row.role,row.content,row.detail)
  const attempts=[]
  const stream=async(_profile,body)=>{
    attempts.push(body)
    if(attempts.length===1)throw timeout()
    return 'Готово.'
  }
  const agent=new Assistant(store,catalog,async(config,messages,onToken,signal)=>
    cloudChat({...options,config,messages:messages.map(({role,content})=>({role,content})),onToken,signal,stream}))
  await agent.run({chat,text:'Новый вопрос',plain:true},()=>{},AbortSignal.timeout(10000))
  assert.equal(attempts.length,2)
  const [first,second]=attempts.map(body=>body.messages)
  assert.equal(first.length,previous.length+2)
  assert.match(first[2].content,/FIRST_RECEIPT/)
  assert.match(first[3].content,/SECOND_RECEIPT/)
  assert.deepEqual(second,[first[0],...first.slice(5)])
  assert.match(second.at(-1).content,/Новый вопрос/)
  assert.doesNotMatch(JSON.stringify(attempts),/cloudHistoryTools|cloudTurnStart/)
  assert.equal(store.messages(chat,40)[0].content,previous[0].content)
})

test('only cloud history skips orphaned receipt prefixes and tracks offsets after an inserted summary',()=>{
  const original=[tool('ORPHAN'),assistant('ORPHAN_REPLY'),user('recent'),tool('OK'),assistant('done')]
  const options={previous:original,older:[user('old task')],question:'new task',context:4096,includeTool:()=>true}
  const local=compressHistory(options)
  assert.match(local.messages[1].content,/ORPHAN/)
  assert.equal(local.toolIndices,undefined)
  const cloud=compressHistory({...options,cloud:true})
  assert.ok(cloud.summary)
  assert.deepEqual(cloud.toolIndices,[2])
  assert.match(cloud.messages[2].content,/OK/)
  assert.doesNotMatch(JSON.stringify(cloud),/ORPHAN/)
  const split=compressHistory({...options,cloud:true,previous:[user('X'.repeat(2300)),...original]})
  assert.deepEqual(split.toolIndices,[2])
  assert.doesNotMatch(JSON.stringify(split.messages),/Result of files.read: ORPHAN/)
})
