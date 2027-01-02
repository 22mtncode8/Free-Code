import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { openStore } from '../src/store.mjs'
import { Assistant,context } from '../src/assistant.mjs'
import { taskHistory,undoTask } from '../src/history-task.mjs'
import { catalog } from '../src/catalog.mjs'
import { reactSiteRequest, freshReactTarget, reactFiles } from '../src/react-project.mjs'

const text='Сделай на React каталог керамики «Тихая глина» с поиском по названию и фильтрами «Все», «Чашки», «Вазы». Нарисуй каждое изделие в SVG.'
const source=[
  'import React from "react"',
  'import {createRoot} from "react-dom/client"',
  'function App(){return <main><h1>Тихая глина</h1><input type="search" aria-label="Поиск"/><section><svg viewBox="0 0 2 2"><circle cx="1" cy="1" r="1"/></svg></section></main>}',
  'createRoot(document.getElementById("root")).render(<App/>)'
].join('\n')
const native={skip:process.env.FREE_CODE_REACT_BUNDLE_TEST!=='1'}
async function fixture(t,{approve=false,reply=source,onApproval,effort='medium',concept}={}) {
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-react-project-'))
  const store=await openStore(home,{mode:'agent',effort,projectContext:false,routing:{enabled:false},
    model:{model:'coder-7b',context:8192},permissions:{read:'allow',write:'ask',shell:'ask',web:'ask',launch:'ask',browser:'deny'}})
  store.set('installed',['files','code'])
  const calls=[],approvals=[]
  const agent=new Assistant(store,catalog,async(model,messages)=>{
    calls.push({format:model.structuredReply,messages:structuredClone(messages)})
    if(model.structuredReply==='siteConcept')return JSON.stringify(concept||{})
    return model.structuredReply?'{"ok":true}':typeof reply==='function'?reply(calls.length):reply
  })
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  const row=store.chats()[0],ctx=context(store,row,AbortSignal.timeout(240000))
  const run=async(input={text,plain:true})=>{
    await agent.run({chat:row.id,...input},event=>{
      if(event.type==='approval'){
        approvals.push(event.call)
        onApproval?.(store,event)
        agent.approvals.decide(event.id,approve && event.call.tool==='site.react')
      }
    },ctx.signal)
    return store.messages(row.id)
  }
  return {agent,ctx,approvals,store,calls,run}
}
test('short, explicit React site requests select the new-project workflow',()=>{
  for(const s of [text,'Пожалуйста, создай витрину на Реакте','Build a React.js gallery','Create a React dashboard'])
    assert.equal(reactSiteRequest(s),true,s)
  for(const s of ['Сделай сайт','Создай сайт без React','Сделай сайт на React с компонентом из нашего проекта',
    'Сделай на React Native каталог','Сделай сайт на React и Vite','Создай каталог на React в папке demo',
    'Напиши сайт в next.js с React','Напиши только код сайта на React','Сделай сайт на React и сохрани main.jsx',
    'Build a site without React','Build a React Native app page','Write a React component for our existing site',
    'How do I build a React website?','Сделай сайт на React?' ])
    assert.equal(reactSiteRequest(s),false,s)
  assert.equal(reactSiteRequest(text,'Use tailwindcss and vite'),false)
})
test('new React projects do not replace existing work or override task selection and capabilities',async t=>{
  const {store,ctx,agent}=await fixture(t)
  const config=store.config(),plugins=agent.installed()
  const check=(c=config,p=plugins,scope=ctx)=>freshReactTarget(scope,c,p,text,37)
  assert.deepEqual(await check(),{path:'react-37/main.jsx',task:text,reactProject:true})
  for(const taskMode of ['fix','test','continuous'])assert.equal(await check({...config,taskMode}),undefined)
  for(const key of ['read','write','shell','web','launch'])assert.equal(await check({...config,permissions:{...config.permissions,[key]:'deny'}}),undefined)
  assert.equal(await check(config,plugins.slice(0,1)),undefined)
  assert.equal(await check(config,plugins,{...ctx,telegram:true}),undefined)
  assert.equal(await check(config,plugins,{...ctx,journal:{resuming:true}}),undefined)
  await writeFile(path.join(ctx.root,'README.md'),'Demo')
  assert.ok(await check())
  await writeFile(path.join(ctx.root,'index.html'),'Keep')
  assert.equal(await check(),undefined)
})
test('plain chat request asks once for the exact JSX and does nothing if declined',async t=>{
  const {run,approvals,calls,ctx}=await fixture(t)
  const rows=await run()
  assert.deepEqual(approvals.map(item=>item.tool),['site.react'],rows.at(-1)?.content?.slice(0,360))
  assert.equal(approvals[0].args.content,source)
  assert.deepEqual(approvals[0].args.files,reactFiles)
  assert.ok(calls[0].messages.some(x=>x.content.includes('createRoot')))
  assert.ok(rows.at(-1).detail.blocked)
  assert.deepEqual(await readdir(ctx.root),[])
})
test('the exact source approved for a generated React site includes its missing namespace import',async t=>{
  const input=source.replace('import React from "react"\n','')
    .replace('function App(){','function App(){const [query]=React.useState("");')
  const {run,approvals,ctx}=await fixture(t,{reply:input})
  await run()
  assert.equal(approvals.length,1)
  assert.equal(approvals[0].args.content,'import * as React from "react";\n'+input)
  assert.deepEqual(await readdir(ctx.root),[])
})

