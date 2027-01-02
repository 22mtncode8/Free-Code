import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Readable } from 'node:stream'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { apiServices } from '../public/api-services.mjs'
import { API } from '../src/api.mjs'
import { remoteRecipients } from '../public/capabilities.mjs'
import { openStore } from '../src/store.mjs'
import { modelSettings, settings } from '../src/settings.mjs'
import { checkRemoteChange, remoteAction } from '../src/models/remote.mjs'
import { apiBase, externalLookup, streamRemote } from '../src/models/remote-transport.mjs'
import { chat, listModels } from '../src/models/index.mjs'

const key='dummy-FreeCode-API-test-value'
const custom={service:'custom',base:'https://api.example.test/v1',key}
const prompt=[{role:'user',content:'Сколько будет 2+2?'}]
const frame=content=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n'
const sse=parts=>parts.map(frame).join('')+'data: [DONE]\n\n'

// Replace the HTTPS transport itself. No tests send a network request or use
// a real account. Synchronise the ESM named binding read by models/http.mjs.
function mockHTTPS(t,reply) {
  const calls=[]
  const original=https.request
  t.after(()=>{https.request=original;syncBuiltinESMExports()})
  https.request=(url,options,resolve)=>{
    const req=new EventEmitter()
    req.setTimeout=()=>{}
    req.end=data=>{
      const item={url,options,data:data?JSON.parse(data):null}
      calls.push(item)
      const {status=200,body,headers={}}=reply(item)
      const response=Readable.from([typeof body==='string'?body:JSON.stringify(body)])
      response.statusCode=status
      response.headers=headers
      resolve(response)
    }
    return req
  }
  syncBuiltinESMExports()
  return calls
}

test('remote settings carry only the selected account ID and model options',()=>{
  const profileId=randomUUID()
  const profile=modelSettings({provider:'remote',profileId,model:'org/example:free',key,url:custom.base,
    base:custom.base,apiKey:key,headers:{Authorization:key},remoteStore:key})
  assert.equal(profile.profileId,profileId)
  assert.equal(profile.capability,'medium')
  assert.equal(profile.model,'org/example:free')
  assert.equal(JSON.stringify(profile).includes(key),false)
  assert.equal(JSON.stringify(profile).includes(custom.base),false)
  assert.equal(modelSettings({capability:'top'},profile).capability,'top')
  assert.throws(()=>modelSettings({profileId:'not-an-id'},profile))
  assert.throws(()=>modelSettings({model:'  '},profile))
  assert.throws(()=>modelSettings({capability:'unknown'},profile))
  assert.throws(()=>modelSettings({provider:'openai',url:custom.base}))
})

test('custom API endpoints must use public HTTPS without credentials, queries or local destinations',async()=>{
  assert.equal(apiBase('https://api.example.test'),custom.base)
  assert.equal(apiBase(custom.base+'/chat/completions/'),custom.base)
  assert.equal(apiBase('https://gateway.example.test:8443/path/v2/models'),'https://gateway.example.test:8443/path/v2')
  for(const base of ['http://api.example.test','https://a:b@api.example.test','https://example.test?token=x',
    'https://example.test/#secret','https://localhost','https://api.localhost.','https://host.local',
    'https://internal','https://127.1','https://0x7f000001','https://[::ffff:127.0.0.1]',
    'https://[::1]','https://[fe80::1]','https://[fd00::1]','https://10.1.1.1:8000',
    'https://169.254.169.254','https://192.168.10.5','https://100.64.1.1','https://172.31.0.5',
    'https://224.0.0.1','https://example.test\\@test.net/']) assert.throws(()=>apiBase(base),/HTTPS/)
  // A DNS lookup returning loopback must fail even if the host originally
  // appeared to be public. Numeric addresses keep this test offline.
  await new Promise(resolve=>externalLookup('127.0.0.1',{all:true},error=>{assert.match(error.message,/HTTPS/);resolve()}))
})

