import { capturedScreen } from '../src/screen-capture.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore} from '../src/store.mjs'
import {API} from '../src/api.mjs'
import {relay} from '../telegram/server.mjs'
import {Telegram} from '../src/telegram.mjs'

test('a queued poll after disconnect exits without contacting the relay or scheduling again',async()=>{
  let requests=0
  const agent=new Telegram({store:{get:()=>null,set:()=>{}}},async()=>{requests++;return {}})
  agent.controller=new AbortController()
  const signal=agent.controller.signal
  agent.device={id:'test',token:'test',url:'https://example.org'}
  await agent.disconnect()
  assert.equal(requests,1)
  await agent.poll(signal)
  await agent.poll(new AbortController().signal)
  assert.equal(requests,1)
  assert.equal(agent.timer,undefined)
})

test('phone links once, selects a chat, receives one answer and disconnects',async t=>{
  const home=await mkdtemp(join(tmpdir(),'fc-phone-'))
  const store=await openStore(home,{model:{model:'demo'},projectContext:false})
  const api=new API(store,async()=> 'Ответ с компьютера')
  const agent=api.telegram
  const sent=[]
  const server=relay({file:':memory:',call:async(method,data)=>sent.push([method,data])})
  t.after(async()=>{
    agent.stop()
    await agent.job
    await api.previews.close()
    store.close()
    server.close()
    await rm(home,{recursive:true,force:true})
  })
  agent.request=(_,route,input)=>server.request(route,input)
  await assert.rejects(agent.pair('http://example.org'))
  const info=await agent.pair('https://example.org')
  assert.ok(server.bind(123,info.code))
  const tick=async()=>{
    clearTimeout(agent.timer)
    await agent.poll(agent.controller.signal)
    await agent.job
  }
  await tick()
  assert.equal(agent.status().linked,false)
  assert.equal(agent.status().owner,123)
  assert.deepEqual(server.act(123).state,{})
  await assert.rejects(agent.confirm(456,info.device))
  await assert.rejects(agent.confirm(123,'wrong'))
  await api.call({op:'telegramConfirm',owner:123,device:info.device})
  await tick()
  assert.ok(agent.status().linked)
  assert.equal(server.act(123).state.projects,undefined)
  await assert.rejects(api.call({op:'telegramAccess',owner:124,device:info.device,profile:{}}))
  await api.call({op:'telegramAccess',owner:123,device:info.device,
    profile:{project:store.projects()[0].id,tasks:true,settings:true,screenshots:true}})
  await tick()
  await tick()
  assert.ok(!JSON.stringify(agent.status()).includes(agent.device.token))
  const state=server.act(123).state
  assert.ok(state.projects[0].name)
  assert.ok(!state.projects[0].root)
  assert.ok(state.efforts.includes('high'))
  server.act(123,'effort','high')
  await tick()
  await tick()
  assert.equal(store.config().effort,'high')
  const sendCommand=async(action,value)=>{
    server.act(123,action,value)
    clearTimeout(agent.timer)
    await agent.poll(agent.controller.signal)
  }
  const approve=async name=>{
    for(let i=0;i<200 && agent.busy && !agent.status().events.length;i++)
      await new Promise(resolve=>setTimeout(resolve,10))
    const [event]=agent.status().events
    assert.equal(event?.call.tool,name)
    assert.equal(event.owner,123)
    await api.call({op:'decide',id:event.id,allow:true})
  }
  await sendCommand('task','Сколько будет два плюс два?')
  await approve('telegram.send')
  await agent.job
  await tick()
  await tick()
  assert.equal(sent.length,1)
  assert.equal(sent[0][1].text,'Ответ с компьютера')
  store.set('installed',[...store.get('installed'),'desktop'])
  // Keep the real approval path but never start a native desktop session in this fixture.
  let replaceCapture=false
  const capture=async ({output},ctx)=>{
    const {writeFile}=await import('node:fs/promises')
    const bytes=Buffer.from('89504e470d0a1a0a','hex')
    await writeFile(await ctx.output(output),replaceCapture?Buffer.concat([bytes,Buffer.from('changed')]):bytes,{flag:'wx'})
    return capturedScreen({imagePath:output},bytes)
  }
  api.agent.catalog=api.agent.catalog.map(plugin=>plugin.id!=='desktop'?plugin:{...plugin,
    tools:plugin.tools.map(tool=>tool.name==='desktop.screenshot'?{...tool,guard:false,run:capture}:tool)})
  await sendCommand('screenshot')
  await approve('desktop.screenshot')
  await approve('telegram.send')
  await agent.job
  await tick()
  assert.equal(sent.length,2)
  assert.equal(sent[1][0],'sendPhoto')
  assert.equal(sent[1][1].get('photo').type,'image/png')
  replaceCapture=true
  await sendCommand('screenshot')
  await approve('desktop.screenshot')
  await agent.job
  await tick()
  assert.equal(sent.filter(([method])=>method==='sendPhoto').length,1)
  assert.equal(agent.status().events.length,0)
  await agent.disconnect()
  assert.equal(server.act(123).devices.length,0)
})
