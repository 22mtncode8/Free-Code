import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, mkdir, rm, access } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { openStore } from '../src/store.mjs'
import { API } from '../src/api.mjs'
import { applyEdits, planSiteEdit } from '../src/site-edit.mjs'
import { structuredReply } from '../src/models/structured.mjs'
import { changeSite } from '../src/plugins/development.mjs'
import { paths } from '../src/paths.mjs'
import { buildSite } from '../src/site-build.mjs'

async function fixture(t) {
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-edit-'))
  const store=await openStore(home,{model:{model:'demo'},mode:'agent',permissions:{read:'ask',write:'ask'}})
  const api=new API(store)
  t.after(async()=>{await api.previews.close();store.close();await rm(home,{recursive:true,force:true})})
  const chat=store.chats()[0].id
  const {root,id}=store.projects()[0]
  const put=(name,text)=>writeFile(path.join(root,name),text)
  const read=name=>readFile(path.join(root,name),'utf8')
  const approvals=[],pages=[]
  api.previews.launch=async url=>pages.push(url)
  const run=async (text,respond)=>{
    api.agent.generate=async (_,messages)=>respond(messages.at(-1).content)
    await api.agent.run({chat,text},event=>{
      if (event.type==='approval') {
        approvals.push(event.call.tool)
        api.agent.approvals.decide(event.id,false)
      }
    },AbortSignal.timeout(20000))
    assert.deepEqual(approvals,[])
    return store.messages(chat).at(-1)
  }
  return {api,root,store,chat,put,read,pages,run,ctx:{...paths(root),home,root,projectId:id,signal:AbortSignal.timeout(20000)}}
}

test('one-page edits ask for a bounded patch and preserve the original document outside it',async t=>{
  const {ctx,put,read}=await fixture(t)
  const old='<html><style>body{color:red}</style><h1>Before</h1><script>const ok=true</script></html>'
  await put('index.html',old)
  const plan=await planSiteEdit(ctx,'index.html','Измени заголовок сайта',{context:4096,provider:'llama'},async(model,messages)=>{
    assert.equal(model.structuredReply,'sitePatch')
    assert.ok(model.outputLimit<=1536)
    assert.ok(structuredReply('llama',model.structuredReply).response_format.schema.properties.edits)
    assert.match(messages.at(-1).content,/FILE index\.html/)
    return JSON.stringify({edits:[{path:'index.html',before:'Before',after:'After'}]})
  },()=>{},x=>x)
  assert.equal(plan.changes[0].after,old.replace('Before','After'))
  assert.equal(await read('index.html'),old)
})

test('menu content and nearby prices outrank a large inline illustration when editing a long page',async t=>{
  const {ctx,put}=await fixture(t)
  const old='<html><style>'+'.big{color:red}\n'.repeat(500)+'</style><svg><path d="M'+'1 0 '.repeat(4000)+'"/></svg>\n'+
    '<article><h3>Тако с ананасом</h3><span class="price">420 ₽</span></article>\n<script>const ok=1</script></html>'
  await put('index.html',old)
  const plan=await planSiteEdit(ctx,'index.html','На сайте измени цену тако с ананасом на 485 рублей',{context:2048,provider:'ollama'},async(_,messages)=>{
    const body=messages.at(-1).content
    assert.match(body,/Тако с ананасом.*420 ₽/)
    assert.doesNotMatch(body,/1 0 1 0 1 0/)
    return JSON.stringify({edits:[{path:'index.html',before:'420 ₽',after:'485 ₽'}]})
  },()=>{},x=>x)
  assert.equal(plan.changes[0].after,old.replace('420 ₽','485 ₽'))
})