test('the model list checks the selected service, refuses destination overrides and strips reflected credentials',async t=>{
  const calls=mockHTTPS(t,({url})=>({body:{data:url.endsWith('/key')?{label:'unused'}:
    [{id:'org/test',ignored:key},{id:key},{id:'org/test'},{name:'invalid'},{id:'chat'}]}}))
  for (const {id,base} of apiServices) {
    const input={op:'apiModels',service:id,base:base||custom.base,key:'Bearer '+key}
    assert.deepEqual(await remoteAction({},input),[{name:'org/test'},{name:'chat'}])
    assert.equal(calls.at(-1).url,(base||custom.base)+'/models')
    if(id==='openrouter') assert.equal(calls.at(-2).url,base+'/key')
  }
  assert.equal(calls.length,apiServices.length+1)
  for(const {options,data,url} of calls) {
    assert.equal(data,null)
    assert.equal(options.headers.Authorization,'Bearer '+key)
    assert.equal(options.agent,false)
    assert.equal(options.rejectUnauthorized,true)
    assert.equal(options.lookup,externalLookup)
    assert.ok(!url.includes(key))
  }
  for(const input of [{...custom,service:'openai'},{...custom,key:key+'\r\nheader'},{...custom,name:key},
    {...custom,base:custom.base+'/'+key},{...custom,key:''}])
    await assert.rejects(remoteAction({},{op:'apiModels',...input}))
  assert.equal(calls.length,apiServices.length+1)
})

test('redirects and API errors never disclose the key or cause a second request',async t=>{
  let status
  const calls=mockHTTPS(t,()=>({status,headers:{location:'https://other.example.test'},
    body:{error:{message:'Reflected bearer '+key}}}))
  for(status of [302,307,308,401,403,429,500,200]) {
    const before=calls.length
    await assert.rejects(remoteAction({},{op:'apiModels',...custom}),error=>{
      assert.equal(error.message.includes(key),false)
      if(status!==200) assert.ok(error.message.includes(String(status)))
      return true
    })
    assert.equal(calls.length,before+1)
    assert.equal(calls.at(-1).url,custom.base+'/models')
  }
})

test('streamed tokens are sanitised across event boundaries, with cancellation and partial stream handling',async t=>{
  let body=sse(['Ответ: ',key.slice(0,5),key.slice(5,12),key.slice(12),' и ',key,'!'])
  const calls=mockHTTPS(t,()=>({body}))
  const parts=[]
  const message=await streamRemote(custom,{model:'demo'},s=>parts.push(s))
  assert.equal(message,'Ответ: [redacted] и [redacted]!')
  assert.equal(parts.join(''),message)
  body={choices:[{message:{content:'Ответ'}}]}
  assert.equal(await streamRemote(custom,{},()=>{}),'Ответ')
  body=frame('one')
  await assert.rejects(streamRemote(custom,{},()=>{}),/оборвался/)
  body='data: '+JSON.stringify({error:{message:key}})+'\n\n'
  await assert.rejects(streamRemote(custom,{},()=>{}),error=>!String(error).includes(key))
  body=sse(['one','two'])
  const ctrl=new AbortController()
  await assert.rejects(streamRemote(custom,{},()=>ctrl.abort(),ctrl.signal),{name:'AbortError'})
  const saved=calls.length
  await assert.rejects(streamRemote(custom,{},()=>{},ctrl.signal),{name:'AbortError'})
  assert.equal(calls.length,saved)
})

test('effective remote routes require exact consent on activation but not on unrelated settings',async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'fc-api-consent-'))
  const store=await openStore(folder)
  t.after(async()=>{store.close();await rm(folder,{recursive:true,force:true})})
  let id
  if(process.platform==='win32') {
    // This test checks a public profile ID only, without invoking DPAPI or HTTPS.
    id=randomUUID()
    store.set('apiProfiles',[{id,service:'openai',name:'Test',base:'https://api.openai.com/v1'}])
  } else {
    id=(await remoteAction(store,{op:'apiSave',...custom})).id
  }
  const model=modelSettings({provider:'remote',profileId:id,model:'example'})
  const local=settings({model:{model:'local'}})
  const api=settings({model})
  const hidden=settings({routing:{enabled:false,analysis:model}},local)
  const enabled=settings({routing:{enabled:true}},hidden)
  const mixed=settings({routing:{code:local.model}},api)
  const expanded=settings({routing:{enabled:false}},mixed)
  for(const [before,after] of [[local,api],[hidden,enabled],[mixed,expanded],
    [api,settings({model:{vision:true}},api)],[api,settings({model:{model:'other'}},api)]]) {
    assert.throws(()=>checkRemoteChange(store,before,after),/Подтвердите/)
    assert.throws(()=>checkRemoteChange(store,before,after,randomUUID()),/Подтвердите/)
    assert.doesNotThrow(()=>checkRemoteChange(store,before,after,id))
  }
  assert.doesNotThrow(()=>checkRemoteChange(store,local,hidden))
  assert.doesNotThrow(()=>checkRemoteChange(store,api,settings({theme:'light'},api)))
  assert.doesNotThrow(()=>checkRemoteChange(store,enabled,hidden))
  const unknown=randomUUID()
  assert.throws(()=>checkRemoteChange(store,local,settings({model:{...model,profileId:unknown}}),unknown),/не найдено/)
})

