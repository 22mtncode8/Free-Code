import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { freshPythonProgram, pythonCorrection, correctedPythonSource } from '../src/python-repair.mjs'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'

const text='Создай игру на Python и открой игру.'
const pathName='пример.py'
const config={effort:'max',model:{provider:'llama',model:'test-7b',context:8192}}
const suggestion={tool:'files.create',args:{path:pathName,content:'import tkinter as tk\nc=tk.Canvas()\nc.create_image(0,0)\nc.mainloop()'}}
const params={config,text,call:suggestion,diagnosis:'Missing controls.',packages:'Pillow'}
const source='import tkinter as tk\nc=tk.Canvas()\nc.bind("<Button-1>",lambda e:c.create_oval(5,5,e.x,e.y))\nc.mainloop()'
test('a local source correction stays on the proposed file and contains only bounded inputs',()=>{
  const ready=pythonCorrection(params)
  assert.equal(ready.path,pathName)
  assert.equal(ready.messages.length,2)
  assert.match(ready.messages[1].content,/Missing controls\./)
  assert.match(ready.messages[0].content,/Pillow/)
  assert.match(ready.messages[1].content,/пример\.py/)
  for(const name of ['../test.py','x.txt','/tmp/x.py','X:/local.py','..\\local.py']) {
    assert.equal(pythonCorrection({...params,call:{tool:'files.create',args:{path:name,content:source}}}),undefined)
  }
  for(const provider of ['remote','api'])assert.equal(pythonCorrection({...params,config:{...config,model:{provider}}}),undefined)
  assert.equal(pythonCorrection({...params,config:{...config,effort:'low'}}),undefined)
  assert.equal(pythonCorrection({...params,text:text.repeat(500)}),undefined)
  assert.equal(pythonCorrection({...params,call:{...suggestion,tool:'code.edit'}}),undefined)
})
test('raw or fenced Python accepted, instructions, command envelopes and alternatives rejected',()=>{
  assert.equal(correctedPythonSource(source),source+'\n')
  assert.equal(correctedPythonSource('\x60\x60\x60python\n'+source+'\n\x60\x60\x60'),source+'\n')
  for(const bad of ['',source+'\0','I suggest\n'+source,JSON.stringify(suggestion),JSON.stringify({tool:'terminal.run',args:{command:'python'}}),
    'import foo\n\x60\x60\x60\nimport bar','\x60\x60\x60json\n'+source+'\n\x60\x60\x60','import foo\n'+'x'.repeat(66000)]) {
    assert.equal(correctedPythonSource(bad),undefined)
  }
})

