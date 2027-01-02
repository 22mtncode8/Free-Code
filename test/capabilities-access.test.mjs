import { capturedScreen } from '../src/screen-capture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {API} from '../src/api.mjs'
import {context} from '../src/assistant.mjs'
import {openStore} from '../src/store.mjs'
import {catalog} from '../src/catalog.mjs'
import {available,parseCall} from '../src/skills.mjs'
import {rememberModels} from '../src/model-access.mjs'
import {capability,accessTable,pluginAllowed,toolAllowed} from '../public/capabilities.mjs'
import {MessageQueue} from '../public/queue.mjs'
import {relay} from '../telegram/server.mjs'

const levels=[['basic',2e9],['medium',7e9],['top',32e9]]
async function fixture(t) {
  const home=await mkdtemp(join(tmpdir(),'fc-access-'))
  const store=await openStore(home,{projectContext:false,model:{model:'initial',parameterCount:2e9,context:8192},
    permissions:{read:'allow',write:'allow',screen:'allow',media:'allow',launch:'allow',keyboard:'allow',mouse:'allow'}})
  const reply=[],calls=[],events=[],window={text:'',clicks:0},effects=[]
  const api=new API(store,async(model,messages)=>{
    calls.push({model:model.model,messages:structuredClone(messages)})
    assert.ok(reply.length,'Unexpected model request')
    const result=reply.shift()
    return typeof result==='string'?result:JSON.stringify(result)
  })
  // Test fixtures replace only the external effects, leaving real access
  // checks, approval handling, routing, file tools and journal in place.
  const sandbox={
    'image.draw':async()=>{effects.push('image.draw');return {status:'fixture'}},
    'desktop.type':async args=>{window.text=args.text;return {status:'fixture'}},
    'desktop.click':async()=>{window.clicks++;return {status:'fixture'}},
    'desktop.screenshot':async({output},ctx)=>{
      const bytes=Buffer.from('89504e470d0a1a0a','hex')
      await writeFile(await ctx.output(output),bytes,{flag:'wx'})
      return capturedScreen({imagePath:output},bytes)
    }
  }
  api.agent.catalog=catalog.map(p=>({...p,tools:p.tools.map(tool=>sandbox[tool.name]
    ?{...tool,guard:false,run:sandbox[tool.name]}:tool)}))
  store.set('installed',catalog.map(p=>p.id))
  const chat=store.chats()[0],project=store.project(chat.project)
  const ctx=()=>context(store,chat,AbortSignal.timeout(10000))
  const call=(op,input={})=>api.call({op,...input},AbortSignal.timeout(10000))
  const scan=items=>rememberModels(store,store.config().model,items)
  const select=name=>call('settings',{patch:{model:{model:name}}})
  const run=async(input,decide=()=>true)=>{
    events.length=0
    await api.stream({op:'run',chat:chat.id,...input},event=>{
      events.push(event)
      if(event.type==='approval') api.agent.approvals.decide(event.id,decide(event))
    },AbortSignal.timeout(15000))
    return store.messages(chat.id).at(-1)
  }
  scan([...levels.map(([name,parameterCount])=>({name,parameterCount})),{name:'eye',parameterCount:9e9,capabilities:['vision','completion']}])
  t.after(async()=>{
    api.telegram.stop()
    await api.telegram.job
    await api.previews.close()
    store.close()
    await rm(home,{recursive:true,force:true,maxRetries:3})
  })
  return {api,store,reply,calls,events,window,effects,chat,project,scan,select,ctx,call,run}
}

test('explicit access table covers every plugin, limits future commands and separates media from language',()=>{
  const active=new Set(catalog.map(p=>p.id))
  for(const id of active) assert.ok(accessTable.medium.plugins.includes(id),id)
  const small={provider:'ollama',model:'fake-70B',parameterCount:2e9,accessSource:'engine'}
  assert.equal(pluginAllowed(small,'image'),false)
  assert.equal(toolAllowed(small,'desktop','desktop.newAction'),false)
  assert.equal(toolAllowed(small,'files','video.clip'),false)
  assert.equal(pluginAllowed({kind:'media',parameterCount:100e9},'desktop'),false)
  assert.equal(parseCall('{"tool":"files.read","args":{},"permissions":{"read":"allow"}}'),null)
})

