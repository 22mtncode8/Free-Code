import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {openStore} from '../src/store.mjs'
import {Telegram} from '../src/telegram.mjs'
import {relay} from '../telegram/server.mjs'
import {handleBot} from '../telegram/bot.mjs'

test('free Telegram buttons create a project and a named chat, then select that chat',async t=>{
  const home=await mkdtemp(join(tmpdir(),'fc-create-'))
  const store=await openStore(home)
  const agent=new Telegram({store})
  const sent=[]
  const call=async(method,args)=>{
    if(method==='editMessageText'||method==='sendMessage') sent.push(args)
    return {message_id:123}
  }
  const server=relay({file:':memory:',call,bot:handleBot})
  t.after(async()=>{
    agent.stop()
    await agent.job
    store.close()
    server.close()
    await rm(home,{recursive:true,force:true})
  })
  const chat={id:481,type:'private'},from={id:chat.id}
  let seq=0
  const message=text=>server.update({update_id:++seq,message:{chat,from,text,date:Math.floor(Date.now()/1000)}})
  const click=data=>server.update({update_id:++seq,callback_query:{data,id:'cb',from,message:{chat,message_id:123}}})
  const tick=async()=>{
    clearTimeout(agent.timer)
    await agent.poll(agent.controller.signal)
    await agent.job
  }
  agent.request=(_,route,input)=>server.request(route,input)
  const pairing=await agent.pair('https://example.org')
  server.bind(chat.id,pairing.code)
  await tick()
  await agent.confirm(chat.id,pairing.device)
  agent.access({project:store.projects()[0].id,create:true})
  await tick()
  await tick()
  await message('/start')
  assert.equal(server.act(chat.id).premium,false)
  const buttons=sent.at(-1).reply_markup.inline_keyboard.flat().map(b=>b.callback_data)
  assert.ok(buttons.includes('createProject') && buttons.includes('createChat'))
  await click('createProject')
  assert.match(sent.at(-1).text,/Введите название/)
  await message('Кофейня')
  await tick()
  await tick()
  const project=store.projects().find(p=>p.name==='Кофейня')
  assert.equal(dirname(project.root),join(store.home,'projects'))
  assert.equal(store.chats().filter(c=>c.project===project.id).length,1)
  assert.equal(server.act(chat.id).state.project,project.id)
  await click('createChat')
  await message('План на лето')
  await tick()
  await tick()
  const selected=store.chat(server.act(chat.id).state.chat)
  assert.equal(selected.name,'План на лето')
  assert.equal(selected.project,project.id)
  await click('createChat')
  await click('status')
  await message('/chat Проверки')
  await tick()
  await tick()
  assert.equal(store.chat(agent.chat).name,'Проверки')
  assert.equal(store.chats().filter(c=>c.project===project.id).length,3)
  const count=store.chats().length
  const run=value=>agent.execute({action:'createChat',value:JSON.stringify(value)},agent.controller.signal)
  await assert.rejects(run({project:'missing',name:'test'}))
  await assert.rejects(run({project:project.id,name:'   '}))
  await assert.rejects(run({project:project.id,name:'x'.repeat(101)}))
  assert.equal(store.chats().length,count)
})
