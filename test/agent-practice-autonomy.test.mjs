import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { journalStatus } from '../src/task-journal.mjs'
import { catalog } from '../src/catalog.mjs'
import { selectSkills, missingPlugin, makePrompt } from '../src/skills.mjs'
import { animationConcern, misplacedAction, pythonEvidence, pythonFeatures, animationExport, windowRequest, previewRequest } from '../src/completion-policy.mjs'

const task='Создай игру шахматы на Python с картинками вместо полей и запусти её.'
async function probe(t,{text=task,mode='agent',write='allow',shell='allow',generate,followup,reply='Создайте папку chess и сохраните код самостоятельно.',allow=true,terminal,installed=['files','code','terminal','animation']}={}) {
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-practice-policy-'))
  const store=await openStore(home,{mode,effort:'medium',routing:{enabled:false},model:{model:'coder-7b',context:8192},
    permissions:{read:'allow',write,shell,media:'allow',launch:'allow'}})
  store.set('installed',installed)
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true})})
  let calls=0
  const formats=[]
  const plugins=catalog.map(p=>p.id==='terminal'||p.id==='animation'?{...p,tools:p.tools.map(tool=>({...tool,
    run:tool.name==='terminal.run' && terminal?terminal:()=>assert.fail('Unexpected tool '+tool.name)}))}:p)
  const agent=new Assistant(store,plugins,async model=>{
    calls++;formats.push(model.structuredReply)
    return generate?generate(calls):model.structuredReply==='agentTurn' && !reply.includes('{')?JSON.stringify({answer:reply}):reply
  })
  await agent.run({chat:store.chats()[0].id,text,plain:true},e=>{
    if(e.type==='approval')agent.approvals.decide(e.id,allow)
  },AbortSignal.timeout(20000))
  if(followup) await agent.run({chat:store.chats()[0].id,text:followup,plain:true},()=>{},AbortSignal.timeout(20000))
  const messages=store.messages(store.chats()[0].id)
  return {calls,formats,messages,files:await readdir(store.projects()[0].root),status:journalStatus(store.db,messages[0].seq)?.status}
}
test('Python implementation does not accept instructions without one bounded recovery',async t=>{
  const result=await probe(t)
  assert.equal(result.calls,2)
  assert.deepEqual(result.files,[])
  assert.deepEqual(result.formats,['agentTurn','agentTurn'])
})
test('prose-prefixed malformed action is retried, never extracted and dispatched',async t=>{
  const result=await probe(t,{text:'Найди файлы проекта',generate:n=>n===1?
    'Сейчас проверю файлы. {"tool":"files.list"}':'{"blocked":"Нет нужных входных файлов."}'})
  assert.equal(result.calls,2)
  assert.deepEqual(result.files,[])
  assert.equal(misplacedAction('Например {"tool":"desktop.windows"}','Как работают инструменты?',[{name:'desktop.windows'}]),false)
  assert.equal(misplacedAction('Сейчас {"tool":"desktop.windows"}','Найди кнопку',[{name:'desktop.windows'}]),true)
  const desktopTask='В окне «Agent Practice click-pmZikG» найди на экране кнопку «ПОДТВЕРДИТЬ» и нажми её мышью. Проверь результат.'
  const actualReply='Сначала проверю состояние окон на экране, чтобы найти окно «Agent Practice click-pmZikG» и определить координаты кнопки «ПОДТВЕРДИТЬ».\n\n{"tool":"desktop.windows"}'
  assert.equal(misplacedAction(actualReply,desktopTask,[{name:'desktop.windows'}]),true)
})
test('ordinary agent turns retain schema after malformed output and allow explicit completion',async t=>{
  const replies=['Сейчас {"tool":"files.list"}','{"tool":"files.list","args":{}}',
    'Создаю {"tool":"files.create"}','{"tool":"files.create","args":{"path":"game.py","content":"print(1)"}}','{"answer":"Файл сохранён."}']
  const result=await probe(t,{text:'Найди файлы проекта',generate:n=>replies[n-1]})
  assert.deepEqual(result.formats,[undefined,'agentTurn','agentTurn','agentTurn','agentTurn'])
  assert.deepEqual(result.files,['game.py'])
  assert.equal(result.messages.at(-1).content,'Файл сохранён.')
})
test('natural self-directed window task recovers the actual combined click-and-drag response',async t=>{
  const text='В окне «Agent Practice both-ItjdUy» сам найди на экране кнопку «ПОДТВЕРДИТЬ», нажми её мышью, затем перетащи окно за заголовок немного вправо. Проверь оба результата.'
  const reply='Сначала проверю список окон, чтобы найти точный заголовок окна «Agent Practice both-ItjdUy» и убедиться, что оно активно.\n\n{"tool":"desktop.windows"}'
  const tools=[{name:'desktop.windows'}]
  assert.equal(misplacedAction(reply,text,tools),true)
  for(const modifier of ['сам','самостоятельно','сначала','пожалуйста, сначала самостоятельно']) {
    assert.equal(misplacedAction(reply,text.replace('сам найди',modifier+' найди'),tools),true)
    assert.equal(misplacedAction(reply,modifier+' объясни, как нажать кнопку',tools),false)
  }
  // Use the ordinary files tool to exercise recovery without reading real windows.
  const result=await probe(t,{text,generate:n=>n===1?reply.replace('desktop.windows','files.list'):'{"blocked":"Нет тестового окна."}'})
  assert.equal(result.calls,2)
  assert.deepEqual(result.formats,[undefined,'agentTurn'])
  assert.deepEqual(result.files,[])
})
test('agent wire protocol is scoped to one task, never persisted into the next question',async t=>{
  const replies=['Сейчас {"tool":"files.list"}','{"blocked":"Нужны картинки."}','Это язык программирования.']
  const result=await probe(t,{text:'Найди файлы проекта',generate:n=>replies[n-1],followup:'Что такое Python?'})
  assert.deepEqual(result.formats,[undefined,'agentTurn',undefined])
})
test('Python implementation accepts an explicit blocker from the first structured turn',async t=>{
  const result=await probe(t,{generate:()=>' {"blocked":"Не предоставлены картинки."}'})
  assert.equal(result.calls,1)
  assert.deepEqual(result.formats,['agentTurn'])
  assert.equal(result.messages.at(-1).content,'Не предоставлены картинки.')
  assert.equal(result.messages.at(-1).detail.blocked,true)
  assert.deepEqual(result.files,[])
})
test('malformed correction stops after three retries without executing fragments',async t=>{
  const result=await probe(t,{reply:'Сейчас {"tool":"files.list"}'})
  assert.equal(result.calls,4)
  assert.deepEqual(result.files,[])
})
test('a successful write gets one reminder when the requested launch is missing',async t=>{
  const result=await probe(t,{generate:n=>n===1?JSON.stringify({tool:'files.create',args:{path:'game.py',content:'print(1)'}}):'{"answer":"Файл сохранён."}'})
  assert.equal(result.calls,3)
  assert.equal(result.messages.at(-1).detail.executionIncomplete,true)
  assert.deepEqual(result.files,['game.py'])
})
test('instructions recovery can create an artifact through normal execution',async t=>{
  const result=await probe(t,{generate:n=>n===1?'{"answer":"Сохраните следующий код в game.py."}':n===2?
    JSON.stringify({tool:'files.create',args:{path:'game.py',content:'print(1)'}}):'{"answer":"Файл сохранён."}'})
  assert.equal(result.calls,3)
  assert.deepEqual(result.files,['game.py'])
})
test('recovery respects chat, readonly, denied writes, questions and explicit source-only',async t=>{
  for(const options of [{mode:'chat'},{mode:'readonly'},{write:'deny'},
    {text:'Как создать игру шахматы на Python?'},{text:'Напиши пошаговую инструкцию по созданию игры на Python.'},
    {text:task+' Только покажи код, не создавай файлы.'}]) {
    const result=await probe(t,options)
    assert.equal(result.calls,1,JSON.stringify(options))
    assert.deepEqual(result.formats,[undefined])
  }
  for(const reply of ['Какие изображения использовать?','Python не установлен; выполнение недоступно.'])
    assert.equal((await probe(t,{reply})).calls,1)
})
test('explicit Python animation prioritizes authoring and execution over geometric presets',()=>{
  const selected=selectSkills(catalog,'Создай анимацию через Python')
  assert.equal(selected[0].id,'code')
  assert.ok(selected.some(p=>p.id==='terminal'))
  assert.ok(selected.some(p=>p.id==='files'))
  assert.equal(selectSkills(catalog,'Создай анимацию прыгающего мяча')[0].id,'animation')
})

