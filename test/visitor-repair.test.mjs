import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../src/store.mjs'
import { API } from '../src/api.mjs'
import { visitorCheck } from '../src/diagnostics/visitor.mjs'
import { visitorRepair, auditRequest } from '../src/diagnostics/visitor-repair.mjs'
import { layoutBrowser } from '../src/diagnostics/browser.mjs'
import { wantsSwitchCheck } from '../src/diagnostics/page-switch.mjs'

const html='<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<style>:root{--muted:#888888}body{background:#fff;color:#161616}p{color:var(--muted)}.chip{cursor:pointer;display:block;padding:12px}</style></head>'+
  '<body><main><h1 id="top">Сервис</h1><p>Здесь текст</p><a href="#top">Вверх</a>'+
  '<div class="chip" data-cat="bike">Велосипед</div><a href="#" class="reserve">Записаться</a><a href="#" class="reserve">Записаться</a>'+
  '<script>document.querySelectorAll(".chip").forEach(el=>el.addEventListener("click",()=>document.querySelector("p").textContent="Готово"))</script></main></body></html>'
const text='Исправь сайт index.html, проверь контраст, клавиатуру и пустые ссылки'
const signal=new AbortController().signal
const model={provider:'llama',model:'Fixture 9B',context:8192}
const row={overflow:0,brokenImages:0,unnamed:0,coveredControls:0,visibleImages:0,visibleControls:3,textLength:50,
  placeholderLinks:2,mouseOnly:1,lowContrast:1,contrastPairs:[{foreground:'#888888',background:'#ffffff'}]}
const report=overrides=>({ok:false,errors:[],blocked:0,widths:[320,390,1280].map(width=>({...row,width,...overrides}))})
const improved=report({placeholderLinks:0,mouseOnly:0,lowContrast:0,contrastPairs:[]})
const answer=JSON.stringify({edits:[
  {before:'#888888',after:'#434343'},
  {before:'Велосипед',after:'button'},
  {before:'Записаться',after:'Онлайн-запись временно недоступна.'}
]})
const opts={path:'index.html',content:html,model,task:text,signal,before:report(),measure:async()=>improved,generate:async()=>answer}

test('targeted audit request is distinct from unrelated or denied changes',()=>{
  assert.equal(auditRequest(text),true)
  assert.equal(auditRequest('Исправь проблемы доступности на сайте index.html'),true)
  assert.equal(auditRequest('Поправь на сайте пустые ссылки, контраст и управление с клавиатуры'),true)
  assert.equal(auditRequest('Fix accessibility issues on the website'),true)
  for(const other of ['Измени цвет сайта index.html','Проверь сайт','Исправь сайт, только заголовок','Исправь сайт index.html, не меняй ссылки',
    'Исправь сайт index.html, проверь контраст, клавиатуру и пустые ссылки и измени цены'])assert.equal(auditRequest(other),false)
})

