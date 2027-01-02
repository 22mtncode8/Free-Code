import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { catalog } from '../src/catalog.mjs'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { paths } from '../src/paths.mjs'
import { plans, setupPlugin } from '../src/setup/index.mjs'
import { withPinnedSiteDependencies } from '../src/site-dependencies.mjs'
import { inspectSource } from '../src/plugins/quality.mjs'
import { designPlugins, designBrief, embedDesignAssets } from '../src/plugins/design-sources.mjs'
import { pluginAllowed } from '../public/capabilities.mjs'
import { licenses } from '../public/design-sources-licenses.mjs'
import { sources, count, availableCount, items, search, findItem, reference, iconSvg } from '../public/design-sources-lib.mjs'
import { addItem, undoItem } from '../src/design-sources/install.mjs'
import { locks } from '../src/design-sources/resources.mjs'
import { fetchBit } from '../src/design-sources/react.mjs'

async function fixture(t) {
  const home=await realpath(await mkdtemp(path.join(os.tmpdir(),'fc-design-test-')))
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}))
  const root=path.join(home,'Проект 1')
  await mkdir(root)
  const signal=AbortSignal.timeout(15000)
  return {root,home,projectId:'test',signal,...paths(root),assertSiteAccess:()=>signal.throwIfAborted()}
}

test('six advanced plugins use the catalog, setup and approval gates',async()=>{
  assert.equal(designPlugins.length,6)
  for (const p of designPlugins) {
    assert.ok(catalog.includes(p))
    assert.ok(plans[p.id])
    assert.equal(pluginAllowed({model:'test-0.5b'},p.id),false)
    assert.equal(pluginAllowed({model:'test-9b'},p.id),true)
    assert.deepEqual(await setupPlugin(p.id,{signal:AbortSignal.timeout(2000),config:{paths:{}},home:os.tmpdir()}),{component:''})
    const [look,add,undo]=p.tools
    const result=await look.run({query:''})
    assert.equal(result.total,count(p.id))
    assert.equal(result.available,availableCount(p.id))
    assert.deepEqual(look.permissions,['read'])
    assert.ok(add.alwaysAsk && undo.alwaysAsk && undo.permissions.includes('remove'))
    assert.match(sources[p.id].rev,/^[a-f\d]{40}$/)
    assert.match(licenses[p.id],/Copyright/)
  }
  assert.equal(count('lucide'),2228)
  assert.equal(count('awesome'),134)
  assert.equal(count('reactbits'),242)
  assert.equal(availableCount('reactbits'),21)
})

test('bilingual search returns validated icon geometry and bounded design tokens',()=>{
  for (const [id,q,expect] of [['awesome','эппл','apple'],['awesome','Tesla','tesla'],['lucide','ремонт','wrench'],
    ['lucide','иконка поиска','search'],['lucide','coffee','coffee'],['reactbits','градиент','GradientText'],
    ['reactbits','Blur Text','BlurText'],['radix','вкладки','tabs'],['motion','жесты','gesture'],['shadcn','карточка','card']]) {
    assert.equal(search(id,q,1)[0]?.name,expect,q)
  }
  for (const item of items.awesome) {
    assert.ok(item.palette.length && item.palette.every(c=>/^[a-f\d]{6}$/.test(c)))
    assert.doesNotMatch(reference(item,true),/<|http:|https:|system prompt/i)
  }
  for (const item of items.lucide) {
    const svg=iconSvg(item.name)
    assert.doesNotMatch(svg,/<(?:script|use|image|foreignObject)|\son\w+=|url\(|href=/i)
    assert.match(svg,/aria-hidden="true"/)
  }
  assert.match(iconSvg('coffee','A"><script>'),/A&quot;&gt;&lt;script&gt;/)
  assert.throws(()=>iconSvg('__proto__'))
})

test('selected SVG only, complete notices, refusal to overwrite and recoverable rollback',async t=>{
  const ctx=await fixture(t)
  const args={item:'coffee',label:'Чашка кофе'}
  const installed=await addItem('lucide',args,ctx)
  assert.deepEqual(installed.files,['coffee.svg','THIRD_PARTY_NOTICES'])
  const file=await ctx.input(installed.path+'/coffee.svg')
  assert.match(await readFile(file,'utf8'),/aria-label="Чашка кофе"/)
  const notices=await readFile(await ctx.input(installed.path+'/THIRD_PARTY_NOTICES'),'utf8')
  for (const term of [sources.lucide.rev,'Lucide Icons','icons/coffee.svg','Feather','ISC License']) assert.ok(notices.includes(term))
  await assert.rejects(addItem('lucide',args,ctx),/уже существует/)
  const undo=await undoItem('lucide',args,ctx)
  await assert.rejects(ctx.input(installed.path+'/coffee.svg'))
  await ctx.input(undo.recovery+'/coffee.svg')
  await addItem('lucide',args,ctx)
  await writeFile(file,'custom')
  await assert.rejects(undoItem('lucide',args,ctx),/изменён/)
  assert.equal(await readFile(file,'utf8'),'custom')
  const reference=await addItem('awesome',{item:'Tesla'},ctx)
  assert.match(await readFile(await ctx.input(reference.path+'/palette.css'),'utf8'),/#3e6ae1/)
})

test('no links, arbitrary targets, edited folders, revoked rights or Telegram dependency installs',async t=>{
  const ctx=await fixture(t)
  await assert.rejects(addItem('awesome',{item:'../../escape'},ctx))
  await assert.rejects(addItem('reactbits',{item:'TextType'},ctx),/вручную/)
  await assert.rejects(addItem('reactbits',{item:'BlurText'},{...ctx,telegram:true}),/на ПК/)
  const revoked={...ctx,assertSiteAccess:()=>{throw Error('denied')}}
  await assert.rejects(addItem('lucide',{item:'coffee'},revoked),/denied/)
  await ctx.folder('fc-design',true)
  const out=path.join(ctx.home,'outside')
  await mkdir(out)
  await symlink(out,path.join(ctx.root,'fc-design','lucide'),process.platform==='win32'?'junction':'dir')
  await assert.rejects(addItem('lucide',{item:'coffee'},ctx),/симлинки/)
  await assert.rejects(readFile(path.join(out,'coffee','coffee.svg')))
})

test('registry responses and npm locks fail closed before untrusted code or packages can run',async t=>{
  const bit=findItem('reactbits','GradientText')
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.match(url,/^https:\/\/raw\.githubusercontent\.com\/DavidHDev\/react-bits\/[a-f0-9]{40}\/public\/r\/GradientText-JS-CSS\.json$/)
    assert.equal(options.redirect,'error')
    return new Response('{"files":[]}')
  })
  await assert.rejects(fetchBit(bit,AbortSignal.timeout(2000)),/сумма/)
  for (const [key,value] of [['integrity','sha512-invalid'],['resolved','file:///tmp/package'],['version','latest']]) {
    const copy=structuredClone(locks.react)
    copy.packages['node_modules/react'][key]=value
    await assert.rejects(withPinnedSiteDependencies(copy,AbortSignal.timeout(2000),()=>assert.fail()))
  }
})