test('a fresh explicit directory enables local source mode for GUI or export only in a clean project',async t=>{
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-py-entry-'))
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}))
  const ctx={root:home,folder:async()=>home}
  const tools=['files.create','terminal.run','terminal.openPython'].map(name=>({name}))
  const mode={...config,mode:'agent',taskMode:'normal',permissions:{read:'allow',write:'ask'}}
  const game='Сделай мне игру шахматы на Python с photo-1.png в папке проекта. Хочу игру в отдельной папке chess. Проверь и открой игру.'
  const animation='Сделай на Python анимацию. Сохрани готовую анимацию в папку ball-animation, открой её.'
  const resolve=(text,opts)=>freshPythonProgram({text,ctx,config:mode,tools,...opts})
  assert.equal(await resolve(game),undefined)
  await writeFile(path.join(home,'photo-1.png'),'test')
  await writeFile(path.join(home,'private-photo.png'),'test')
  const ready=await resolve(game)
  assert.equal(ready.path,'chess/main.py')
  assert.ok(!JSON.stringify(ready).includes('private-photo'))
  assert.match(ready.messages[0].content,/--self-test/)
  assert.equal((await resolve(animation)).path,'ball-animation/main.py')
  assert.equal((await resolve('Build a Python game in a new folder called "Local Game" and launch it.')).path,'Local Game/main.py')
  assert.equal((await resolve('Сделай игру на Python в папке «Моя игра» и открой её.')).path,'Моя игра/main.py')
  for(const s of ['Сделай приложение на Python в папке app.','Создай игру Python и открой её.',game.replace('chess','../project'),
    game.replace('chess','chess.py'),game.replace('chess','con'),game+' Раздели на модули.',game+' Только код.',
    game+' Отчёт в папке examples.',animation+' Используй существующий проект.'])assert.equal(await resolve(s),undefined,s)
  for(const opts of [{ctx:{...ctx,telegram:true}},{ctx:{...ctx,journal:{resuming:true}}},{tools:tools.slice(0,1)},
    {config:{...mode,effort:'medium'}},{config:{...mode,model:{provider:'remote'}}},{config:{...mode,taskMode:'continuous'}},
    {config:{...mode,permissions:{read:'ask'}}}])assert.equal(await resolve(game,opts),undefined)
  await mkdir(path.join(home,'chess'))
  assert.equal(await resolve(game),undefined)
})
const newProjects=['Сделай на Python анимацию. Сохрани готовую анимацию в папку demo-play, открой её.']
// Only Windows registers terminal.openPython for launching a GUI.
if(process.platform==='win32')newProjects.push('Сделай игру на Python в папке demo-play и открой игру.')
for(const request of newProjects)test('new project source generation still requires normal write approval on the exact original path: '+request,async t=>{
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-py-natural-'))
  const store=await openStore(home,{...config,mode:'agent',effort:'high',routing:{enabled:false},projectContext:false,
    permissions:{write:'ask',shell:'ask',read:'allow',launch:'ask'}})
  store.set('installed',['files','code','terminal'])
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  const seen=[]
  const agent=new Assistant(store,catalog,async(_model,messages)=>{
    if(messages[0].content.startsWith('You write one complete'))return source
    return '{"blocked":"unexpected"}'
  })
  await agent.run({chat:store.chats()[0].id,text:request,plain:true},e=>{
    if(e.type==='approval') {seen.push(e.call);agent.approvals.decide(e.id,false)}
  },AbortSignal.timeout(20000))
  assert.deepEqual(seen,[{tool:'files.create',args:{path:'demo-play/main.py',content:source+'\n'}}])
  assert.deepEqual(await readdir(store.projects()[0].root),[])
})

test('a corrected draft still uses write approval, and a substitute command is never dispatched',async t=>{
  for(const [replacement,allow] of [[source,true],[source,false],[JSON.stringify({tool:'terminal.run',args:{command:'python'}}),true]]) {
    const home=await mkdtemp(path.join(os.tmpdir(),'fc-py-correct-'))
    const store=await openStore(home,{...config,mode:'agent',effort:'high',routing:{enabled:false},projectContext:false,
      permissions:{write:'ask',shell:'ask',read:'allow',launch:'ask'}})
    store.set('installed',['files','code','terminal'])
    t.after(async()=>{store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
    const root=store.projects()[0].root
    const approved=[]
    let proposal=0,repairs=0
    const agent=new Assistant(store,catalog,async(model,messages)=>{
      if(messages[0].content.startsWith('You write one complete')) {repairs++;return replacement}
      if(model.structuredReply==='agentTurn')return JSON.stringify(!proposal++?suggestion:{blocked:'Нет дисплея.'})
      return '{"ok":true}'
    })
    await agent.run({chat:store.chats()[0].id,text,plain:true},e=>{
      if(e.type==='approval') {
        approved.push(e.call)
        agent.approvals.decide(e.id,allow && e.call.tool==='files.create')
      }
    },AbortSignal.timeout(20000))
    assert.equal(repairs,1)
    assert.deepEqual(approved.map(item=>item.tool),replacement===source?['files.create']:[])
    if(replacement===source && allow) {
      assert.equal(approved[0].args.path,pathName)
      assert.equal(await readFile(path.join(root,pathName),'utf8'),source+'\n')
    } else assert.deepEqual(await readdir(root),[])
  }
})
