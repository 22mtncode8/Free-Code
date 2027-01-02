import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile,writeFile,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore} from '../src/store.mjs'
import {API} from '../src/api.mjs'
import {Telegram} from '../src/telegram.mjs'
import {consume,profile,phoneRequiresApproval} from '../src/telegram-policy.mjs'
import {relay} from '../telegram/server.mjs'
import worker from '../telegram/worker.mjs'
import {handleBot} from '../telegram/bot.mjs'

const temp=()=>mkdtemp(join(tmpdir(),'fc-phone-test-'))
const cleanup=home=>rm(home,{recursive:true,force:true,maxRetries:3})
const owner=822
const state=()=>({owner,session:crypto.randomUUID()})
const url='https://example.org'
const idle=()=>new Promise(resolve=>setImmediate(resolve))

test('only a private numeric sender can redeem one code, stale messages and expired codes fail',async t=>{
  let now=Date.now()
  const server=relay({file:':memory:',now:()=>now,call:async()=>{},bot:handleBot})
  t.after(()=>server.close())
  const pc=server.pair({name:'Test'})
  const msg={from:{id:owner},chat:{id:owner,type:'private'},date:Math.floor(now/1000),text:pc.code}
  let seq=0
  for(const diff of [{chat:{id:owner,type:'group'}},{chat:{id:owner+1,type:'private'}},
    {from:{id:String(owner)}},{date:msg.date-100},{date:msg.date+30}]) {
    await server.update({update_id:++seq,message:{...msg,...diff}})
    assert.equal((await server.poll(pc)).linked,false)
  }
  assert.throws(()=>server.bind(String(owner),pc.code))
  await server.update({update_id:++seq,message:msg})
  assert.equal((await server.poll(pc)).owner,owner)
  assert.throws(()=>server.bind(owner+1,pc.code))
  await assert.rejects(server.poll({...pc,state:{...state(),owner:owner+1}}))
  assert.throws(()=>server.act(owner,'task','before PC consent'))
  const extra=server.pair({name:'Extra'})
  now=extra.expires
  assert.throws(()=>server.bind(owner+1,extra.code))
  await assert.rejects(server.poll(extra))
})

test('SQLite rate limit and accepted Telegram update survive a relay restart',async t=>{
  const home=await temp()
  const file=join(home,'relay.sqlite')
  const start=()=>relay({file,bot:handleBot,call:async()=>({message_id:7})})
  let server=start()
  t.after(()=>{server.close();return cleanup(home)})
  const pc=server.pair({name:'Test'})
  for(let i=0;i<5;i++) assert.throws(()=>server.bind(owner+1,'0000000000'))
  server.close()
  server=start()
  assert.throws(()=>server.bind(owner+1,pc.code),/пять минут/)
  server.bind(owner,pc.code)
  const poll=()=>server.poll(pc)
  pc.state=state()
  await poll()
  const update={update_id:15,message:{from:{id:owner},chat:{id:owner,type:'private'},date:Math.floor(Date.now()/1000),text:'local fixture'}}
  await server.update(update)
  assert.equal((await poll()).command.value,'local fixture')
  server.close()
  server=start()
  await poll()
  await server.update(update)
  assert.equal((await poll()).command,undefined)
  await server.poll(pc,true)
  await assert.rejects(poll())
})

test('a command is bound to the owner, device, session and TTL and cannot run twice across restart',async t=>{
  const home=await temp()
  let store=await openStore(home)
  t.after(()=>{store.close();return cleanup(home)})
  const device={id:'pc',...state()}
  const now=Date.now()
  const command={...device,id:crypto.randomUUID(),device:device.id,action:'task',value:'private text',created:now,expires:now+90000}
  const submit=diff=>consume(store,device,{...command,...diff},now)
  for(const diff of [{owner:821},{owner:String(owner)},{device:'other'},{session:'old'},{created:now-95000,expires:now-5000},
    {created:now+11000},{expires:now+90001},{action:'access'},{value:{}}]) assert.equal(submit(diff),false)
  assert.ok(submit({}))
  assert.ok(submit({id:crypto.randomUUID()}))
  store.close()
  store=await openStore(home)
  assert.equal(submit({}),false)
  assert.ok(!JSON.stringify(store.get('telegramSeen')).includes(command.value))
})

test('old credentials never connect, old relay gets no project metadata or commands',async t=>{
  const home=await temp()
  const store=await openStore(home)
  store.set('telegram',{id:'pc',token:'old-plaintext',url})
  const requests=[]
  const agent=new Telegram({store},async(_,route,input)=>{
    requests.push({route,input})
    return route==='/pair'?{id:'pc',token:'fixture',code:'1234567890',expires:Date.now()+300000}:
      {linked:true,command:{id:'old',action:'effort',value:'high'}}
  })
  t.after(()=>{agent.stop();store.close();return cleanup(home)})
  assert.equal(store.get('telegram'),null)
  assert.equal(requests.length,0)
  for(const value of ['http://example.org','https://user:pass@example.org','https://example.org/path','https://example.org/?key=abc'])
    await assert.rejects(agent.pair(value))
  await agent.pair(url)
  await idle()
  assert.equal(agent.status().linked,false)
  assert.match(agent.status().error,/обновите сервер/)
  assert.deepEqual(requests[1].input.state,{})
  assert.equal(requests.length,2)
  assert.equal(agent.job,undefined)
})