const animation='Сделай на Python анимацию прыгающего мяча с тенью на 3 секунды. Сохрани готовую анимацию и Python-исходник в папку ball-animation, проверь результат и открой его.'
const createPy=JSON.stringify({tool:'files.create',args:{path:'game.py',content:'print(1)'}})
const answer='{"answer":"Создал и запустил игру."}'
const run=(...args)=>JSON.stringify({tool:'terminal.run',args:{command:'python',args}})
test('a Python animation needs no animation plugin and never offers the preset renderer',()=>{
  const text='Создай анимацию на Python'
  const plugins=catalog.filter(p=>['files','code','terminal','animation'].includes(p.id))
  const selected=selectSkills(plugins,text)
  assert.equal(selected.some(p=>p.id==='animation'),false)
  assert.equal(missingPlugin(catalog,plugins.filter(p=>p.id!=='animation'),text),null)
  const config={mode:'agent',model:{model:'coder-7b',context:8192},permissions:{read:'allow',write:'allow',shell:'ask',media:'allow'}}
  const prompt=makePrompt(config,plugins,selected,text)
  assert.doesNotMatch(prompt,/animation\.render/)
  for (const name of ['files.create','files.read','code.edit','terminal.run']) assert.ok(prompt.includes(name),name)
  assert.match(makePrompt(config,plugins,selectSkills(plugins,'Создай анимацию'),'Создай анимацию'),/animation\.render/)
})
test('the real wrong animation action is redirected without dispatching it',async t=>{
  const replies=['{"tool":"animation.render","args":{"output":"ball.mp4"}}',createPy,answer]
  const r=await probe(t,{text:animation,generate:n=>replies[n-1]})
  assert.deepEqual(r.files,['game.py'])
  assert.equal(r.messages.some(m=>m.detail.tool==='animation.render'),false)
  assert.equal(r.messages.at(-1).detail.executionIncomplete,true)
  const repeated=await probe(t,{text:animation,generate:()=>replies[0]})
  assert.equal(repeated.calls,2)
  assert.equal(repeated.messages.some(m=>m.role==='tool'),false)
  assert.equal(repeated.messages.at(-1).detail.executionIncomplete,true)
})
test('writing unrelated files or a blank .py does not establish Python source',async t=>{
  for(const [path,content] of [['README.md','Run game.py'],['empty.py','  \n']]) {
    const r=await probe(t,{generate:n=>n===1?JSON.stringify({tool:'files.create',args:{path,content}}):answer})
    assert.equal(r.calls,3)
    assert.equal(r.messages.at(-1).detail.executionIncomplete,true)
    assert.match(r.messages.at(-1).detail.skippedStages.join(' '),/\.py/)
  }
})
test('requested execution needs a successful launch of the actual new script',async t=>{
  for(const [args,exitCode,verified] of [[['--version'],0,false],[['-m','py_compile','game.py'],0,false],
    [['other.py'],0,false],[['game.py'],1,false],[['./game.py'],0,true]]) {
    const replies=[createPy,run(...args),answer,answer]
    const r=await probe(t,{generate:n=>replies[n-1],terminal:async()=>({exitCode})})
    const detail=r.messages.at(-1).detail
    assert.equal(!!detail.executionIncomplete,!verified,args.join(' '))
    assert.equal(r.status,verified?'done':'failed')
    if(!verified) assert.match(detail.skippedStages.join(' '),/запуск/i)
  }
})
test('an edit invalidates execution evidence and denying the terminal never retries it',async t=>{
  const replies=[createPy,run('game.py'),'{"tool":"code.edit","args":{"path":"game.py","before":"print(1)","after":"print(2)"}}',answer]
  const r=await probe(t,{generate:n=>replies[n-1],terminal:async()=>({exitCode:0})})
  assert.equal(r.messages.at(-1).detail.executionIncomplete,true)
  const denied=await probe(t,{generate:n=>replies[n-1],shell:'ask',allow:false})
  assert.equal(denied.calls,2)
  assert.equal(denied.messages.at(-1).detail.blocked,true)
})
test('moving a script tracks its new path and discarding it removes the receipt',async t=>{
  const moved=[createPy,'{"tool":"files.move","args":{"from":"game.py","to":"chess.py"}}',run('chess.py')]
  for(const discard of [false,true]) {
    const replies=discard?[...moved,'{"tool":"files.trash","args":{"path":"chess.py"}}',answer,answer]:[...moved,answer]
    const r=await probe(t,{generate:n=>replies[n-1],terminal:async()=>({exitCode:0})})
    assert.deepEqual(r.files,discard?[]:['chess.py'])
    assert.equal(!!r.messages.at(-1).detail.executionIncomplete,discard)
  }
})
test('a Python creation request without a launch requirement can finish on a confirmed write',async t=>{
  const r=await probe(t,{text:'Создай на Python программу для расчёта.',installed:['files','code'],generate:n=>n===1?createPy:'{"answer":"Файл сохранён."}'})
  assert.equal(r.calls,2)
  assert.deepEqual(r.files,['game.py'])
  assert.equal(r.messages.at(-1).detail.executionIncomplete,undefined)
})