test('repair is limited to measured plain controls, colors and empty hrefs, retaining valid fragment links',async()=>{
  const result=await visitorRepair(opts)
  assert.ok(result)
  assert.match(result.content,/--muted:#434343/)
  assert.match(result.content,/<button[^>]+data-cat="bike"[^>]*>Велосипед<\/button>/)
  assert.match(result.content,/<a href="#top">Вверх<\/a>/)
  assert.equal(result.content.match(/Онлайн-запись временно недоступна/g).length,2)
  assert.equal(result.content.split('<script>')[1],html.split('<script>')[1])
})

test('rejects unsafe model text, hidden content, regressions and incomplete measurements',async()=>{
  for(const after of ['<script>alert(1)</script>','javascript:alert(1)','+7 9999999999','https://invalid.test']){
    assert.equal(await visitorRepair({...opts,generate:async()=>JSON.stringify({edits:[{before:'Записаться',after}]})}),undefined)
  }
  for(const bad of [{blocked:1},{errors:['broken']},report({textLength:1}),report({overflow:9}),report({mouseOnly:2})])
    assert.equal(await visitorRepair({...opts,measure:async()=>({...improved,...bad})}),undefined)
  const hidden=html.replaceAll('<a href="#" class="reserve">Записаться</a>','<template><a href="#" class="reserve">Записаться</a></template>')
  assert.equal(await visitorRepair({...opts,content:hidden,generate:async()=>JSON.stringify({edits:[{before:'Записаться',after:'Нет онлайн-записи'}]})}),undefined)
})

test('a localized button annotation is a semantic choice, never visible generated markup',async()=>{
  const localized=answer.replace('"after":"button"','"after":"Велосипед (кнопка)"')
  const result=await visitorRepair({...opts,generate:async()=>localized})
  assert.match(result.content,/type="button" class="chip"/)
  assert.doesNotMatch(result.content,/\(кнопка\)/)
})

test('model choices cannot rewrite quoted markup, disabled controls or active script-backed links',async()=>{
  const text='<a href="#" class="reserve">Записаться</a>'
  const fake='<script>const text=\'</style>'+text+'<style>:root{--muted:#888888}</style>\'</script>'
  const content=html.replaceAll(text,'').replace('</body>',fake+'</body>')
  const result=await visitorRepair({...opts,content})
  assert.ok(result.content.includes(fake))
  const scripted=html.replace('<script>','<script>document.querySelectorAll(".reserve");')
  const retained=await visitorRepair({...opts,content:scripted})
  assert.ok(retained.content.includes(text))
})

test('service category probes respect a no-click request',()=>{
  assert.equal(wantsSwitchCheck('Добавь фильтр услуг по категориям'),true)
  assert.equal(wantsSwitchCheck('Добавь фильтр услуг по категориям','Без кликов'),false)
})

test('a single clipped service switch is tested without activating a booking or payment button',
  {skip:process.env.FREE_CODE_VISITOR_TEST!=='1'},async()=>{
  const siteDraft=html.replace(/<div class="chip"[\s\S]*?<\/script>/,`
    <button class="filter-trigger" id="toggle">Фильтр услуг</button>
    <div class="filter-panel" style="height:0;overflow:hidden">
      <div class="filters"><div class="chip" data-cat="bike">Велосипед</div><div class="chip" data-cat="part">Колесо</div></div>
    </div>
    <script>
      document.getElementById('toggle').addEventListener('click',e=>e.target.nextElementSibling.style.height='auto')
      document.querySelectorAll('.chip').forEach(el=>el.addEventListener('click',()=>document.querySelector('p').textContent=el.dataset.cat))
    </script>`)
  const layout=draft=>layoutBrowser('index.html',{root:tmpdir(),settings:{},siteDraft:draft,sitePreview:true,
    probeDataSwitches:true,signal:AbortSignal.timeout(60000),assertSiteAccess:()=>{}})
  assert.deepEqual((await layout(siteDraft)).switches,{tested:2,distinct:2})
  const unsafe=await layout(siteDraft.replace('Фильтр услуг','Оплатить').replace('e=>e.target.nextElementSibling.style.height=\'auto\'','()=>{throw Error()}'))
  assert.deepEqual(unsafe.errors,[])
  assert.ok(!unsafe.switches)
})

test('the Assistant repairs verified accessibility findings, re-measures and records the change',
  {skip:process.env.FREE_CODE_VISITOR_TEST!=='1'},async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'fc-visitor-fix-'))
  const store=await openStore(home,{model,effort:'max',mode:'agent',permissions:{
    read:'allow',write:'allow',browser:'allow',web:'allow',launch:'allow',shell:'deny'}})
  const calls=[]
  const api=new API(store,async(profile,messages)=>{calls.push(profile.structuredReply);return answer})
  t.after(async()=>{await api.previews.close();store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  store.set('installed',['files','code','layout'])
  const {root,id}=store.projects()[0],chat=store.chats()[0].id
  const file=path.join(root,'index.html')
  await writeFile(file,html)
  const visit=()=>visitorCheck(api,{approved:true,path:'index.html',project:id,label:'Велосипед'})
  const before=await visit()
  assert.ok(before.widths.every(r=>r.placeholderLinks===2 && r.mouseOnly===1 && r.lowContrast===1))
  api.agent.previews={prepare:async({entry})=>({entry}),remember:()=>{}}
  await api.agent.run({chat,text},event=>{if(event.type==='approval')api.agent.approvals.decide(event.id,false)},AbortSignal.timeout(90000))
  assert.deepEqual(calls,['patch'])
  assert.match(await readFile(file,'utf8'),/--muted:#434343/)
  const after=await visit()
  assert.ok(after.widths.every(r=>!r.placeholderLinks && !r.mouseOnly && !r.lowContrast && r.visitor.changed))
  assert.ok(store.messages(chat).some(m=>m.detail?.tool==='code.edit' && !m.detail.failed && m.detail.revision))
})

test('a fresh standalone website receives a bounded measured repair before files.create',
  {skip:process.env.FREE_CODE_VISITOR_TEST!=='1'},async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'fc-draft-a11y-'))
  const store=await openStore(home,{model,effort:'max',mode:'agent',quickSites:false,projectContext:false,permissions:{
    read:'allow',write:'allow',browser:'allow',web:'allow',launch:'allow',shell:'deny',media:'deny',imageApi:'deny'}})
  let repairs=0
  const draft=html.replaceAll('<a href="#" class="reserve">Записаться</a>','').replace('#888888','#444444')
  const api=new API(store,async(profile,messages)=>{
    if(profile.structuredReply==='sourceReview')return '{"ok":true}'
    if(profile.structuredReply==='patch' && messages[0].content.includes('accessibility')){
      repairs++
      return JSON.stringify({edits:[{before:'Велосипед',after:'button'}]})
    }
    return profile.structuredReply?'{}':draft
  })
  t.after(async()=>{await api.previews.close();store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  store.set('installed',['files','code','layout','quality'])
  const {root}=store.projects()[0],chat=store.chats()[0].id
  api.agent.previews={prepare:async({entry})=>({entry}),remember:()=>{}}
  await api.agent.run({chat,plain:true,text:'Создай сайт велосипедной мастерской. Один автономный HTML, без фотографий.'},
    event=>{if(event.type==='approval')api.agent.approvals.decide(event.id,false)},AbortSignal.timeout(60000))
  const saved=store.messages(chat).find(m=>m.detail?.tool==='files.create'&&!m.detail.failed)
  assert.ok(saved,store.messages(chat).at(-1)?.content)
  assert.equal(repairs,1)
  assert.equal(saved.detail.verification.accessibilityRepaired,true)
  assert.match(await readFile(path.join(root,saved.detail.path),'utf8'),/<button type="button" class="chip"/)
})
