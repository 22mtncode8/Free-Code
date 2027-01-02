import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { paths } from '../src/paths.mjs'
import { API } from '../src/api.mjs'
import { openStore } from '../src/store.mjs'
import { guardSiteEdit, regressions, visitorCheck } from '../src/diagnostics/visitor.mjs'

const widths=[320,390,768,1440]
const browser={skip:process.env.FREE_CODE_VISITOR_TEST!=='1'}
const source='<!doctype html><html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
  '<style>body{background:#fff;color:#252525}button{background:#fff;color:#101010}h2{animation:pulse 2s infinite}'+
  '@keyframes pulse{to{transform:translateX(1px)}}@media(prefers-reduced-motion:reduce){h2{animation:none}}</style></head>'+
  '<body><main><h1>Расписание</h1><h2>Сегодня</h2><p>Первый сеанс</p>'+
  '<button type="button" onclick="document.querySelector(\'p\').textContent=\'Новый сеанс\'">Показать ещё</button>'+
  '<form><button onclick="throw Error()">Оплатить</button></form></main></body></html>'

async function fixture(t){
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'fc-visitor-')))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}))
  await writeFile(path.join(root,'index.html'),source)
  const config={mode:'agent',effort:'max',model:{model:'test 9B',provider:'llama'},permissions:{
    read:'allow',write:'allow',launch:'allow',browser:'allow',web:'allow',shell:'deny'}}
  const store={project:()=>({id:'demo',root}),get:()=>['layout','code','files'],config:()=>config}
  const signal=AbortSignal.timeout(90000)
  const api={store,agent:{serialized:(_id,_signal,run)=>run()}}
  const visit=(options={})=>visitorCheck(api,{project:'demo',path:'index.html',approved:true,...options},signal)
  const ctx={root,projectId:'demo',signal,...paths(root),assertSiteAccess:()=>signal.throwIfAborted()}
  return {api,store,ctx,config,visit}
}

test('visitor API validates explicit consent, permissions and allowed entry paths before launch',async t=>{
  const {visit,config}=await fixture(t)
  await assert.rejects(visit({approved:false}))
  await assert.rejects(visit({path:'../private.html'}))
  await assert.rejects(visit({path:'index.html',label:'x'.repeat(101)}))
  config.permissions.browser='deny'
  await assert.rejects(visit())
  config.permissions.browser='ask'
  config.mode='chat'
  await assert.rejects(visit())
})

test('incomplete or blocked browser runs are not evidence of broken site edits',()=>{
  const before={ok:true,blocked:0,errors:[],widths:widths.map(width=>({width,overflow:0,lowContrast:0,visitor:{focused:true,changed:true}}))}
  const after=structuredClone(before)
  after.widths[1].overflow=70
  assert.ok(regressions(before,after).length)
  assert.deepEqual(regressions(before,{...after,ok:null}),[])
  assert.deepEqual(regressions(before,{...after,blocked:1}),[])
  assert.deepEqual(regressions(before,{...after,widths:after.widths.slice(0,2)}),[])
  assert.deepEqual(regressions(before,before),[])
  assert.deepEqual(regressions(after,before),[])
})

test('resume, phone and denied interaction cannot trigger an automated browser action',async t=>{
  const {ctx,store}=await fixture(t)
  let probes=0,commits=0
  for(const [extra,text] of [[{telegram:true},'Измени оформление'],[{journal:{resuming:true}},'Правка'],[{},'Не нажимай кнопки']]){
    await guardSiteEdit({...ctx,...extra},{store,text,progress:()=>probes++},()=>commits++)
  }
  assert.equal(probes,0)
  assert.equal(commits,3)
})

test('a missing browser warns without blocking an otherwise valid edit',async t=>{
  const {ctx,store,config}=await fixture(t)
  config.paths={browserPath:path.join(ctx.root,'missing','chrome.exe')}
  const warnings=[]
  const result=await guardSiteEdit(ctx,{store,entry:'index.html',text:'Измени оформление сайта',
    changes:[],sources:new Map([['index.html',source]]),warn:s=>warnings.push(s)},()=>42)
  assert.equal(result,42)
  assert.equal(warnings.length,1)
})