test('animation export requires a new file, actual execution and permission to inspect it',async t=>{
  const text=animation.replace(' на 3 секунды','')
  assert.ok(animationExport(text))
  assert.ok(animationExport('Create a Python animation and export a GIF'))
  assert.ok(!animationExport('Создай анимацию в окне на Python и сохрани исходник'))
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-gif-policy-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const folder=path.join(home,'ball-animation')
  await mkdir(folder)
  const ctx={input:async name=>path.join(home,name)}
  const evidence=pythonEvidence(text,home)
  const listing={tool:'files.list',args:{path:'ball-animation'}}
  evidence.record(JSON.parse(createPy),false,{})
  evidence.record(listing,false,['old.gif'])
  evidence.record(JSON.parse(run('game.py')),false,{exitCode:0,startedAt:Date.now()-50})
  assert.match(evidence.warning(),/анимаци/)
  evidence.record(listing,false,['old.gif','a.gif/','x.py'])
  assert.match(evidence.warning(),/анимаци/)
  evidence.record(listing,false,['new.GIF','x.py'])
  assert.equal(await evidence.inspect(ctx,()=>true),undefined)
  assert.match(evidence.warning(),/анимаци/)
  const data=Buffer.from('47494638396101000100800000000000ffffff21f90400050000002c000000000100010000020244010021f90400090000002c00000000010001000002024c01003b','hex')
  await writeFile(path.join(folder,'new.GIF'),data)
  assert.equal(await evidence.inspect(ctx,()=>false),undefined)
  assert.match(evidence.warning(),/анимаци/)
  const meta=await evidence.inspect(ctx,()=>true)
  assert.equal(meta.frames,2)
  assert.equal(meta.durationMs,140)
  assert.equal(evidence.warning(),undefined)
  evidence.record({tool:'files.trash',args:{path:'ball-animation/new.GIF'}},false,{})
  assert.match(evidence.warning(),/анимаци/)
})