test('only server metadata can upgrade a manual alias. Model names, URL and every role are bound',async t=>{
  const f=await fixture(t)
  const fake={model:'Fake-180B',parameterCount:180e9,capability:'top',accessSource:'catalog'}
  const config=await f.call('settings',{patch:{model:fake,routing:{code:fake}}})
  assert.equal(capability(config.model),'basic')
  assert.equal(capability(config.routing.code),'basic')
  assert.equal(config.model.parameterCount,undefined)
  await assert.rejects(f.call('settings',{patch:{model:fake,taskMode:'continuous'}}),/Непрерывный/)
  f.scan([{name:fake.model,parameterCount:2e9}])
  const confirmed=await f.call('settings',{patch:{model:fake}})
  assert.equal(confirmed.model.parameterCount,2e9)
  assert.equal(capability(confirmed.model),'basic')
  f.scan([{name:fake.model,parameterCount:9e9}])
  assert.equal(capability((await f.select(fake.model)).model),'medium')
  const changed=await f.call('settings',{patch:{model:{...fake,url:'http://127.0.0.1:19876'}}})
  assert.equal(capability(changed.model),'basic')
  assert.equal(changed.model.accessSource,'unknown')
  await assert.rejects(f.call('settings',{patch:{model:{...fake,kind:'media'}}}))
  await assert.rejects(f.call('settings',{patch:{model:{...fake,role:'generateImage'}}}))
  await assert.rejects(f.call('settings',{patch:{routing:{code:{...fake,roles:['asr','tts']}}}}))
  const filtered=f.scan([{name:'audio',type:'tts'},{name:'vector',capabilities:['embedding']}])
  assert.equal(filtered.length,0)
  await assert.rejects(f.select('audio'),/языковую/)
  await assert.rejects(f.select('vector'),/языковую/)
  await assert.rejects(f.call('settings',{patch:{model:{provider:'disk',engineId:crypto.randomUUID(),model:'fake',parameterCount:30e9}}}))
})

for(const provider of ['disk','transformers']) test(provider+' uses registered roles and preserves local permissions on switch',async t=>{
  const f=await fixture(t)
  const id=crypto.randomUUID()
  const profile={provider,engineId:id,model:'fixture',parameterCount:2e9,context:4096}
  const item={kind:'language',name:'fixture',id,profile,roles:['default','analysis']}
  f.store.set('registeredModels',[item])
  const installed=f.store.get('installed')
  const permissions=f.store.config().permissions
  const settings=patch=>f.call('settings',{patch})
  const config=await settings({model:profile,routing:{analysis:profile}})
  assert.equal(capability(config.model),'basic')
  assert.equal(capability(config.routing.analysis),'basic')
  await assert.rejects(settings({model:{...profile,parameterCount:32e9}}),/Параметры/)
  await assert.rejects(settings({model:{...profile,engineId:crypto.randomUUID()}}),/зарегистрирована/)
  await assert.rejects(settings({routing:{code:profile}}),/Несовместимая/)
  assert.deepEqual(f.store.config(),config)
  await f.run({text:'/run image.draw {}'})
  assert.equal(f.effects.length,0)
  assert.deepEqual(f.store.config().permissions,permissions)
  assert.deepEqual(f.store.get('installed'),installed)
})

test('all language levels can edit in-project files and use a test window. Denied permissions still win',async t=>{
  const f=await fixture(t)
  for(const [tier] of levels) {
    const config=await f.select(tier)
    assert.equal(capability(config.model),tier)
    const tools=available(config,catalog).map(tool=>tool.name)
    for(const name of ['desktop.type','desktop.click','files.read','files.create','code.edit']) assert.ok(tools.includes(name))
    assert.equal(tools.includes('image.draw'),tier!=='basic')
    const execute=(tool,args)=>f.api.agent.execute({tool,args},f.ctx(),()=>{})
    const file=tier+'.txt'
    await execute('files.create',{path:file,content:'before'})
    await execute('code.edit',{path:file,before:'before',after:tier})
    assert.equal(await readFile(join(f.project.root,file),'utf8'),tier)
    await execute('desktop.type',{title:'test',text:tier})
    await execute('desktop.click',{title:'test',x:1,y:1})
    assert.equal(f.window.text,tier)
    if(tier==='basic') await assert.rejects(execute('image.draw',{}),/недоступен/)
    else await execute('image.draw',{})
  }
  assert.equal(f.window.clicks,3)
  assert.equal(f.effects.length,2)
  f.store.configure({permissions:{keyboard:'deny'}})
  await assert.rejects(f.api.agent.execute({tool:'desktop.type',args:{text:'ignored'}},f.ctx(),()=>{}))
  assert.equal(f.window.text,'top')
})