test('the saved account is encrypted on Windows, resolved by ID, and protected during role use',
  {skip:process.platform==='win32' && !process.env.FREE_CODE_TEST_NATIVE},async t=>{
    const folder=await mkdtemp(path.join(tmpdir(),'fc-api-key-'))
    let store=await openStore(folder)
    t.after(async()=>{store.close();await rm(folder,{recursive:true,force:true})})
    let api=new API(store)
    const calls=mockHTTPS(t,({url})=>url.endsWith('/models')?{body:{data:[{id:'example'}]}}:
      {body:sse(['4',key.slice(0,7),key.slice(7)])})
    const saved=await api.call({op:'apiSave',...custom})
    const {id}=saved
    assert.deepEqual(Object.keys(saved).sort(),['base','id','name','service'])
    assert.equal(api.state().remote.persistent,process.platform==='win32')
    assert.deepEqual(api.state().remote.profiles,[saved])
    assert.equal(api.state().config.model.provider,'ollama')
    assert.ok(!JSON.stringify(api.state()).includes(key))
    for(const file of await readdir(folder)) if(file.startsWith('free-code.sqlite'))
      assert.ok(!(await readFile(path.join(folder,file))).includes(key))
    if(process.platform==='win32') {
      const sealed=store.get('apiProfiles')
      assert.ok(sealed[0].sealed)
      store.close()
      store=await openStore(folder)
      api=new API(store)
      assert.deepEqual(api.state().remote.profiles,[saved])
      // A changed target must not receive the old key, even if an attacker
      // edits the nonsecret metadata outside the application.
      store.set('apiProfiles',[{...sealed[0],base:'https://other.example.test/v1'}])
      await assert.rejects(api.call({op:'apiModels',id}),/Windows/)
      store.set('apiProfiles',sealed)
    }
    await assert.rejects(api.call({op:'apiSave',...custom,id,base:'https://other.example.test'}))
    assert.equal(calls.length,0)
    const model=modelSettings({provider:'remote',profileId:id,model:'example',vision:true})
    const config={...model,remoteStore:store,url:'https://unrelated.example.test'}
    assert.deepEqual(await listModels(config),[{name:'example'}])
    await assert.rejects(chat(config,prompt),/больше не выбрано/)
    assert.equal(calls.length,1)
    store.configure({model,mode:'chat',projectContext:false})
    const reply=await chat(config,[{...prompt[0],images:['YWJj']}])
    assert.equal(reply,'4[redacted]')
    assert.equal(calls.at(-1).url,custom.base+'/chat/completions')
    assert.equal(calls.at(-1).options.headers.Authorization,'Bearer '+key)
    assert.equal(calls.at(-1).data.messages[0].content[1].image_url.url,'data:image/png;base64,YWJj')
    assert.deepEqual(Object.keys(calls.at(-1).data).sort(),['messages','model','stream'])
    assert.ok(!JSON.stringify(calls.at(-1).data).includes(key))
    await assert.rejects(api.call({op:'apiRemove',id}),/отключите/)
    const chatId=store.chats()[0].id
    const signal=AbortSignal.timeout(60000)
    await api.stream({op:'run',chat:chatId,text:'Сколько будет 2 + 2?',expectedRemote:remoteRecipients(store.config())},()=>{},signal)
    assert.equal(store.messages(chatId).at(-1).content,'4[redacted]')
    assert.ok(!JSON.stringify(store.messages(chatId)).includes(key))
    store.configure({model:{provider:'ollama',model:'local'},routing:{enabled:false,vision:model}})
    const sent=calls.length
    await assert.rejects(chat(config,prompt),/больше не выбрано/)
    assert.equal(calls.length,sent)
    await assert.rejects(api.call({op:'apiRemove',id}),/отключите/)
    store.configure({routing:{vision:null}})
    await api.call({op:'apiSave',id,key:'replacement-dummy-token'})
    await api.call({op:'apiModels',id})
    assert.equal(calls.at(-1).options.headers.Authorization,'Bearer replacement-dummy-token')
    assert.equal(await api.call({op:'apiRemove',id}),true)
    assert.deepEqual(api.state().remote.profiles,[])
    await assert.rejects(chat(config,prompt),/не найдено/)
  })