test('interpreter hints inspect known filenames only and do not reveal paths or import Python code',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'fc-visible-libs-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const lib=path.join(root,'Lib','site-packages','PIL')
  await mkdir(lib,{recursive:true})
  await writeFile(path.join(lib,'__init__.py'),'raise RuntimeError()')
  const hint=await pythonFeatures(path.join(root,'python.exe'))
  assert.ok(hint.includes('Pillow'))
  assert.ok(!hint.includes(root))
  assert.ok(!hint.includes('pygame'))
  assert.equal(await pythonFeatures(null),'')
})

test('a GUI-only Python loop gets one export correction before any write, only for a saved animation',async t=>{
  const gui=JSON.stringify({tool:'files.create',args:{path:'window.py',content:'import tkinter as tk\nroot=tk.Tk()\nroot.mainloop()'}})
  const replies=[gui,createPy,answer]
  const retry=await probe(t,{text:animation,generate:n=>replies[n-1]})
  assert.deepEqual(retry.files,['game.py'])
  const explicit=await probe(t,{text:'Создай на Python анимацию в окне.',generate:n=>n===1?gui:answer})
  assert.deepEqual(explicit.files,['window.py'])
  const withExport=gui.replace('root.mainloop()',String.raw`image.save(\"out.gif\", save_all=True)\nroot.mainloop()`)
  const saved=await probe(t,{text:animation,generate:n=>n===1?withExport:answer})
  assert.deepEqual(saved.files,['window.py'])
  const repeated=await probe(t,{text:animation,generate:n=>n<=2?gui:answer})
  assert.equal(repeated.calls,3)
  assert.equal(repeated.messages.at(-1).detail.executionIncomplete,true)
})

