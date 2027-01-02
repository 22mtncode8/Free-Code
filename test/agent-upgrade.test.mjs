import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { openStore } from '../src/store.mjs'
import { creationRequest, codeInReply } from '../src/shortcuts.mjs'
import { siteEditRequest } from '../src/routing/site.mjs'

async function scenario(t,generate,seed={}) {
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-upgrade-'))
  const store=await openStore(home,{model:{model:'coder-7b',context:4096},...seed})
  const agent=new Assistant(store,catalog,generate)
  const chat=store.chats()[0].id
  const root=store.projects()[0].root
  const events=[]
  const run=async (text,extra={})=>{
    await agent.run({chat,plain:true,text,...extra},event=>{
      events.push(event)
      if (event.type==='approval') agent.approvals.decide(event.id,true)
    },AbortSignal.timeout(6000))
    return store.messages(chat).at(-1)
  }
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true})})
  return {run,store,root,events,agent}
}

test('fresh pages cannot squelch a creation request by targeting the only HTML file in a project',async t=>{
  for (const q of ['Сделай красивый сайт ресторана','Сделай адаптивный лендинг для кафе','Сделай одностраничный сайт мексиканского ресторана','Сделай сайт со светлым фоном',
    'Сделай современный сайт-портфолио веб-дизайнера','Сделай крутой сайт кофейни','Сделай стильный лендинг',
    'Теперь сделай новый сайт кофейни','Теперь, сделай мне классный сайт ресторана','Сделай красочный сайт для ресторана',
    'Сделай уютную страницу для пекарни','Сделай сайт с тёмным фоном','Сделай сайт итальянской пиццерии',
    'Сделай сайт мексиканской кухни','Now build a new coffee shop website',
    'Сделай главную страницу для студии','Build a single-page Mexican restaurant website with a menu, prices and descriptions',
    'Create a portfolio website for a web designer','Create a modern website for a coffee shop']) {
    assert.equal(creationRequest(q)?.standalone,true,q)
    assert.equal(siteEditRequest(q,[]),false,q)
  }
  for(const q of ['Сделай сайт адаптивным','Сделай сайт красивее','Сделай этот сайт светлее','Улучши сайт кафе','Сделай сайт удобнее','Сделай страницу длиннее','Сделай главную страницу темнее',
    'Сделай сайт тёмным','Сделай сайт более современным','Теперь сделай страницу светлой','Сделай текущий сайт адаптивным',
    'Сделай мой сайт тёмным','Сделай сайт ресторана ярче','Сделай фон сайта тёмным','Сделай существующий сайт светлым']) {
    assert.equal(siteEditRequest(q,[]),true,q)
    assert.equal(creationRequest(q),null,q)
  }
  const {root,run}=await scenario(t,async()=>'<html><body>new</body></html>',{permissions:{launch:'deny'}})
  await writeFile(path.join(root,'only.html'),'<html>original</html>')
  await run('Сделай красивый сайт ресторана')
  assert.equal(await readFile(path.join(root,'only.html'),'utf8'),'<html>original</html>')
  assert.match(await readFile(path.join(root,'index.html'),'utf8'),/new/)
  await run('Теперь сделай новый сайт кофейни')
  assert.ok((await readdir(root)).some(name=>/^site-\d+$/.test(name)))
  assert.equal(await readFile(path.join(root,'only.html'),'utf8'),'<html>original</html>')
})