test('embedded vector images do not consume the edit prompt or change during HTML and CSS edits',async t=>{
  const {ctx,put,read}=await fixture(t)
  const image='data:image/svg+xml;base64,'+Buffer.from('<svg>'+'abc '.repeat(1300)+'</svg>').toString('base64')
  const old='<html><link href="theme.css"><h1>Before</h1><img src="'+image+'" alt="poster"><p>After image</p></html>'
  const css=".poster{background:url('"+image+"');color:teal}"
  await put('index.html',old)
  await put('theme.css',css)
  const plan=await planSiteEdit(ctx,'index.html','Обнови заголовок и цвет фона',{context:2048},async(_,messages)=>{
    const body=messages.at(-1).content
    assert.ok(body.length<800)
    for (const piece of ['Before','alt="poster"','After image','color:teal']) assert.ok(body.includes(piece))
    assert.ok(!body.includes(image.slice(300,360)))
    return JSON.stringify({edits:[{path:'index.html',before:'Before',after:'New'},
      {path:'theme.css',before:'color:teal',after:'color:gold'}]})
  },()=>{},x=>x)
  assert.deepEqual(plan.changes.map(c=>c.after),[old.replace('Before','New'),css.replace('teal','gold')])
  assert.equal(await read('index.html'),old)
})

test('a locally generated photo stays byte-identical across a later price edit in a small context',async t=>{
  const {ctx,put,read}=await fixture(t)
  const image='data:image/jpeg;base64,'+Buffer.alloc(65000,167).toString('base64')
  const old='<html><h1>Пекарня</h1><img src="'+image+'" alt="Выпечка">'+
    '<article>Бриошь 190 ₽</article><article>Круассан 245 ₽</article></html>'
  await put('index.html',old)
  const run=(before,after)=>planSiteEdit(ctx,'index.html','Обнови меню',{context:2048},async(_,messages)=>{
    const body=messages.at(-1).content
    assert.ok(body.length<800)
    assert.match(body,/Круассан 245 ₽/)
    assert.doesNotMatch(body,/data:image|p6enp6en/)
    return JSON.stringify({edits:[{path:'index.html',before,after}]})
  },()=>{},x=>x)
  const plan=await run('245 ₽','260 ₽')
  assert.equal(plan.changes[0].after,old.replace('245 ₽','260 ₽'))
  await assert.rejects(run('data:image/jpeg;base64,','data:image/png;base64,'),/изображени/)
  assert.equal(await read('index.html'),old)
})

test('a hidden illustration cannot be overwritten by a full response, a guessed edit, or an omission marker',async t=>{
  const {ctx,put,read}=await fixture(t)
  const image='data:image/svg+xml;base64,'+'YWFh'.repeat(350)
  const old='<html><h1>Before</h1><img src="'+image+'"><h2>Before</h2></html>'
  await put('index.html',old)
  const run=answer=>planSiteEdit(ctx,'index.html','Измени заголовок',{context:8192},async(_,messages)=>{
    const input=messages.at(-1).content
    const visible=input.slice(input.indexOf('<html>'),input.indexOf('</html>')+7)
    assert.ok(!visible.includes(image))
    return answer(visible)
  },()=>{},x=>x)
  const patch=(before,after)=>JSON.stringify({edits:[{path:'index.html',before,after}]})
  await assert.rejects(run(visible=>visible.replace('Before','New')),/неполную/)
  await assert.rejects(run(()=>patch('Before','New')),/уникальный/)
  await assert.rejects(run(()=>patch('data:image/svg+xml;base64,','other:')),/изображени/)
  await assert.rejects(run(visible=>patch('<h1>Before</h1>',visible.match(/<img[^>]+>/)[0])),/изображени/)
  await assert.rejects(run(()=>patch('<h1>Before</h1>','[... embedded image omitted ...]')),/изображени/)
  assert.equal(await read('index.html'),old)
})

test('a large image in a named item keeps the edit confined to that item',async t=>{
  const {ctx,put}=await fixture(t)
  const image='data:image/svg+xml;base64,'+'YWFh'.repeat(850)
  const old='<html><article>Чай 230 ₽</article><article><img src="'+image+'">Лимонад 330 ₽</article></html>'
  await put('index.html',old)
  const run=before=>planSiteEdit(ctx,'index.html','Измени цену «Лимонад» на 355 рублей',{context:4096},async(_,messages)=>{
    const body=messages.at(-1).content
    assert.match(body,/Лимонад 330 ₽/)
    assert.doesNotMatch(body,/Чай|YWFhYWFh/)
    return JSON.stringify({edits:[{path:'index.html',before,after:'355 ₽'}]})
  },()=>{},x=>x)
  assert.equal((await run('330 ₽')).changes[0].after,old.replace('330 ₽','355 ₽'))
  await assert.rejects(run('230 ₽'),/уникальный/)
})