test('a GUI request needs a verified window for the actual entry point',()=>{
  const text='Сделай игру шахматы на Python. Проверь и открой игру.'
  assert.ok(windowRequest(text))
  assert.equal(windowRequest('Сделай приложение на Python. Не открывай его.'),false)
  assert.ok(previewRequest(animation))
  assert.equal(windowRequest(animation),false)
  assert.equal(previewRequest('Создай анимацию на Python. Сохрани ролик.gif и не открывай его.'),false)
  const evidence=pythonEvidence(text,'project',[{name:'terminal.openPython'}])
  evidence.record(JSON.parse(createPy),false,{})
  assert.match(evidence.next(),/terminal\.openPython/)
  evidence.record(JSON.parse(run('game.py','--self-test')),false,{exitCode:0})
  assert.match(evidence.warning(),/окна/)
  const open=name=>({tool:'terminal.openPython',args:{path:name}})
  evidence.record(open('other.py'),false,{path:'other.py',started:true,windowVerified:true})
  assert.match(evidence.warning(),/окна/)
  evidence.record(open('game.py'),false,{path:'game.py',started:true,windowVerified:false})
  assert.match(evidence.warning(),/окна/)
  evidence.record(open('game.py'),false,{path:'game.py',started:true,windowVerified:true})
  assert.equal(evidence.warning(),undefined)
  evidence.record({tool:'code.edit',args:{path:'game.py',after:'print(2)'}},false,{})
  assert.match(evidence.warning(),/запуск/)
})
test('opening a Python result needs an explicit request targeting that result',()=>{
  const task='Create a Python animation and save out.gif. '
  for(const phrase of ['Use open source libraries.', 'No preview please.', 'Open the source in an editor.',
    'Open the folder.', 'Open the output directory.', 'Play no files.', 'Do not open it.',
    'Save it without a preview.', 'Include a play button.', 'Preview it. Actually, no preview please.'])
    assert.equal(previewRequest(task+phrase),false,phrase)
  for(const phrase of ['Preview it.', 'Open out.gif.', 'Play the animation.', 'Show me the result.'])
    assert.equal(previewRequest(task+phrase),true,phrase)
  for(const phrase of ['Открой папку.', 'Не нужно открывать результат.', 'Открой исходник.', 'Без предпросмотра.'])
    assert.equal(previewRequest('Создай анимацию на Python. Сохрани ролик.gif. '+phrase),false,phrase)
  assert.ok(previewRequest(animation))
  assert.ok(windowRequest('Create a Python game and open it.'))
  assert.ok(windowRequest('Сделай игру на Python. Проверь и открой игру.'))
  for(const phrase of ['Create an open source game in Python.', 'Create a Python game with an open world.',
    'Create a Python game. Open the source in an editor.', 'Создай игру на Python и открой папку с проектом.',
    'Create a Python game. Do not launch it.', 'Create a Python game. Open the game folder.']) {
    assert.equal(windowRequest(phrase),false,phrase)
    const evidence=pythonEvidence(phrase,'project',[{name:'terminal.run'},{name:'terminal.openPython'}])
    evidence.record(JSON.parse(createPy),false,{})
    assert.equal(evidence.warning(),undefined,phrase)
    assert.equal(evidence.retry('Done.'),false,phrase)
  }
})
test('one bounded recovery for a missing GUI survives probes and a successful self-test',()=>{
  const evidence=pythonEvidence('Create a Python game and open it.','project',[{name:'terminal.run'},{name:'terminal.openPython'}])
  evidence.record(JSON.parse(createPy),false,{})
  for(const args of [['--version'],['-m','py_compile','game.py'],['game.py','--self-test']]) {
    evidence.record(JSON.parse(run(...args)),false,{exitCode:0})
    assert.equal(evidence.retry('Game is ready.'),true,args.join(' '))
    assert.match(evidence.next(),/terminal\.openPython/)
  }
  evidence.record({tool:'terminal.openPython',args:{path:'game.py'}},false,{path:'game.py',started:true,windowVerified:true})
  assert.equal(evidence.retry('Game is ready.'),false)
  assert.equal(evidence.next(),'')
})
test('a failed self-test or window launch never triggers an automatic retry',()=>{
  for(const call of [JSON.parse(run('game.py','--self-test')),{tool:'terminal.openPython',args:{path:'game.py'}}]) {
    const evidence=pythonEvidence('Создай игру на Python и открой её.','project',[{name:'terminal.run'},{name:'terminal.openPython'}])
    evidence.record(JSON.parse(createPy),false,{})
    evidence.record(call,true,{exitCode:1})
    assert.equal(evidence.retry('Готово.'),false)
    assert.equal(evidence.next(),'')
  }
})
test('a Python probe does not consume recovery for an explicit execution request',async t=>{
  const replies=[createPy,run('--version'),answer,run('game.py'),answer]
  const r=await probe(t,{generate:n=>replies[n-1],terminal:async()=>({exitCode:0})})
  assert.equal(r.calls,5)
  assert.equal(r.messages.at(-1).detail.executionIncomplete,undefined)
})
test('the assistant exposes a verified animation as a playable project result',async t=>{
  const data=Buffer.from('47494638396101000100800000000000ffffff21f90400050000002c000000000100010000020244010021f90400090000002c00000000010001000002024c01003b','hex')
  const listing=JSON.stringify({tool:'files.list',args:{path:'.'}})
  for(const valid of [true,false]){
    const replies=[createPy,run('game.py'),listing,answer]
    const r=await probe(t,{text:animation.replace(' на 3 секунды',''),generate:n=>replies[n-1],terminal:async(_args,ctx)=>{
      const startedAt=Date.now()-50
      await writeFile(path.join(ctx.root,'result.gif'),valid?data:data.subarray(0,20))
      return {exitCode:0,startedAt}
    }})
    const meta=r.messages.at(-1).detail
    assert.equal(!!meta.executionIncomplete,!valid)
    assert.equal(r.status,valid?'done':'failed')
    if(valid)assert.deepEqual(meta.animationOutput,{path:'result.gif',format:'gif',bytes:data.length,
      width:1,height:1,frames:2,durationMs:140,preview:true})
    else assert.equal(meta.animationOutput,undefined)
  }
})