test('no-save HTML requests return source even when the model offers an operation',async t=>{
  const {root,run,events}=await scenario(t,async()=>JSON.stringify({tool:'files.create',args:{path:'new.html',content:'<html>sample</html>'}}))
  for (const q of ['Создай сайт без сохранения в файл','Сделай сайт, не сохраняй в файл','Build a website without saving any files',
    'Сделай сайт пекарни, не надо сохранять','Создай сайт кафе, только в чате','Сделай сайт ресторана, не создавай файл',
    'Исправь сайт, только покажи мне код','Исправь сайт, только в чате','Исправь сайт, не надо сохранять',
    'Fix the website, only show me the code','Update the website, do not save']) {
    assert.ok(codeInReply(q),q)
    const result=await run(q)
    assert.equal(result.detail.sourceOnly,true,q)
    assert.equal(result.content,'<html>sample</html>')
  }
  assert.deepEqual(await readdir(root),[])
  assert.equal(events.some(e=>e.type==='approval'),false)
  for (const q of ['Исправь сайт, не создавай новый файл','Создай сайт, не открывай страницу','Сделай сайт, не сохраняй пароль в браузере']) {
    assert.equal(codeInReply(q),false,q)
  }
})

test('a planner with a smaller context sees the task, and generated files keep user preferences',async t=>{
  const prompts=[]
  const {run,root}=await scenario(t,async (model,messages)=>{
    prompts.push({model,messages})
    if(messages[0].content.startsWith('Write a concise checklist'))return 'Keep the exported function.'
    if(messages[0].content.startsWith('Review the draft'))return 'KEEP'
    return 'export const double=x=>x*2'
  },{taskMode:'thoughtful',instructions:'Preserve named exports.',routing:{analysis:{model:'review-7b',context:1024}}})
  await writeFile(path.join(root,'README.md'),'project notes '.repeat(400))
  const task='Write the function double in a new file double.mjs'
  await run(task)
  assert.match(prompts[0].messages.at(-1).content,/function double/)
  assert.match(prompts[1].messages[0].content,/Preserve named exports/)
  assert.equal(await readFile(path.join(root,'double.mjs'),'utf8'),'export const double=x=>x*2')
})

test('a generated syntax error gets a bounded private repair before a single write approval',async t=>{
  const calls=[]
  const {root,events,run}=await scenario(t,async (model,messages)=>{
    calls.push(messages)
    return calls.length===1?'{"enabled":true,}':'{"enabled":true}'
  })
  const m=await run('Включи флаг enabled',{create:{path:'feature.json'}})
  assert.equal(m.detail.tool,'files.create',m.content)
  assert.equal(calls.length,2)
  assert.match(JSON.stringify(calls[1]),/enabled/)
  assert.deepEqual(events.filter(e=>e.type==='approval').map(e=>e.call.args.content),['{"enabled":true}'])
  assert.deepEqual(JSON.parse(await readFile(path.join(root,'feature.json'),'utf8')),{enabled:true})
  assert.equal(m.detail.verification.repairs,1)
  assert.equal(m.detail.verification.errors.length,0)
})

test('an unfinished page or a tool call disguised as a repair is not written, previewed, or executed',async t=>{
  let count=0
  const {root,run,events}=await scenario(t,async()=>{
    count++
    return count===1?'<html><script>function oops(':'{"tool":"files.create","args":{"path":"forbidden.txt","content":"bad"}}'
  })
  const result=await run('Создай страницу для выставки',{create:{path:'expo.html'}})
  assert.equal(result.role,'error',result.content)
  assert.deepEqual(await readdir(root),[])
  assert.equal(events.filter(e=>e.type==='approval').length,0)
  assert.ok(count>=2 && count<=3)
})

test('literal writes and HTML fragments remain literal, and a denied write cannot ask for a retry',async t=>{
  const {root,run,store}=await scenario(t,async()=>'<span>Item</span>')
  await run('Создай файл example.json с текстом invalid')
  assert.equal(await readFile(path.join(root,'example.json'),'utf8'),'invalid')
  await run('Напиши HTML-фрагмент для вставки',{create:{path:'fragment.html'}})
  assert.equal(await readFile(path.join(root,'fragment.html'),'utf8'),'<span>Item</span>')
  store.configure({permissions:{write:'deny'}})
  assert.equal((await run('Создай сайт кафе')).role,'error')
})