test('default profile shares no projects. Other chats and outside paths stay unavailable',async t=>{
  const home=await temp()
  const store=await openStore(home,{model:{model:'demo'},projectContext:false,permissions:{read:'allow'}})
  const api=new API(store,async()=>assert.fail('explicit tools need no model'))
  const agent=api.telegram
  t.after(async()=>{agent.stop();await api.previews.close();store.close();await cleanup(home)})
  const project=store.projects()[0]
  const other=await store.createProject('Non-shared')
  const otherChat=store.chats().find(c=>c.project===other.id)
  const token='local-fixture'
  agent.request=async()=>({protocol:2,owner,device:'pc',linked:true})
  agent.start({id:'pc',url,token,access:profile(store),...state()})
  await idle()
  assert.equal((await agent.state()).projects,undefined)
  const run=(action,value)=>agent.execute({action,value},agent.controller.signal)
  for(const action of ['task','chat','project','screenshot','createProject','model','effort'])
    await assert.rejects(run(action,'ignored'))
  agent.access({project:project.id,tasks:true,create:true})
  const shared=await agent.state()
  assert.deepEqual(shared.projects,[{id:project.id,name:project.name}])
  assert.ok(!JSON.stringify(shared).includes(other.name))
  await assert.rejects(run('chat',otherChat.id))
  await assert.rejects(run('project',other.id))
  await assert.rejects(run('createChat',JSON.stringify({name:'outside',project:other.id})))
  await assert.rejects(run('screenshot',''))
  await assert.rejects(run('effort','high'))
  await writeFile(join(other.root,'example.txt'),'other project content')
  const result=await run('task','/run files.read '+JSON.stringify({path:'../'+other.id+'/example.txt'}))
  assert.ok(!JSON.stringify(result).includes('other project content'))
  const last=store.messages(agent.chat).at(-1)
  assert.ok(last.detail.failed)
  assert.ok(!last.content.includes('other project content'))
})

test('global allow cannot bypass a PC approval, revoking the profile aborts the queued write and result transfer',async t=>{
  const home=await temp()
  const store=await openStore(home,{model:{model:'demo'},projectContext:false,permissions:{read:'allow',write:'allow'}})
  const api=new API(store,async()=> 'sensitive reply')
  const agent=api.telegram
  const project=store.projects()[0]
  const server=relay({file:':memory:',call:async()=>assert.fail('no data should leave PC')})
  t.after(async()=>{agent.stop();await agent.job;await api.previews.close();server.close();store.close();await cleanup(home)})
  agent.request=(_,route,input)=>server.request(route,input)
  const pair=await agent.pair(url)
  server.bind(owner,pair.code)
  const tick=async()=>{clearTimeout(agent.timer);await agent.poll(agent.controller.signal)}
  await tick()
  await agent.confirm(owner,pair.device)
  const token=agent.device.token
  assert.ok(!JSON.stringify(store.get('telegram')).includes(token))
  if(agent.status().persistent) {
    const file=(await readdir(home)).find(f=>f.endsWith('.dpapi'))
    assert.ok(file)
    assert.ok(!(await readFile(join(home,file),'utf8')).includes(token))
  }
  const enqueue=async(text,tool)=>{
    agent.access({project:project.id,tasks:true})
    await tick()
    await tick()
    server.act(owner,'task',text)
    await tick()
    for(let i=0;i<200 && agent.busy && !agent.status().events.length;i++) await new Promise(resolve=>setTimeout(resolve,10))
    const [event]=agent.status().events
    assert.equal(event?.call.tool,tool)
    return event
  }
  const write=await enqueue('/run files.create {"path":"local.txt","content":"private content"}','files.create')
  agent.access({})
  await agent.job
  assert.throws(()=>api.agent.approvals.decide(write.id,true))
  await assert.rejects(readFile(join(project.root,'local.txt')),{code:'ENOENT'})
  assert.equal(agent.status().events.length,0)
  const queued=await enqueue('a private question','telegram.send')
  api.agent.approvals.decide(queued.id,true)
  await agent.job
  assert.equal(agent.result.text,'sensitive reply')
  store.configure({permissions:{read:'deny'}})
  const request=agent.request
  let outgoing
  agent.request=(url,route,input)=>{
    outgoing=input.result
    return request(url,route,input)
  }
  await tick()
  assert.ok(!JSON.stringify(outgoing||{}).includes('sensitive reply'))
  assert.equal(agent.result,null)
  store.configure({permissions:{read:'allow'}})
  const changed=await enqueue('a private question','telegram.send')
  store.configure({model:{model:'second'}})
  api.agent.approvals.decide(changed.id,true)
  await agent.job
  assert.ok(!JSON.stringify(agent.result).includes('sensitive reply'))
  const release=await enqueue('a private question','telegram.send')
  assert.equal(release.call.args.text,'sensitive reply')
  await agent.disconnect()
  await agent.job
  assert.throws(()=>api.agent.approvals.decide(release.id,true))
  assert.equal(agent.result,null)
  assert.equal(server.act(owner).devices.length,0)
  assert.ok(!(await readdir(home)).some(f=>f.endsWith('.dpapi')))
  const audit=JSON.stringify(store.get('telegramAudit'))
  for(const value of [token,'private content','a private question','sensitive reply','local.txt']) assert.ok(!audit.includes(value))
  for(const scope of ['shell','remove','screen','web','write','launch','mouse','keyboard','future'])
    assert.ok(phoneRequiresApproval([scope]))
})