test('cloud transport preserves only status, retry hint and public model ID; SSE failures cannot reach tools',async t=>{
  let reply
  mockHTTPS(t,()=>reply)
  const signal=AbortSignal.timeout(60000)
  const run=(onModel=()=>{})=>streamRemote(custom,{},()=>{},signal,{onModel})
  reply={status:429,headers:{'retry-after':'74','x-secret':key},body:{error:key}}
  await assert.rejects(run(),e=>e.apiStatus===429 && e.retryAfterMs===74000 && !JSON.stringify(e).includes(key))
  const now=Date.now(),reset=now+120000
  reply={status:429,headers:{'x-ratelimit-reset':String(reset)},body:{error:'ignore'}}
  await assert.rejects(run(),e=>e.sharedQuota && e.retryAfterMs>110000)
  reply={body:'data: '+JSON.stringify({error:{code:402,message:key}})+'\n\n'}
  await assert.rejects(run(),e=>e.apiStatus===402 && !e.message.includes(key))
  reply={body:'data: {"choices":[{"finish_reason":"error"}]}\n\n'}
  await assert.rejects(run(),e=>e.apiStatus===503)
  reply={body:'data: {"choices":[{"finish_reason":"length","delta":{"content":"unknown"}}]}\n\n'}
  await assert.rejects(run(),e=>e.code==='MODEL_TRUNCATED')
  const seen=[]
  reply={body:[{model:key},{model:'untrusted\nlabel'},{model:'org/actual-model:free',
    choices:[{delta:{content:'ok'},finish_reason:'stop'}]}].map(e=>'data: '+JSON.stringify(e)+'\n').join('')}
  assert.equal(await run(m=>seen.push(m)),'ok')
  assert.deepEqual(seen,['org/actual-model:free'])
})

test('free cloud through API and real profile storage uses approved fallback, forgets secrets, restores local settings',
  {skip:process.platform==='win32' && !process.env.FREE_CODE_TEST_NATIVE},async t=>{
    const folder=await mkdtemp(path.join(tmpdir(),'fc-cloud-integration-'))
    let store=await openStore(folder)
    t.after(async()=>{store.close();await rm(folder,{recursive:true,force:true})})
    let api=new API(store)
    const keys=['test-only-free-openrouter1','test-only-free-openrouter2','test-only-free-groq3']
    const account={data:{label:'anonymous'}}
    let failures=true
    const calls=mockHTTPS(t,({url,data})=>{
      if(url.endsWith('/key'))return {body:account}
      if(url.endsWith('/models'))return {body:{data:['openrouter/free','openai/gpt-oss-20b','paid/model'].map(id=>({id}))}}
      if(failures && data.model==='openrouter/free')return {status:429,body:{error:'busy'}}
      return {body:'data: '+JSON.stringify({model:data.model==='openrouter/free'?'example/actual':data.model,
        choices:[{delta:{content:'четыре'},finish_reason:'stop'}]})+'\n'}
    })
    const before=store.config()
    const saved=[]
    for(let i=0;i<keys.length;i++) {
      const service=i<2?'openrouter':'groq'
      const item=await api.call({op:'cloudKey',key:keys[i],name:'Service '+i,service})
      assert.deepEqual(item.models,[i<2?'openrouter/free':'openai/gpt-oss-20b'])
      saved.push(item.id)
    }
    const routes=[{service:'openrouter',model:'openrouter/free',keyIds:saved.slice(0,2)},
      {service:'groq',model:'openai/gpt-oss-20b',keyIds:[saved[2]]}]
    await assert.rejects(api.call({op:'cloudConnect',routes}),/Подтвердите/)
    await assert.rejects(api.call({op:'cloudConnect',routes,consent:true}),/Groq/)
    assert.deepEqual(store.config(),before)
    const enable={op:'cloudConnect',routes,consent:true,freeTier:true}
    const stop=new AbortController()
    const connecting=api.call(enable,stop.signal)
    stop.abort()
    await assert.rejects(connecting,{name:'AbortError'})
    assert.deepEqual(store.config(),before)
    assert.equal(api.state().remote.cloud,null)
    assert.equal(api.transferring,false)
    const concurrent=api.call(enable)
    store.configure({responseLanguage:'ru',effort:before.effort==='high'?'low':'high'})
    await assert.rejects(concurrent,/изменились/)
    assert.equal(api.state().remote.cloud,null)
    store.configure(before)
    await api.call(enable)
    if(process.platform==='win32') {
      store.close()
      store=await openStore(folder)
      api=new API(store)
    }
    const current=api.state()
    assert.equal(current.welcome,false)
    assert.equal(current.config.model.provider,'remote')
    assert.deepEqual(current.remote.cloud.routes,routes)
    assert.equal(current.remote.cloud.active,true)
    assert.deepEqual(current.remote.profiles.map(p=>p.models),[['openrouter/free'],['openrouter/free'],['openai/gpt-oss-20b']])
    await assert.rejects(api.call({op:'cloudConnect',routes:[{...routes[1],model:'openai/gpt-oss-120b'}],
      consent:true,freeTier:true}),/модел/)
    assert.equal(current.config.taskMode,'normal')
    assert.equal(current.config.routing.enabled,false)
    await assert.rejects(api.call({op:'settings',patch:{taskMode:'continuous'}}))
    await assert.rejects(api.call({op:'apiRemove',id:saved[2]}))
    await assert.rejects(api.call({op:'settings',patch:{model:{...current.config.model,cloudId:randomUUID()}},consent:saved[0]}))
    const events=[]
    const config={...current.config.model,remoteStore:store}
    const user=[{role:'user',content:'Сколько будет два плюс два?'}]
    const answer=await chat(config,user,()=>{},AbortSignal.timeout(60000),e=>events.push(e))
    assert.equal(answer,'четыре')
    assert.equal(events.at(-1).model,'openai/gpt-oss-20b')
    assert.equal(events.at(-1).cloudFallback,true)
    assert.deepEqual(calls.at(-1).data.messages,user)
    assert.equal(calls.at(-1).data.reasoning_effort,'medium')
    assert.equal(calls.at(-1).options.headers.Authorization,'Bearer '+keys[2])
    failures=false
    store.set('cloudWait:openrouter:openrouter/free',0)
    await chat(config,user,()=>{},AbortSignal.timeout(60000),e=>events.push(e))
    assert.equal(events.at(-1).model,'example/actual')
    assert.equal(calls.at(-1).options.headers.Authorization,'Bearer '+keys[1])
    assert.equal(calls.at(-1).data.reasoning_effort,undefined)
    for(const secret of keys) {
      assert.ok(!JSON.stringify(api.state()).includes(secret))
      assert.ok(!JSON.stringify(events).includes(secret))
      for(const file of await readdir(folder)) if(file.startsWith('free-code.sqlite'))
        assert.ok(!(await readFile(path.join(folder,file))).includes(secret))
    }
    await api.call({op:'apiDisconnect'})
    const count=calls.length
    await assert.rejects(chat(config,user))
    assert.equal(calls.length,count)
    assert.deepEqual(store.config().model,before.model)
    assert.deepEqual(store.config().routing,before.routing)
    for(const id of saved)await api.call({op:'apiRemove',id})
    assert.equal(api.state().remote.cloud,null)
  })

