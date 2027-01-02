import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cloudPlan, cloudModel, cloudWindow, cloudChat, cloudStatus } from '../src/models/cloud-chain.mjs'
import { cloudSpec, cloudProviders } from '../public/cloud-catalog.mjs'

const p=service=>({id:randomUUID(),service,models:cloudProviders.find(r=>r.id===service).models.map(m=>m.id)})
const one=p('openrouter'),two=p('openrouter'),three=p('groq')
const profiles=[one,two,three]
const a={service:one.service,model:'openrouter/free',keyIds:[one.id,two.id]}
const b={service:one.service,model:'google/gemma-4-31b-it:free',keyIds:[one.id,two.id]}
const c={service:three.service,model:'openai/gpt-oss-120b',keyIds:[three.id]}
const d={...c,model:'openai/gpt-oss-20b'}
const serviceError=(apiStatus,retryAfterMs=0)=>Object.assign(Error('limited'),{apiStatus,retryAfterMs})
const msg=content=>({role:'user',content})
const conversation=[{role:'system',content:'instructions'},msg('hello'),{role:'assistant',content:'hi'},msg('новая задача')]
function fixture(routes=[a,b,c]) {
  const plan=cloudPlan({routes,consent:true,freeTier:true},profiles)
  const model=cloudModel(plan)
  const data=new Map([['cloudPlan',plan]])
  const store={get:k=>data.get(k),set:(k,v)=>data.set(k,structuredClone(v)),
    config:()=>({model,routing:{enabled:false},effort:'max'})}
  const parsed=[],opened=[],shown=[],runtime=[]
  const controller=new AbortController()
  let ms=100000
  async function run(send,messages=conversation) {
    return cloudChat({store,config:model,messages,
      connect:async id=>{opened.push(id);return {...profiles.find(p=>p.id===id),key:'dummy-'+id}},
      stream:async(profile,json,onToken,signal,options)=>{
        parsed.push(json)
        return send(profile,json,onToken,signal,options)
      },onToken:async s=>shown.push(s),onRuntime:e=>runtime.push(e),signal:controller.signal,now:()=>ms})
  }
  return {run,model,store,plan,opened,shown,parsed,runtime,controller,time:n=>{ms+=n}}
}

test('cloud accepts only explicitly selected free routes and keys issued for that provider',()=>{
  const make=(routes,extra={})=>cloudPlan({consent:true,routes,...extra},profiles)
  for(const rows of [[],[a,a],[{...a,keyIds:[]}],[{...a,keyIds:[three.id]}],[{...a,keyIds:[one.id,one.id]}],
    [{...a,service:'custom'}],[{...a,model:'openai/gpt-4o'}],[c]])assert.throws(()=>make(rows))
  assert.throws(()=>make([a],{consent:false}))
  assert.throws(()=>make([{...a,keyIds:[randomUUID()]}]))
  assert.deepEqual(make([{...a,url:'https://fake',key:'not-a-key',vision:true}]).routes,[a])
  const f=fixture()
  assert.equal(f.model.taskMode,undefined)
  assert.equal(f.model.provider,'remote')
  assert.equal(f.model.cloudId,f.plan.id)
  assert.equal(f.model.profileId,one.id)
  assert.ok(f.model.vision)
  assert.equal(cloudSpec(c.service,c.model).context,131072)
})

test('sliding window preserves system, the latest question and complete tool pairs, leaving persisted history intact',()=>{
  const system=conversation[0]
  const current=[msg('почини файл'),{role:'assistant',content:'{"tool":"files.read","args":{"path":"a.py"}}'},
    msg('Результат files.read: abc')]
  const old=[msg('ж'.repeat(2200)),{role:'assistant',content:'old answer'}]
  const data=[system,...old,...current]
  const {messages,trimmed}=cloudWindow(data,2048,768)
  assert.deepEqual(messages,[system,...current])
  assert.equal(trimmed,2)
  assert.equal(data.length,6)
  assert.throws(()=>cloudWindow([system,msg('x'.repeat(2000))],2048,768),/контекст/)
  assert.throws(()=>cloudWindow([system,msg('x')],2000,3000),/контекст/)
})