test('phone model switch confirms a single catalog copy on PC and preserves a newer local selection',async t=>{
  const home=await temp()
  const store=await openStore(home,{model:{model:'demo'},projectContext:false})
  const api=new API(store,async()=>assert.fail('never invoke an engine'))
  const agent=api.telegram
  t.after(async()=>{agent.stop();await api.previews.close();store.close();await cleanup(home)})
  const project=store.projects()[0]
  agent.request=async()=>({protocol:2,owner,device:'pc',linked:true})
  const access=profile(store,{project:project.id,settings:true})
  agent.start({id:'pc',url,token:'fixture',access,...state()})
  await idle()
  agent.chat=store.chats()[0].id
  const model={id:'demo',name:'Test model',folderId:crypto.randomUUID()}
  agent.models=[model]
  const calls=[]
  api.stream=async input=>calls.push(input)
  const switchModel=()=>agent.execute({action:'model',value:model.id},agent.controller.signal)
  const approve=()=>{
    const [event]=agent.status().events
    assert.equal(event.call.tool,'telegram.model')
    assert.equal(event.call.args.model,model.name)
    assert.equal(event.remote,true)
    api.agent.approvals.decide(event.id,true)
  }
  const stale=switchModel()
  store.configure({model:{model:'selected locally'}})
  approve()
  await assert.rejects(stale,/изменилась/)
  assert.equal(calls.length,0)
  assert.equal(store.config().model.model,'selected locally')
  const valid=switchModel()
  approve()
  await valid
  assert.deepEqual(calls,[{op:'activateLocal',id:model.id,folderId:model.folderId}])
  agent.models=[model]
  const revoked=switchModel()
  agent.stop()
  await assert.rejects(revoked)
  assert.equal(calls.length,1)
})

test('webhook rejects insecure transport and a missing or incorrect secret before DB handling',async()=>{
  for(const [protocol,key] of [['http','demo'],['https',''],['https','wrong']]) {
    const req=new Request(protocol+'://example.org/telegram',{method:'POST',headers:{'content-type':'application/json',
      'X-Telegram-Bot-Api-Secret-Token':key},body:'{}'})
    const response=await worker.fetch(req,{BOT_TOKEN:'fixture',WEBHOOK_SECRET:'demo'})
    assert.equal(response.status,403)
  }
})

test('DPAPI restoration or memory-only fallback cannot replay queued commands after restart',async t=>{
  const home=await temp()
  const store=await openStore(home)
  const server=relay({file:':memory:',call:async()=>{}})
  const history=[]
  const request=(_,route,input)=>{
    if(route==='/poll') history.push(input.state)
    return server.request(route,input)
  }
  let agent=new Telegram({store},request)
  t.after(async()=>{agent.stop();server.close();store.close();await cleanup(home)})
  const pair=await agent.pair(url)
  server.bind(owner,pair.code)
  const tick=async()=>{clearTimeout(agent.timer);await agent.poll(agent.controller.signal)}
  await tick()
  const linked=await agent.confirm(owner,pair.device)
  if(!linked.persistent) assert.equal(store.get('telegram'),null)
  agent.access({project:store.projects()[0].id,settings:true})
  await tick()
  await tick()
  server.act(owner,'effort','low')
  const former=agent.device.session
  agent.stop()
  history.length=0
  agent=new Telegram({store},request)
  await agent.ready
  await idle()
  if(!linked.persistent) {
    t.diagnostic('DPAPI unavailable. Verified in-memory session without a saved credential.')
    assert.equal(history.length,0)
    assert.equal(agent.status().linked,false)
    assert.equal(agent.job,undefined)
    assert.ok(!(await readdir(home)).some(f=>f.endsWith('.dpapi')))
    return
  }
  t.diagnostic('Windows DPAPI protected and restored the test credential.')
  assert.deepEqual(history[0],{})
  assert.equal(agent.status().owner,owner)
  assert.notEqual(agent.device.session,former)
  await tick()
  await tick()
  assert.equal(agent.job,undefined)
  assert.equal(server.act(owner).state.session,agent.device.session)
  await agent.disconnect()
})