test('a filtered, refused or unsupported stream never completes a draft action or triggers retry',async t=>{
  let body
  mockHTTPS(t,()=>({body}))
  for(const choice of [{finish_reason:'refusal'},{finish_reason:'content_filter'},{finish_reason:'function_call'},
    {finish_reason:'tool_calls'},{finish_reason:'unexpected'},{delta:{refusal:'no'},finish_reason:'stop'},
    {delta:{tool_calls:[{}]},finish_reason:'stop'},{message:{function_call:{name:'bad'}}},
    {message:{content:['not plain text']},finish_reason:'stop'}]) {
    body=frame('{"tool":"files.create","args":{}}')+'data: '+JSON.stringify({choices:[choice]})+'\n\ndata: [DONE]\n\n'
    await assert.rejects(streamRemote(custom,{},()=>{}),e=>!e.apiStatus && e.name!=='TimeoutError')
  }
})

test('one completion may not merge content from different SSE identities or choices',async t=>{
  let body
  mockHTTPS(t,()=>({body}))
  const piece=(text,end=false,meta={},index=0)=>'data: '+JSON.stringify({id:'stable',model:'site/alpha',...meta,
    choices:[{index,delta:{content:text},finish_reason:end?'stop':null}]})+'\n\n'
  const run=()=>streamRemote(custom,{},()=>{})
  for(const [meta,index] of [[{id:'secret-'+key},0],[{model:'site/beta'},0],[{},1]]) {
    body=piece('A')+piece('B',true,meta,index)
    await assert.rejects(run(),error=>!String(error).includes(key) && !error.apiStatus)
  }
  body=piece('',false,{model:'openrouter/free'})+piece('A')+piece('B',true)
  assert.equal(await run(),'AB')
  body=piece('A',false,{id:undefined})+piece('B',true,{id:undefined,model:'other'})
  await assert.rejects(run())
})