test('a bare Python process never reaches approval or a terminal, and the next valid command can run',async t=>{
  const bare=JSON.stringify({tool:'terminal.run',args:{command:'python',timeout:30}})
  for(const args of [undefined,[],[''],['  '],'game.py']) {
    const bad=JSON.stringify({tool:'terminal.run',args:{command:'python',args}})
    const replies=[createPy,bad,run('game.py'),answer]
    const observed=[]
    const result=await probe(t,{text:'Создай и запусти скрипт Python, который печатает 1.',generate:n=>replies[n-1],
      terminal:async params=>{observed.push(params.args);return {exitCode:0}}})
    assert.deepEqual(observed,[['game.py']])
    assert.equal(result.status,'done')
  }
  const rejected=await probe(t,{generate:n=>n===1?createPy:bare})
  assert.equal(rejected.calls,3)
  assert.equal(rejected.messages.some(m=>m.detail?.tool==='terminal.run'),false)
  assert.equal(rejected.messages.at(-1).detail.executionIncomplete,true)
})
test('the launch reminder uses a relative path, not host paths, and leaves interpreter probes alone',()=>{
  const text='Создай и запусти скрипт Python.'
  const e=pythonEvidence(text,'project',[{name:'terminal.run'}])
  e.record({tool:'files.create',args:{path:'мой проект/проверка.py',content:'print(1)'}},false)
  assert.match(e.next(),/"args":\["мой проект\/проверка\.py"\]/)
  assert.doesNotMatch(e.next(),/project\/мой проект/)
  assert.equal(e.launchAdvice(JSON.parse(run('--version'))),'')
  assert.equal(e.launchAdvice(JSON.parse(run('-m','py_compile','мой проект/проверка.py'))),'')
})
test('a correction that still imports a missing Pillow module cannot be saved as a working game',async t=>{
  const bad=JSON.stringify({tool:'files.create',args:{path:'game.py',content:'from PIL import Image, ImageResampling\nprint(1)'}})
  const result=await probe(t,{generate:()=>bad})
  assert.equal(result.calls,2)
  assert.equal(result.messages.at(-1).detail.executionIncomplete,true)
  assert.deepEqual(result.files,[])
})
test('unverified completion claims are separated from the result in chat and history',async t=>{
  const result=await probe(t,{generate:()=>JSON.stringify({answer:'Готово, я создал игру и открыл её.'})})
  const last=result.messages.at(-1)
  assert.equal(last.detail.executionIncomplete,true)
  assert.match(last.content,/не подтверждено/)
  assert.doesNotMatch(last.content,/Готово/)
  assert.match(last.detail.unverifiedReply,/Готово/)
  const q=await probe(t,{generate:()=>JSON.stringify({answer:'Какие файлы использовать?'})})
  assert.match(q.messages.at(-1).content,/Какие файлы/)
})