const page='<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Верстак</title></head><body><main><h1>Верстак</h1><p>Ремонт мебели и реставрация дерева.</p></main></body></html>'
const request='Создай сайт мастерской «Верстак» в стиле Apple с иконкой Lucide wrench и анимацией заголовка. Не открывай страницу.'
test('offline embedding skips raw text, does not insert JSX and carries attribution',()=>{
  const assets=designBrief(request,['awesome','lucide','motion'])
  const marked=page.replace('<p>','<span data-fc-icon="wrench"></span><p>').replace('<main>','<script>const text="<h1>"</script><main>')
  const html=embedDesignAssets(marked,assets)
  assert.match(html,/<span data-fc-icon="wrench"><svg/)
  assert.match(html,/const text="<h1>"/)
  assert.match(html,/prefers-reduced-motion/)
  assert.match(html,/THIRD_PARTY_NOTICES/)
  assert.match(html,/VoltAgent/)
  assert.match(html,/Lucide Icons/)
  assert.doesNotMatch(html,/\.jsx|src="https:|<link/)
  assert.deepEqual(inspectSource('index.html',html,{standalone:true}).errors,[])
  assert.equal(embedDesignAssets(html,assets),html)
  assert.equal(embedDesignAssets(page,designBrief(request,[])),page)
  assert.equal(embedDesignAssets(page,designBrief('Без иконок и без анимации',['lucide','motion'])),page)
})

test('the real standalone generation path embeds local assets with a scripted model response',async t=>{
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-design-agent-'))
  const store=await openStore(home,{model:{model:'fixture-9b',context:8192},projectContext:false,
    permissions:{read:'allow',write:'allow',launch:'deny',browser:'deny',shell:'deny',web:'deny'}})
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  store.set('installed',['files','code','lucide','awesome','motion'])
  const chat=store.chats()[0].id,root=store.projects()[0].root
  const prompts=[]
  const agent=new Assistant(store,catalog,async(model,messages)=>{
    prompts.push(messages.at(-1).content)
    return model.structuredReply==='sourceReview'?'{"ok":true}':page
  })
  await agent.run({chat,plain:true,text:request,create:{path:'index.html',website:true}},event=>{
    if (event.type==='approval') agent.approvals.decide(event.id,true)
  },AbortSignal.timeout(12000))
  assert.match(prompts[0],/Design cues only/)
  assert.doesNotMatch(prompts[0],/data-fc-icon|<span/)
  assert.ok(prompts.some(p=>p.includes('data-fc-icon="wrench"')))
  const html=await readFile(path.join(root,'index.html'),'utf8')
  assert.match(html,/data-lucide="wrench"/)
  assert.match(html,/THIRD_PARTY_NOTICES/)
})
