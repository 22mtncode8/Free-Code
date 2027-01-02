import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore} from '../src/store.mjs'
import {API} from '../src/api.mjs'

test('Telegram installation opens an independent guide and disconnects on removal',async t=>{
  const home=await mkdtemp(join(tmpdir(),'fc-phone-plugin-'))
  const store=await openStore(home)
  const api=new API(store,async()=>assert.fail('guide must work offline'))
  t.after(async()=>{
    api.telegram.stop()
    await api.previews.close()
    store.close()
    await rm(home,{recursive:true,force:true})
  })
  const before=store.chats()[0]
  const signal=AbortSignal.timeout(6000)
  const events=[]
  await api.stream({op:'install',id:'telegram'},e=>events.push(e),signal)
  assert.ok(events.at(-1).installed.includes('telegram'))
  const chat=await api.call({op:'telegramGuide',project:before.project},signal)
  assert.notEqual(chat,before.id)
  const notes=store.messages(chat)
  assert.deepEqual(notes.map(m=>m.role),['user','assistant'])
  assert.match(notes[1].content,/@freecodemanagerbot/)
  assert.equal(notes[1].detail.telegramGuide,true)
  assert.equal(store.messages(before.id).length,0)
  api.telegram.request=async(_,endpoint)=>endpoint==='/pair'
    ? {code:'1234567890',expires:Date.now()+300000,id:'pc',token:'test'}:{linked:false}
  const link=await api.call({op:'telegramPair',url:'https://example.org'},signal)
  assert.equal(link.code,'1234567890')
  await api.call({op:'toggle',id:'telegram',enabled:false},signal)
  assert.equal(api.telegram.status().url,undefined)
  await assert.rejects(api.call({op:'telegramPair',url:'https://example.org'},signal))
})