test('a static Tk game draft gets one correction before any script is saved',async t=>{
  const text='Сделай мне игру на Python для двух игроков. Проверь и открой игру.'
  const picture=JSON.stringify({tool:'files.create',args:{path:'static.py',
    content:'import tkinter as tk\nc=tk.Canvas()\nc.create_image(0,0)\nc.mainloop()'}})
  const replies=[picture,createPy,JSON.stringify({blocked:'Нужен дисплей.'})]
  const fixed=await probe(t,{text,generate:n=>replies[n-1]})
  assert.deepEqual(fixed.files,['game.py'])
  assert.equal(fixed.messages.filter(m=>m.detail?.tool==='files.create').length,1)
  assert.equal(fixed.messages.at(-1).detail.executionIncomplete,true)
  const sketch=await probe(t,{text:'Создай на Python программу для отрисовки образца доски.',generate:n=>n===1?picture:answer})
  assert.deepEqual(sketch.files,['static.py'])
})

test('a new interactive Python entry needs a finite check and a separate GUI tool',()=>{
  const text='Создай игру на Python. Проверь и открой игру.'
  const e=pythonEvidence(text,'project',[{name:'terminal.run'},{name:'terminal.openPython'}])
  const open={tool:'terminal.openPython',args:{path:'game.py'}}
  e.record({tool:'files.create',args:{path:'game.py',content:'import tkinter as tk\nif "--self-test" not in sys.argv: tk.mainloop()'}},false,{})
  assert.match(e.launchAdvice(JSON.parse(run('game.py'))),/terminal\.openPython/)
  assert.match(e.launchAdvice(open),/--self-test/)
  assert.equal(e.launchAdvice(JSON.parse(run('other.py'))),'')
  assert.equal(e.launchAdvice(JSON.parse(run('game.py','--self-test'))),'')
  e.record(JSON.parse(run('game.py','--self-test')),false,{exitCode:0})
  assert.equal(e.launchAdvice(open),'')
  e.record(open,true,{})
  assert.equal(e.launchAdvice(open),'')
})

test('duration and frame regions give bounded feedback only for the requested motion',()=>{
  const gif={format:'gif',durationMs:3000,motion:{spanX:0,spanY:.90,verticalReversal:false,longestFrameMs:1400}}
  assert.match(animationConcern(animation,gif).hint,/1400 ms/)
  assert.match(animationConcern(animation,{...gif,durationMs:140}).hint,/3000 ms/)
  assert.equal(animationConcern(animation,{...gif,motion:undefined}),undefined)
  assert.equal(animationConcern(animation,{...gif,motion:{...gif.motion,verticalReversal:true}}),undefined)
  for(const text of ['Move the ball horizontally','No jumping animation','Сделай анимацию без прыжков','The ball should move up only'])
    assert.equal(animationConcern(text,gif),undefined)
  assert.equal(animationConcern(animation,{...gif,format:'mp4'}),undefined)
})

test('a Pillow frame.show loop is corrected before a saved animation requests any external viewers',async t=>{
  const code='from PIL import Image\nframes=[Image.new("RGB",(2,2))]\nfor frame in frames:\n    frame.show()'
  const first=JSON.stringify({tool:'files.create',args:{path:'viewers.py',content:code}})
  const fixed=await probe(t,{text:animation,generate:n=>[first,createPy,answer][n-1]})
  assert.deepEqual(fixed.files,['game.py'])
  const repeated=await probe(t,{text:animation,generate:()=>first})
  assert.deepEqual(repeated.files,[])
  assert.equal(repeated.calls,2)
  assert.ok(repeated.messages.at(-1).detail.executionIncomplete)
  assert.equal(repeated.messages.some(m=>m.detail.tool==='terminal.run'),false)
})
