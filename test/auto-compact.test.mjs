import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { compressHistory, promptBudget, trimContext } from '../src/auto-compact.mjs'
import { openStore } from '../src/store.mjs'
import { API } from '../src/api.mjs'

test('automatic compaction keeps original intent, recent details and relevant constraints while excluding private output',()=>{
  const question='Продолжи price.mjs и проверь доставку'
  const previous=[{role:'user',content:'Калькулятор для магазина.'},
    {role:'user',content:'В price.mjs нельзя менять интерфейс, сохрани скидки.'},
    {role:'tool',detail:{tool:'desktop.type'},content:'PRIVATE'},
    {role:'user',detail:{manual:true},content:'PRIVATE'},
    {role:'assistant',detail:{stopped:true},content:'PRIVATE'},
    {role:'user',content:'api_key=TESTSECRET'},
    ...Array.from({length:20},(_,i)=>({role:'assistant',content:'Длинное рассуждение '+i+' '+'.'.repeat(320)})),
    {role:'user',content:'Последняя цена 200 рублей.'}]
  const c=compressHistory({previous,context:4096,question,includeTool:()=>false})
  assert.equal(c.compacted,true)
  const text=c.messages.map(m=>m.content).join('\n')
  for(const s of ['Калькулятор','сохрани скидки','200 рублей']) assert.ok(text.includes(s),s)
  assert.doesNotMatch(text,/PRIVATE|TESTSECRET/)
  const prompt=[{role:'system',content:'rules'},...c.messages,{role:'user',content:question}]
  const trimmed=trimContext([...prompt,{role:'assistant',content:'very long'.repeat(900)},
    {role:'user',content:'Original task: '+question+'\nTool output: '+'x'.repeat(3500)}],4096,c.summary)
  assert.match(trimmed[1].content,/Калькулятор/)
  assert.match(trimmed.at(-1).content,/Продолжи price/)
  assert.ok(trimmed.reduce((s,m)=>s+m.content.length,0)<=promptBudget(4096))
})

test('old instructions survive the 40-message boundary and restart without changing the saved transcript or mixing chats',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'fc-context-'))
  let store=await openStore(dir,{model:{model:'fixture:9b',context:4096},mode:'chat',responseLanguage:'ru'})
  t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true,maxRetries:3})})
  const chat=store.chats()[0].id
  const another=store.createChat(store.projects()[0].id)
  store.add(another.id,'user','OTHER_CHAT')
  store.add(chat,'user','Проект «Янтарь». Не менять формат JSON.')
  for(let n=0;n<65;n++) {
    store.add(chat,'user','Сообщение '+n)
    store.add(chat,'assistant','Обсуждаем новый макет проекта.')
  }
  store.close()
  store=await openStore(dir)
  let request
  const api=new API(store,async(_,messages)=>{request=messages;return 'Готово.'})
  await api.stream({op:'run',chat,text:'Вспомни название проекта и последнее сообщение'},()=>{},AbortSignal.timeout(10000))
  assert.ok(request)
  const text=JSON.stringify(request)
  assert.match(text,/Янтарь/)
  assert.match(text,/Сообщение 64/)
  assert.doesNotMatch(text,/OTHER_CHAT/)
  assert.equal(store.messages(chat,160).length,133)
  assert.equal(store.messages(chat,1)[0].detail.route.compacted,true)
  assert.equal(store.messages(chat,1)[0].detail.route.context,4096)
})

test('a short chat stays verbatim and background data never truncates the latest task',()=>{
  const previous=[{role:'user',content:'Тип проекта?'},{role:'assistant',content:'Веб-приложение.'}]
  const compressed=compressHistory({previous,context:8192,question:'Далее',includeTool:()=>false})
  assert.deepEqual(compressed,{messages:previous,compacted:false})
})