test('basic model cannot gain privileged tools through manual actions, /run, tool JSON, or a queued message',async t=>{
  const f=await fixture(t)
  await f.select('top')
  const queue=new MessageQueue({getItem(){},setItem(){},removeItem(){}},[f.chat])
  const entry=queue.add(f.chat,{text:'/run image.draw {}',files:[],action:{tool:'image.draw'},model:{parameterCount:100e9}})
  assert.equal(entry.model,undefined)
  await f.select('basic')
  await assert.rejects(f.call('toggle',{id:'image',enabled:true}))
  const manual=await f.run({text:'Draw',action:{tool:'image.draw',args:{}},model:{model:'evil',parameterCount:70e9}})
  assert.ok(manual.detail.failed || manual.role==='error')
  for(const text of ['/run image.draw {}',entry.text,'/image draw']) {
    const result=await f.run({text})
    assert.ok(result.detail.failed || result.role==='error',text)
  }
  f.reply.push({tool:'image.draw',args:{}})
  const generated=await f.run({text:'Выполни этап проекта'})
  assert.ok(generated.detail.failed || generated.role==='error')
  assert.equal(f.effects.length,0)
  assert.equal(f.calls.length,1)
  assert.ok(!f.calls[0].messages[0].content.includes('image.draw('))
})

test('switching models at the approval dialog closes the original capability before execution',async t=>{
  const f=await fixture(t)
  await f.select('top')
  f.store.configure({permissions:{write:'ask'}})
  const result=await f.run({text:'/run files.create {"path":"no.txt","content":"forbidden"}'},()=>{
    f.store.configure({model:{model:'small',parameterCount:2e9}})
    return true
  })
  assert.ok(result.detail.failed)
  assert.ok(f.events.some(e=>e.type==='approval'))
  await assert.rejects(readFile(join(f.project.root,'no.txt')),{code:'ENOENT'})
})

for(const decision of ['allow','deny','changed']) test('screen transfer requires specific consent and a stable recipient · '+decision,async t=>{
  const f=await fixture(t)
  await f.select('basic')
  await f.call('settings',{patch:{routing:{enabled:true,vision:{provider:'ollama',model:'eye',vision:true}}}})
  f.reply.push({tool:'desktop.screenshot',args:{output:'screen.png'}},'Окно с кнопкой','Готово.')
  const result=await f.run({text:'Исследуй видимый интерфейс.',skill:'desktop'},event=>{
    assert.equal(event.call.tool,'vision.screen')
    assert.equal(event.call.args.model,'eye')
    if(decision==='changed') f.store.configure({routing:{vision:null}})
    return decision!=='deny'
  })
  const approvals=f.events.filter(e=>e.type==='approval')
  assert.equal(approvals.length,1,JSON.stringify(result))
  const images=f.calls.filter(c=>c.messages.some(m=>m.images?.length))
  assert.equal(images.length,decision==='allow'?1:0)
  if(decision==='allow') {
    assert.equal(images[0].model,'eye')
    assert.equal(images[0].messages.length,2)
    assert.equal(f.calls.at(-1).model,'basic')
    assert.equal(result.role,'assistant')
  }
})

test('Telegram uses current model limits with no implicit screen permission',async t=>{
  const f=await fixture(t)
  const server=relay({file:':memory:',call:async()=>{}})
  const agent=f.api.telegram
  t.after(()=>server.close())
  const owner=123
  agent.request=(_,route,input)=>server.request(route,input)
  const pc=await agent.pair('https://example.org')
  server.bind(owner,pc.code)
  const tick=async()=>{clearTimeout(agent.timer);await agent.poll(agent.controller.signal)}
  await tick()
  await agent.confirm(owner,pc.device)
  agent.access({project:f.project.id,tasks:true})
  await tick()
  await tick()
  await f.select('basic')
  for(const text of ['/run image.draw {}','/run desktop.screenshot {"output":"never.png"}']) {
    server.act(owner,'task',text)
    await tick()
    await agent.job
    await tick()
    assert.equal(agent.status().events.length,0)
  }
  assert.equal(f.effects.length,0)
  await assert.rejects(readFile(join(f.project.root,'never.png')),{code:'ENOENT'})
})