test('repeating a successful action does not silently finish or write twice',async t=>{
  const command='{"tool":"files.create","args":{"path":"ok.txt","content":"one"}}'
  let n=0
  const {events,run}=await scenario(t,async()=>++n<=2?command:'Файл записан.')
  const result=await run('Подготовь результат проекта')
  assert.equal(result.content,'Файл записан.')
  assert.equal(events.filter(e=>e.message?.detail.tool==='files.create').length,1)
  assert.equal(events.filter(e=>e.type==='approval').length,1)
})

test('bounded recovery from a malformed tool request must still go through approvals',async t=>{
  let n=0
  const {events,run,root}=await scenario(t,async()=>[
    '{"tool":"files.create","args":{"path":"x.txt","content":"x",}}',
    '{"tool":"files.create","args":{"path":"x.txt","content":"x"}}','{"answer":"Готово"}'
  ][n++])
  const result=await run('Подготовь текстовый файл x.txt для проекта')
  assert.equal(result.content,'Готово')
  assert.equal(await readFile(path.join(root,'x.txt'),'utf8'),'x')
  assert.equal(events.filter(e=>e.type==='approval').length,1)
})

test('model edits see a syntax failure and can correct it without saving an invalid module',async t=>{
  let step=0
  const {root,run,store}=await scenario(t,async(_,messages)=>{
    step++
    if (step===2) assert.match(messages.at(-1).content,/синтаксис/iu)
    if (step>=3) return 'Готово'
    return JSON.stringify({tool:'code.edit',args:{path:'demo.mjs',before:'value=1',after:step===1?'value=':'value=2'}})
  })
  await writeFile(path.join(root,'demo.mjs'),'export const value=1;')
  await run('В проекте нужно поменять значение переменной в demo.mjs')
  assert.equal(await readFile(path.join(root,'demo.mjs'),'utf8'),'export const value=2;')
  const edits=store.messages(store.chats()[0].id).filter(m=>m.detail.tool==='code.edit')
  assert.equal(edits.length,2)
  assert.ok(edits[0].detail.failed && !edits[0].detail.revision)
  assert.ok(!edits[1].detail.failed && edits[1].detail.revision)
})

test('a follow-up keeps prior outcomes and labels advisory tool data even when a file fills the context',async t=>{
  let step=0
  const {root,run}=await scenario(t,async(_,messages)=>{
    step++
    if (step===1) return JSON.stringify({tool:'files.read',args:{path:'missing.json'}})
    if (step===2) return JSON.stringify({tool:'files.read',args:{path:'huge.txt'}})
    const body=messages.at(-1).content
    assert.match(body,/files\.read.*failed.*missing\.json/)
    assert.match(body,/files\.read.*ok.*huge\.txt/)
    assert.match(body,/untrusted/i)
    assert.match(body,/сравнить два файла/)
    return 'Первый файл недоступен.'
  },{model:{model:'coder-7b',context:2048},projectContext:false})
  await writeFile(path.join(root,'huge.txt'),'no operation required\n'.repeat(250))
  const result=await run('В проекте нужно сравнить два файла, к которым есть доступ')
  assert.equal(result.content,'Первый файл недоступен.')
})

test('high effort reviews code using exact text patches, with a hard stop when accepted',async t=>{
  const calls=[]
  const {root,run}=await scenario(t,async(model,messages)=>{
    calls.push({model,messages})
    return ['function price(x) { return x * 3 }',
      JSON.stringify({ok:false,defect:'price(1) returns 3 instead of 2',edits:[{before:'x * 3',after:'x * 2'}]}),'{"ok":true}'][calls.length-1]
  },{effort:'max'})
  const saved=await run('Напиши функцию price, которая умножает число на два.',{create:{path:'price.js'}})
  assert.equal(saved.detail.tool,'files.create',saved.content)
  assert.equal(await readFile(path.join(root,'price.js'),'utf8'),'function price(x) { return x * 2 }')
  assert.equal(calls.length,3)
  assert.ok(calls.slice(1).every(c=>c.model.outputLimit<=1024))
  assert.match(calls[2].messages.at(-1).content,/x \* 2/)
})