test('failed attempts never mix buffered output; next route uses the original request, actual model and 60 s cooldown',async()=>{
  const f=fixture()
  const send=async(profile,json,onToken,signal,options)=>{
    if(json.model===a.model) {await onToken('incomplete');throw serviceError(503)}
    options.onModel('google/gemma-4-31b-it')
    return 'ready'
  }
  assert.equal(await f.run(send),'ready')
  assert.deepEqual(f.shown,['ready'])
  assert.deepEqual(f.parsed.map(x=>x.model),[a.model,b.model])
  assert.deepEqual(f.parsed[0].messages,f.parsed[1].messages)
  assert.deepEqual(f.runtime.map(e=>[e.requestedModel,e.model]),[
    [a.model,a.model],[b.model,b.model],[b.model,'google/gemma-4-31b-it']])
  assert.equal(f.runtime.at(-1).model,'google/gemma-4-31b-it')
  assert.equal(f.runtime.at(-1).cloudFallback,true)
  assert.equal(f.runtime.at(-1).modelEffort,undefined)
  assert.ok(!JSON.stringify(f.runtime).includes(one.id))
  f.time(59999)
  await f.run(send)
  assert.equal(f.parsed.at(-1).model,b.model)
  f.time(1)
  await f.run(async()=> 'first')
  assert.equal(f.parsed.at(-1).model,a.model)
})

test('rotation selects only enabled keys, limit reset is respected, no paid key or shared quota retries',async()=>{
  const f=fixture([a,c])
  await f.run(async()=> '1')
  await f.run(async()=> '2')
  await f.run(async p=>{if(p.service===a.service)throw serviceError(429,90000);return '3'})
  assert.deepEqual(f.opened,[one.id,two.id,one.id,three.id])
  assert.equal(f.parsed.at(-1).reasoning_effort,'high')
  assert.equal(f.runtime.at(-1).requestedModel,c.model)
  assert.equal(f.runtime.at(-1).modelEffort,'high')
  assert.equal(f.parsed[0].reasoning_effort,undefined)
  assert.deepEqual(f.parsed[0].provider.max_price,{prompt:0,completion:0,request:0,image:0})
  assert.equal(f.parsed.at(-1).provider,undefined)
  f.time(61000)
  await f.run(async()=> '4')
  assert.equal(f.parsed.at(-1).model,c.model)
  f.time(30000)
  await f.run(async()=> '5')
  assert.equal(f.parsed.at(-1).model,a.model)
})

test('402, 429, 503 and timeout are bounded, abort, auth and an invalid profile do not trigger fallbacks',async()=>{
  for(const error of [serviceError(402),serviceError(429),serviceError(503),Object.assign(Error('timeout'),{name:'TimeoutError'})]) {
    const f=fixture([a,c])
    await assert.rejects(f.run(async()=>{throw error}),/облаке|облачн|резерв/i)
    assert.equal(f.opened.length,2)
    await assert.rejects(f.run(async()=> 'no'),/облаке|облачн|резерв/i)
    assert.equal(f.opened.length,2)
  }
  for(const error of [serviceError(401),serviceError(403),serviceError(404),Error('arbitrary HTTP 429')]) {
    const f=fixture()
    await assert.rejects(f.run(async()=>{throw error}))
    assert.equal(f.opened.length,1)
  }
  const f=fixture()
  await assert.rejects(f.run(async()=>{f.controller.abort();throw serviceError(429)}),{name:'AbortError'})
  assert.equal(f.opened.length,1)
  const g=fixture()
  g.store.set('cloudPlan',{...g.plan,id:randomUUID()})
  await assert.rejects(g.run(async()=>'no'))
  assert.equal(g.opened.length,0)
})

test('a provider switch checks context for each model, never drops image data to use a text route',async()=>{
  const f=fixture([a,c])
  const data=[conversation[0],msg('a'.repeat(142000)),conversation[2],conversation[3]]
  await f.run(async p=>{if(p.service===a.service)throw serviceError(503);return 'ok'},data)
  assert.equal(f.parsed[0].messages.length,4)
  assert.deepEqual(f.parsed[1].messages,[conversation[0],conversation[3]])
  assert.equal(f.runtime.at(-1).trimmed,2)
  const g=fixture([a,c])
  await assert.rejects(g.run(async()=>{throw serviceError(503)},[msg([{type:'image_url',image_url:{url:'data:image/png;base64,xxx'}}])]))
  assert.equal(g.opened.length,1)
  const h=fixture([c,d])
  await assert.rejects(h.run(async()=>{throw serviceError(429,60000)}))
  assert.equal(h.opened.length,1)
  assert.equal(cloudStatus(h.store).active,true)
})

test('cloud keys are bound to verified model lists even for the same provider',()=>{
  const verified=[one,{...two,models:[a.model]}]
  const make=(routes,rows=verified)=>cloudPlan({consent:true,routes},rows)
  const restricted={...b,keyIds:[one.id]}
  assert.deepEqual(make([a,restricted]).routes,[a,restricted])
  assert.throws(()=>make([a,b]),/модел/)
  assert.throws(()=>make([a],[one,{...two,models:undefined}]),/модел/)
  const nine=Array.from({length:9},()=>p(a.service))
  assert.throws(()=>make([{...a,keyIds:nine.slice(0,8).map(p=>p.id)},{...b,keyIds:[nine[8].id]}],nine))
})