test('a simple edit to one named item gets a small excerpt, and cannot edit its neighbours',async t=>{
  const {ctx,put}=await fixture(t)
  const old='<html><style>'+'.big{color:red}\n'.repeat(500)+'</style>\n'+
    '<article><h3>Чай</h3><span class="price">310 ₽</span></article>\n'+
    '<article><h3>Холодный лимонад</h3><span class="price">420 ₽</span></article>\n'+
    '<article><h3>Латте</h3><span class="price">320 ₽</span></article>\n<script>const ok=1</script></html>'
  await put('index.html',old)
  const run=before=>planSiteEdit(ctx,'index.html','Измени на сайте цену «Холодный лимонад» на 485 рублей',
    {context:8192,provider:'llama'},async(_,messages)=>{
      const body=messages.at(-1).content
      assert.match(body,/Холодный лимонад.*420 ₽/)
      assert.doesNotMatch(body,/Латте|Чай|const ok|color:red/)
      assert.ok(body.length<1500)
      return JSON.stringify({edits:[{path:'index.html',before,after:'485 ₽'}]})
    },()=>{},x=>x)
  assert.equal((await run('420 ₽')).changes[0].after,old.replace('420 ₽','485 ₽'))
  await assert.rejects(run('320 ₽'),/фрагмент/)
})

test('an unfinished replacement or a broken script cannot destroy a large page',async t=>{
  const {ctx,put,read}=await fixture(t)
  const old='<html><p>'+'content '.repeat(3300)+'</p><script>const ok=1</script></html>'
  await put('index.html',old)
  for (const result of ['<html><h1>New</h1></html>',JSON.stringify({edits:[{path:'index.html',before:'ok=1',after:'ok='}]})]) {
    await assert.rejects(planSiteEdit(ctx,'index.html','Измени заголовок',{context:2048,provider:'llama'},async()=>result,()=>{},x=>x))
  }
  assert.equal(await read('index.html'),old)
})

test('a site edit cannot exchange several existing errors for a new kind of failure',async t=>{
  const {ctx,put,read}=await fixture(t)
  const bad='<script>const a=</script><script>const b=</script><script>const c=</script>'
  const old='<html>'+bad+'</html>'
  await put('index.html',old)
  const run=after=>planSiteEdit(ctx,'index.html','Исправь ошибки страницы',{context:2048,provider:'llama'},
    async()=>JSON.stringify({edits:[{path:'index.html',before:bad,after}]}),()=>{},x=>x)
  await assert.rejects(run('<script>const ok=1'),/не записаны/)
  assert.equal((await run('<script>const c=</script>')).changes[0].after,'<html><script>const c=</script></html>')
  assert.equal(await read('index.html'),old)
})

test('desktop selects a subset and task undo checks every file before writing',async t=>{
  const {api,put,read,store,chat}=await fixture(t)
  await put('index.html','<html><link href="theme.css"><h1>Old</h1><script src="main.js"></script></html>')
  await put('theme.css','body{color:red}')
  await put('main.js','let price=150')
  api.agent.generate=async()=>JSON.stringify({edits:[
    {path:'index.html',before:'Old',after:'New'},
    {path:'theme.css',before:'red',after:'green'},
    {path:'main.js',before:'150',after:'270'}
  ]})
  const signal=AbortSignal.timeout(20000)
  await api.stream({op:'run',chat,text:'Доработай сайт, измени заголовок, цвет и цену',reviewChanges:true},event=>{
    if (event.type!=='approval') return
    const changes=event.call.args.changes
    assert.equal(changes.length,3)
    const selected=changes.map((change,index)=>change.path==='theme.css'?-1:index).filter(i=>i>=0)
    api.agent.approvals.decide(event.id,true,selected)
  },signal)
  assert.equal(await read('theme.css'),'body{color:red}')
  assert.equal(await read('main.js'),'let price=270')
  const edits=store.messages(chat).filter(m=>m.detail.revision)
  assert.equal(edits.length,2)
  const undo=()=>api.call({op:'restoreTask',chat,seq:edits[0].seq},signal)
  await put('index.html','manual')
  await assert.rejects(undo(),/изменился/)
  assert.equal(await read('main.js'),'let price=270')
  await put('index.html','<html><link href="theme.css"><h1>New</h1><script src="main.js"></script></html>')
  assert.equal((await undo()).length,2)
  assert.equal(await read('main.js'),'let price=150')
  assert.match(await read('index.html'),/Old/)
})