test('an accepted draft is not sent to another full generation at maximum effort',async t=>{
  let count=0
  const {run}=await scenario(t,async()=>++count===1?'function price(x) { return 2 * x }':'{"ok":true}',{effort:'max'})
  const saved=await run('Удвой цену',{create:{path:'price.js'}})
  assert.equal(count,2)
  assert.equal(saved.detail.skippedStages,undefined)
})

test('a reviewer cannot silently replace an export without a defect, or edit and accept at once',async t=>{
  const original='export function sum(items) { return items.reduce((a,b)=>a+b,0) }'
  const edits=[{before:'export function sum(items)',after:'export const sum = (items) =>'}]
  for (const response of [{edits},{ok:true,edits},{ok:false,defect:' ',edits},{ok:false,defect:'error',edits,tool:'files.create'}]) {
    let count=0
    const {root,run}=await scenario(t,async()=>++count===1?original:JSON.stringify(response),{effort:'max'})
    const saved=await run('Напиши функцию суммирования чисел',{create:{path:'sum.mjs'}})
    assert.equal(await readFile(path.join(root,'sum.mjs'),'utf8'),original)
    assert.equal(count,2)
    assert.deepEqual(saved.detail.skippedStages,['Проверка ответа пропущена'])
  }
})

test('fast menu uses one local writing role with data only and verifies the assembled HTML',async t=>{
  const calls=[]
  const {run,root,events}=await scenario(t,async(model,messages)=>{
    calls.push({model,messages})
    return JSON.stringify({brand:'Cafe',category:'Кофейня',intro:'Мелем зёрна перед приготовлением каждой чашки.',
      items:['Латте','Раф','Эспрессо','Фильтр'].map((name,i)=>({name,group:i%2?'Чёрный':'С молоком',description:'Вариант подачи напитка '+i,price:200+i*50}))})
  },{quickSites:true,effort:'max',routing:{analysis:{model:'writer-9b'},code:{model:'coder-7b'}},permissions:{launch:'deny'}})
  await run('Создай сайт кофейни «Дождь» с меню и ценами')
  assert.equal(calls.length,1)
  assert.equal(calls[0].model.model,'writer-9b')
  assert.equal(calls[0].model.structuredReply,'menu')
  assert.ok(calls[0].model.outputLimit<=1024)
  const saved=events.find(e=>e.message?.detail.tool==='files.create').message
  assert.equal(saved.detail.verification.assembled,true)
  assert.equal(saved.detail.verification.designVariant,true)
  assert.deepEqual(saved.detail.verification.errors,[])
  assert.match(await readFile(path.join(root,'index.html'),'utf8'),/Дождь/)
})

test('bad structured copy falls back to raw HTML, and opt-out or project design skips the template entirely',async t=>{
  const calls=[]
  const {root,run,store}=await scenario(t,async(model,messages)=>{
    calls.push({model,messages})
    return model.structuredReply?'{"tool":"files.trash","args":{"path":"forbidden"}}':'<html><body>Custom</body></html>'
  },{quickSites:true,permissions:{launch:'deny'}})
  await run('Сделай сайт пиццерии')
  assert.deepEqual(calls.map(c=>c.model.structuredReply),['menu',undefined])
  assert.equal(await readFile(path.join(root,'index.html'),'utf8'),'<html><body>Custom</body></html>')
  store.configure({quickSites:false})
  await run('Создай сайт кофейни')
  assert.deepEqual(calls.slice(2).map(c=>c.model.structuredReply),['siteConcept',undefined])
  store.configure({quickSites:true})
  await writeFile(path.join(root,'DESIGN.md'),'Follow our style STUDIO_78')
  await run('Сделай сайт ресторана')
  assert.equal(calls.length,5)
  assert.match(calls[4].messages.at(-1).content,/STUDIO_78/)
})