test('there is no extra import for JSX without hooks, a local binding, or an explicit namespace',async t=>{
  const plain=source.replace('import React from "react"\n','')
  const hooks=plain.replace('function App(){','function App(){const [query]=React.useState("");')
  for(const input of [plain,'import * as React from "react";\n'+hooks,
    'import React, { useEffect } from "react";\n'+hooks,
    hooks.replace('function App(){','const React=adapter;function App(){')]){
    const {run,approvals}=await fixture(t,{reply:input})
    await run()
    assert.equal(approvals.length,1)
    assert.equal(approvals[0].args.content,input)
  }
})

const concept={concept:'Композиция по мотивам гончарного круга.',composition:'A maker stamp and an asymmetric ledger of wares.',
  palette:'#15140d ink on #fff9ef',typography:'Cambria and Segoe UI',artwork:'Rims of hand thrown porcelain, a loop handle and deep cobalt glaze.',
  interaction:'Filter the collection',illustrate:true}
test('a new React catalog at high effort gets an original visual brief, no extra art or HTML generation',async t=>{
  const {run,approvals,calls}=await fixture(t,{effort:'high',concept})
  await run()
  assert.equal(calls[0].format,'siteConcept')
  assert.equal(calls[1].format,undefined)
  const prompt=calls[1].messages.at(-1).content
  assert.ok(prompt.includes(concept.composition) && prompt.includes(concept.artwork))
  assert.ok(prompt.endsWith(text))
  assert.ok(calls[1].messages[0].content.includes('createRoot'))
  assert.ok(!calls.some(c=>c.format && !['sourceReview','siteConcept'].includes(c.format)))
  assert.deepEqual(approvals.map(c=>c.tool),['site.react'])
})
test('untrusted React design notes cannot be printed as code and do not replace the client task',async t=>{
  const {run,calls,approvals}=await fixture(t,{effort:'max',concept:{...concept,artwork:'<script>invalid_note()</script>'}})
  await run()
  assert.equal(calls[0].format,'siteConcept')
  assert.ok(calls[1].messages.at(-1).content.endsWith(text))
  assert.ok(!JSON.stringify(calls[1]).includes('invalid_note'))
  assert.deepEqual(approvals.map(c=>c.tool),['site.react'])
})

test('a model cannot invoke the internal build and an approval cannot outlive permissions',async t=>{
  const {agent,ctx,run,approvals}=await fixture(t,{approve:true,onApproval:store=>store.set('installed',['files'])})
  await assert.rejects(agent.execute({tool:'site.react',args:{path:'main.jsx',content:source}},ctx,()=>{}),/недоступен/)
  const rows=await run()
  assert.deepEqual(approvals.map(item=>item.tool),['site.react'])
  assert.ok(rows.at(-1).detail.blocked)
  assert.deepEqual(await readdir(ctx.root),[])
})
test('real build is self-contained and records a single reversible task',native,async t=>{
  const {run,store,ctx,approvals}=await fixture(t,{approve:true})
  const rows=await run()
  const result=rows.at(-1)
  assert.equal(result.detail.tool,'site.react',result.content.slice(0,300))
  assert.equal(result.detail.failed,false,result.content)
  assert.deepEqual(result.detail.verification,{kind:'react',built:true})
  assert.equal(approvals.length,1)
  const folder='react-'+rows[0].seq
  assert.equal(result.detail.path,folder+'/preview.html')
  assert.equal(await readFile(path.join(ctx.root,folder,'main.jsx'),'utf8'),source)
  assert.deepEqual((await readdir(path.join(ctx.root,folder))).sort(),[...reactFiles].sort())
  const report=await taskHistory(store,ctx,rows[0].seq)
  assert.equal(report.files.length,6)
  assert.equal(report.safeCount,6)
  assert.equal(report.status,'done')
  await undoTask(store,ctx,rows[0].seq,{ticket:report.ticket})
  assert.deepEqual(await readdir(path.join(ctx.root,folder)),[])
})

test('reject invalid imports before approval and ask for the revised source only',async t=>{
  const {run,ctx,calls,approvals}=await fixture(t,{reply:n=>n===1?'import "./deps.js"\n'+source:source})
  const rows=await run()
  assert.equal(calls.length,2,rows.at(-1)?.content)
  assert.equal(approvals.length,1)
  assert.equal(approvals[0].args.content,source)
  assert.ok(calls[1].messages.at(-1).content.includes('импорты'))
  assert.deepEqual(await readdir(ctx.root),[])
})
test('repeated invalid JSX is bounded and never written',async t=>{
  const {run,ctx,calls,approvals}=await fixture(t,{reply:source.replace('"root"','"wrong"')})
  const rows=await run()
  assert.equal(calls.length,2)
  assert.equal(approvals.length,0)
  assert.equal(rows.at(-1).detail.failed,true)
  assert.deepEqual(await readdir(ctx.root),[])
})
test('a real compiler diagnosis gets one correction and a new authorization',native,async t=>{
  const broken=source+'\nconst unfinished = ('
  const {run,ctx,approvals}=await fixture(t,{approve:true,reply:n=>n===1?broken:source})
  const rows=await run()
  assert.deepEqual(approvals.map(item=>item.args.content),[broken,source],rows.at(-1)?.content)
  assert.equal(rows.at(-1).detail.failed,false)
  assert.deepEqual(await readdir(ctx.root),['react-'+rows[0].seq])
})