test('an image or a larger turn can use an approved reserve even if the primary is text-only',async()=>{
  const f=fixture([c,a,b])
  assert.ok(f.model.vision)
  assert.equal(f.model.context,262144)
  const messages=[msg([{type:'image_url',image_url:{url:'data:image/png;base64,test'}}])]
  await f.run(async()=> 'described',messages)
  assert.deepEqual(f.opened,[one.id])
  assert.deepEqual(f.parsed[0].messages,messages)
  assert.ok(f.runtime[0].cloudFallback)
  await f.run(async()=> 'long',[msg('x'.repeat(210000))])
  assert.equal(f.parsed[1].model,b.model)
  const text=fixture([c,d])
  assert.equal(text.model.vision,false)
})

test('sliding the window cannot detach results from fenced or reordered agent calls',()=>{
  for(const raw of ['{"args":{},"tool":"files.read"}','~~~json\n{"tool":"files.read","args":{}}\n~~~']) {
    const data=[conversation[0],msg('x'.repeat(1900)),{role:'assistant',content:raw},msg('Результат файла')]
    assert.throws(()=>cloudWindow(data,2048,200),/контекст/)
    assert.deepEqual(cloudWindow([...data,msg('новое задание')],2048,200).messages,[data[0],msg('новое задание')])
  }
})

test('a provider put on hold by a concurrent chat is skipped after unlocking a key',async()=>{
  const f=fixture([a,c])
  const calls=[]
  const result=await cloudChat({store:f.store,config:f.model,messages:conversation,now:()=>100000,
    connect:async id=>{
      if(id===one.id)f.store.set('cloudWait:openrouter:',160000)
      return profiles.find(p=>p.id===id)
    },
    stream:async p=>{calls.push(p.service);return 'ok'},onToken:async()=>{}})
  assert.equal(result,'ok')
  assert.deepEqual(calls,['groq'])
})

test('when the queue is empty, the user sees the safe reason, service and time, including on a second click',async()=>{
  for(const code of [402,429,503,'timeout']) {
    const f=fixture([a])
    const fail=async()=>{throw Object.assign(Error('sensitive-raw-body'),code==='timeout'?{name:'TimeoutError'}:{apiStatus:code})}
    const verify=(seconds)=>error=>{
      assert.match(error.message,/OpenRouter/)
      assert.match(error.message,code==='timeout'?/время ожидания|тайм-аут/i:new RegExp('HTTP '+code))
      assert.match(error.message,new RegExp(seconds+' с'))
      assert.doesNotMatch(error.message,/sensitive-raw-body/)
      return true
    }
    await assert.rejects(f.run(fail),verify(60))
    f.time(1000)
    await assert.rejects(f.run(fail),verify(59))
    assert.equal(f.opened.length,1)
  }
})

test('Gemma uses a reasoning switch, a free router decides for itself',async()=>{
  for(const effort of ['low','medium','high','max']) {
    const f=fixture([b])
    f.store.config=()=>({model:f.model,effort})
    await f.run(async()=> 'ok')
    const on=effort==='high'||effort==='max'
    assert.deepEqual(f.parsed[0].reasoning,{enabled:on})
    assert.equal(f.parsed[0].reasoning_effort,undefined)
    assert.equal(f.runtime.at(-1).modelReasoning,on)
    const router=fixture([a])
    router.store.config=()=>({model:router.model,effort})
    await router.run(async()=> 'ok')
    assert.equal(router.parsed[0].reasoning,undefined)
    assert.equal(router.parsed[0].reasoning_effort,undefined)
  }
})

test('a malformed reply correction cannot evict this task even if its text resembles a new user turn',async()=>{
  const {run,model,parsed}=fixture([a,b])
  model.context=2520
  model.cloudTurnStart=1
  const task=[{role:'system',content:'Файлы пользователя'},msg('Исправь файл BEGIN_INPUT '+'x'.repeat(1400)+' END_INPUT')]
  const correction=[...task,{role:'assistant',content:'Я сейчас проверю файл. {"tool":"files.list","args":{}}'},
    msg('Original task: Исправь файл\nThe last response was not a valid single tool object.')]
  assert.deepEqual(cloudWindow(task,2520,840,1).messages,task)
  await assert.rejects(run(()=>{throw Error('must not send a partial task')},correction),/контекст/)
  assert.equal(parsed.length,0)
  model.context=4096
  model.cloudTurnStart=3
  const history=[msg('z'.repeat(4000)),{role:'assistant',content:'{"tool":"files.list","args":{}}'}]
  await run(async(_profile,json)=>{
    assert.deepEqual(json.messages,correction)
    assert.equal('cloudTurnStart' in json,false)
    return 'ok'
  },[task[0],...history,...correction.slice(1)])
  assert.equal(parsed.length,1)
  assert.throws(()=>cloudWindow(correction,4096,512,2),/границ/)
})