test('one local request changes linked HTML, CSS and JS with a single preview and reversible edits',async t=>{
  const {put,read,run,store,chat,pages}=await fixture(t)
  await put('index.html','<html><link href="theme.css"><h1>Old</h1><script src="main.js"></script></html>')
  await put('theme.css','body{color:red}')
  await put('main.js','let price=150')
  const result=await run('Доработай сайт, измени заголовок, цвет и цену',input=>{
    for (const piece of ['Old','body{color:red}','let price=150']) assert.ok(input.includes(piece))
    return JSON.stringify({edits:[
      {path:'index.html',before:'Old',after:'New'},
      {path:'theme.css',before:'red',after:'green'},
      {path:'main.js',before:'150',after:'270'}
    ]})
  })
  assert.equal(result.detail.tool,'site.open',result.content)
  assert.equal(store.messages(chat).filter(m=>m.detail.revision).length,3)
  assert.equal(pages.length,1)
  assert.match(await read('index.html'),/New/)
  assert.equal(await (await fetch(pages[0]+'theme.css')).text(),'body{color:green}')
  assert.equal(await (await fetch(pages[0]+'main.js')).text(),'let price=270')
  const invalid=await run('Доработай сайт',()=>JSON.stringify({edits:[
    {path:'theme.css',before:'green',after:'red'},
    {path:'main.js',before:'270',after:'('}
  ]}))
  assert.equal(invalid.role,'error')
  assert.match(invalid.content,/синтаксиса/)
  assert.equal(await read('theme.css'),'body{color:green}')
  assert.equal(await read('main.js'),'let price=270')
  assert.equal(pages.length,1)
})

test('unknown paths, ambiguous replacements and interrupted batches leave originals intact',async t=>{
  const {ctx,put,read}=await fixture(t)
  const sources=new Map([['a.css','red red']])
  for (const path of ['a.css','../b.js','other.js']) {
    assert.throws(()=>applyEdits(sources,JSON.stringify({edits:[{path,before:'red',after:'blue'}]})))
  }
  await put('a.css','red')
  await put('b.js','let a=1')
  let count=0
  ctx.assertSiteAccess=()=>{if (++count===2) throw Error('cancel')}
  await assert.rejects(changeSite(ctx,[{path:'a.css',before:'red',after:'blue'},
    {path:'b.js',before:'let a=1',after:'let a=2'}]),/cancel/)
  assert.equal(await read('a.css'),'red')
  assert.equal(await read('b.js'),'let a=1')
})

test('JSX entry without HTML resolves TSX, CSS, compiles in memory and rejects invalid revisions',
  {skip:!process.env.FREE_CODE_TEST_NATIVE},async t=>{
    await access('.local/runtime/esbuild-0.28.2.exe')
    const {ctx,root,put,read,pages,run}=await fixture(t)
    await mkdir(path.join(root,'src'))
    await put('src/main.jsx','import {value} from "./App"; import "./theme.css"; document.title=value;')
    await put('src/App.tsx','export const value:string="before";')
    await put('src/theme.css','body{color:blue}')
    const edit=after=>run('Доработай сайт на React',()=>JSON.stringify({edits:[{path:'src/App.tsx',before:'"before"',after}]}))
    assert.equal((await edit('(')).role,'error')
    assert.match(await read('src/App.tsx'),/before/)
    const result=await edit('"after"')
    assert.equal(result.detail.tool,'site.open',result.content)
    assert.match(await (await fetch(pages[0])).text(),/__fc_app.css/)
    assert.match(await (await fetch(pages[0]+'__fc_app.js')).text(),/after/)
    const next=await run('Измени цвет кнопки',()=>JSON.stringify({edits:[
      {path:'src/theme.css',before:'blue',after:'green'}
    ]}))
    assert.equal(next.detail.tool,'site.open',next.content)
    assert.match(await (await fetch(pages[0]+'__fc_app.css')).text(),/green/)
    assert.equal((await buildSite(ctx,'src/main.jsx')).size,3)
  })