test('visitor runs keyboard, selected click, contrast, animation and screenshots at all four widths',browser,async t=>{
  const {visit}=await fixture(t)
  const report=await visit({label:'Показать ещё'})
  assert.deepEqual(report.errors,[])
  assert.equal(report.blocked,0)
  assert.deepEqual(report.widths.map(row=>row.width),widths)
  for(const row of report.widths){
    assert.equal(row.visitor.focused,true)
    assert.equal(row.visitor.clicked,true)
    assert.equal(row.visitor.changed,true)
    assert.ok(row.visitor.animations>0)
    assert.equal(row.visitor.reduced,0)
    assert.ok(row.contrastChecked>0)
    assert.equal(row.lowContrast,0)
  }
  assert.equal(report.snapshots.length,4)
  for(const {before,after} of report.snapshots){
    assert.match(before,/^\/9j\//)
    assert.match(after,/^\/9j\//)
    assert.notEqual(before,after)
  }
  const unsafe=await visit({label:'Оплатить'})
  assert.deepEqual(unsafe.errors,[])
  assert.ok(unsafe.widths.every(row=>!row.visitor.clicked))
})

test('a clipped disclosure panel can change without altering innerText',browser,async t=>{
  const {visit,ctx}=await fixture(t)
  const file=await ctx.input('index.html')
  await writeFile(file,source.replace('<form>',`<button onclick="this.nextElementSibling.className='open'">Фильтр</button>
    <div class="closed">Мастерская</div><style>.closed{height:0;overflow:hidden}</style><form>`))
  const result=await visit({label:'Фильтр'})
  assert.equal(result.widths.length,4)
  assert.ok(result.widths.every(r=>r.visitor.clicked && r.visitor.changed))
})

test('a named select option sends only synthetic events and counts a visible result, not a value alone',browser,async t=>{
  const {visit,ctx}=await fixture(t)
  const file=await ctx.input('index.html')
  const page=source.replace(/<button[\s\S]*<\/form>/,`<label for="filter">Категория</label>
    <select id="filter"><option>Все</option><option value="cup">Чашки</option><option>Вазы</option></select>
    <script>
      const filter=document.querySelector('select')
      let input=false
      filter.oninput=e=>{input=!e.isTrusted && filter.value==='cup'}
      filter.onchange=e=>{
        if(e.isTrusted || !input)throw Error('unexpected input')
        document.querySelector('p').textContent='Только чашки'
      }
    </script>`)
  await writeFile(file,page)
  const report=await visit({label:'  чашки  '})
  assert.deepEqual(report.errors,[])
  assert.equal(report.blocked,0)
  assert.deepEqual(report.widths.map(r=>r.width),widths)
  for(const {visitor} of report.widths){
    assert.ok(visitor.clicked && visitor.changed && visitor.keyboardTarget)
    assert.doesNotMatch(JSON.stringify(visitor),/чашки|вазы|cup/iu)
  }
  await writeFile(file,page.replace("document.querySelector('p').textContent='Только чашки'","void 0"))
  const inert=await visit({label:'Чашки'})
  assert.equal(inert.widths.length,4)
  assert.ok(inert.widths.every(r=>r.visitor.clicked && !r.visitor.changed))
  const implicit=await visit()
  assert.equal(implicit.widths.length,4)
  assert.ok(implicit.widths.every(r=>!r.visitor.clicked))
})

test('a select will not guess between options or activate unsafe, hidden or disabled entries',browser,async t=>{
  const {visit,ctx}=await fixture(t)
  const file=await ctx.input('index.html')
  const choices=[
    '<select><option>Чашки</option><option>Чашки</option></select>',
    '<form><select><option>Все</option><option>Чашки</option></select></form>',
    '<select><option>Все</option><optgroup disabled><option>Чашки</option></optgroup></select>',
    '<select><option>Все</option><option hidden>Чашки</option></select>',
    '<select><option>Все</option><option aria-disabled="true">Чашки</option></select>',
    '<select><option>Все</option><option value="delete">Чашки</option></select>',
    '<select aria-label="Оплатить"><option>Все</option><option>Чашки</option></select>',
    '<select><option>Все</option><option>Чашки в наличии</option></select>',
    '<select onchange="location.hash=this.value"><option>Все</option><option>Чашки</option></select>',
    '<select><option>Все</option><optgroup style="display:none"><option>Чашки</option></optgroup></select>',
    '<span id="action">Удалить</span><select aria-labelledby="action"><option>Все</option><option>Чашки</option></select>',
    '<select><option>Все</option><option>Чашки</option></select>'.repeat(2)
  ]
  for(let i=0;i<choices.length;i+=4){
    const pages=choices.slice(i,i+4)
    await writeFile(file,source.replace(/<button[\s\S]*<\/form>/,`<div id="target"></div><script>
      const variant=${JSON.stringify(pages)}[[320,390,768,1440].indexOf(innerWidth)]
      if(!variant)throw Error('missing test case')
      document.getElementById('target').innerHTML=variant
      document.addEventListener('change',()=>{throw Error('unexpected selection')})
    </script>`))
    const report=await visit({label:'Чашки'})
    assert.deepEqual(report.errors,[])
    assert.equal(report.widths.length,4)
    assert.ok(report.widths.every(r=>!r.visitor.clicked))
  }
})

test('a demonstrated edit regression keeps the good file and shows both versions locally',browser,async t=>{
  const {store,ctx,visit}=await fixture(t)
  const bad=source.replace('#252525','#eeeeee').replace('Новый сеанс','Первый сеанс')
  const change={path:'index.html',before:source,after:bad}
  let written=false
  const options={store,entry:'index.html',changes:[change],sources:new Map([['index.html',source]]),text:'Измени оформление сайта'}
  await assert.rejects(guardSiteEdit(ctx,options,()=>{written=true}),/сохранена|оставлена/i)
  assert.equal(written,false)
  assert.equal(await readFile(await ctx.input('index.html'),'utf8'),source)
  const report=await visit({history:true})
  await assert.rejects(visit({history:true,comparison:'wrong'}),/сравнен/i)
  assert.equal(report.rejected,true)
  assert.deepEqual(report.snapshots.map(s=>s.width),widths)
  assert.ok(report.snapshots.every(r=>r.before!==r.after))
  change.after=source.replace('Расписание','Программа')
  await assert.rejects(guardSiteEdit(ctx,options,async()=>{throw Error('write failed')}),/write failed/)
  assert.equal((await visit({history:true})).rejected,true)
  await guardSiteEdit(ctx,options,()=>{written=true})
  assert.equal(written,true)
  assert.equal((await visit({history:true})).rejected,false)
})

test('the real assistant rejects a low contrast website patch before recording an edit',browser,async t=>{
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-visitor-agent-'))
  const store=await openStore(home,{model:{model:'Fixture 9B'},effort:'max',mode:'agent',permissions:{
    read:'allow',write:'allow',browser:'allow',web:'allow',launch:'allow',shell:'deny'}})
  const api=new API(store,async model=>{
    assert.equal(model.structuredReply,'sitePatch')
    return JSON.stringify({edits:[{path:'index.html',before:'#252525',after:'#eeeeee'}]})
  })
  t.after(async()=>{await api.previews.close();store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  store.set('installed',['files','code','layout'])
  const {root}=store.projects()[0],chat=store.chats()[0].id
  const file=path.join(root,'index.html')
  await writeFile(file,source)
  api.previews.launch=async()=>{throw Error('Rejected page should not be launched')}
  await api.agent.run({chat,text:'Измени цвет текста на сайте index.html'},event=>{
    if(event.type==='approval')api.agent.approvals.decide(event.id,false)
  },AbortSignal.timeout(60000))
  assert.equal(await readFile(file,'utf8'),source)
  assert.match(store.messages(chat).at(-1).content,/Сохранена предыдущая версия/)
  const result=store.messages(chat).at(-1)
  assert.equal(result.detail.siteComparison.path,'index.html')
  assert.ok(result.detail.siteComparison.id)
  const report=await visitorCheck(api,{approved:true,history:true,project:store.projects()[0].id,
    path:result.detail.siteComparison.path,comparison:result.detail.siteComparison.id})
  assert.equal(report.rejected,true)
  assert.equal(report.snapshots.length,4)
  assert.ok(!JSON.stringify(result).includes(report.snapshots[0].before.slice(0,100)))
  assert.ok(!store.messages(chat).some(m=>m.detail?.tool==='code.edit' && !m.detail.failed))
})
