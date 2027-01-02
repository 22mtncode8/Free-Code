// The JSX response is fixed. The chat, approval, pinned build, history and
// isolated browser preview are real. No installed Free Code profile is used.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startServer } from '../src/server.mjs'
import { reactFiles } from '../src/react-project.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const prompt='Создай на React каталог керамики «Тихая глина» с фильтрами и поиском.'
const imports=['import React, { useState } from "react"','import { createRoot } from "react-dom/client"']
const source=imports.join('\n')+`
const products=[["Чашки","Утро"],["Чашки","Закат"],["Вазы","Туман"]]
function Catalog(){
  const [type,choose]=useState("Все")
  const [query,search]=useState("")
  const items=products.filter(([kind,title])=>(type==="Все" || type===kind) && title.toLowerCase().includes(query.toLowerCase()))
  return <main>
    <style>{"body{margin:4vw;color:#382216;background:#faf4ea;font:18px system-ui}main{max-width:48rem;margin:auto}h1{font:2rem Georgia}button,input{font:inherit;padding:.45em;margin:0 .25em .6em 0;max-width:100%;box-sizing:border-box}button[aria-pressed=true]{color:white;background:#583616}"}</style>
    <h1>Тихая глина</h1>
    <input aria-label="Поиск" value={query} onChange={event=>search(event.target.value)}/>
    <div>{["Все","Чашки","Вазы"].map(kind=><button key={kind} aria-pressed={kind===type} onClick={()=>choose(kind)}>{kind}</button>)}</div>
    <ul>{items.map(([kind,title])=><li key={title}>{kind} · {title}</li>)}</ul>
  </main>
}
createRoot(document.getElementById("root")).render(<Catalog/>)`
const widths=[320,390,768,1440]
const errors=[],blocked=[],origins=new Set()
const meta=path.resolve('.local/fc08-meta')
await mkdir(meta,{recursive:true})
const shots=await mkdtemp(path.join(meta,'standalone-react-ui-'))
const temp=await realpath(tmpdir())
const home=await mkdtemp(path.join(temp,'fc-react-project-'))
let app,browser,page,preview,chat,turns=0
const report={fixture:true,widths:[],errors,blocked}
const capture=(name,tab=page)=>tab.screenshot({path:path.join(shots,name+'.png'),animations:'disabled',maskColor:'#444449',
  mask:[tab.locator('#approval .hint').first(),tab.locator('.site-link a')]})
async function checkFit(tab,selectors,width) {
  await tab.setViewportSize({width,height:820})
  const overflow=await tab.evaluate(async selectors=>{
    await document.fonts.ready
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))
    const issues=[]
    for (const selector of selectors) {
      const nodes=document.querySelectorAll(selector)
      if (!nodes.length) issues.push('missing '+selector)
      for (const el of nodes) {
        const {left,right}=el.getBoundingClientRect()
        if (!el.clientWidth || el.scrollWidth>el.clientWidth+1 || left < -1 || right>innerWidth+1)
          issues.push({selector,width:el.clientWidth,scroll:el.scrollWidth,left,right})
      }
    }
    return issues
  },selectors)
  assert.deepEqual(overflow,[],width+'px '+JSON.stringify(overflow))
}
try {
  app=await startServer({home,seed:{model:{model:'Пример 9B',context:8192},mode:'agent',effort:'medium',
    permissions:{read:'allow',write:'ask',launch:'ask',shell:'ask',web:'ask',browser:'deny'},
    routing:{enabled:false},projectContext:false,responseLanguage:'ru'},
    updates:{request:async()=>Response.json({tag_name:'v0.7.0'})},
    generate:async model=>{
      assert.ok(++turns<=4,'Unexpected extra turn')
      return model.structuredReply?'{"ok":true}':source
    }})
  const {store}=app.api
  store.set('modelWelcome',true)
  store.set('installed',['code','files'])
  chat=store.chats()[0].id
  const root=store.project(store.chat(chat).project).root
  const latest=()=>store.messages(chat).at(-1)
  assert.deepEqual(await readdir(root),[])
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']})
  const context=await browser.newContext({locale:'ru-RU',viewport:{width:390,height:820},reducedMotion:'reduce',serviceWorkers:'block'})
  context.setDefaultTimeout(20000)
  context.on('page',tab=>{
    tab.on('pageerror',error=>errors.push(error.message))
    tab.on('console',message=>{
      if(message.type()==='error')errors.push(message.text().replace(/\b[a-f\d]{64}\b/gi,'[redacted]'))
    })
  })
  origins.add(app.origin)
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(origins.has(url.origin))return route.continue()
    blocked.push(url.origin)
    return route.abort()
  })
  page=await context.newPage()
  await page.goto(app.url)
  await page.waitForSelector('.chat-row.active',{state:'attached'})
  const send=async()=>{
    await page.fill('#prompt',prompt)
    await page.press('#prompt','Enter')
    await page.waitForSelector('#approval[open]')
    const plan=await page.locator('#approval').innerText()
    assert.match(plan,/React DOM/)
    for(const file of reactFiles)assert.ok(plan.includes(file),file)
    assert.equal((await page.locator('#approval details pre').textContent()).trim(),source)
    assert.deepEqual(await readdir(root),[])
  }
  await send()
  await page.click('#approval [data-action=deny]')
  await page.waitForSelector('#send:not(.busy)')
  assert.equal(latest().detail.tool,'site.react')
  assert.equal(latest().detail.blocked,true)
  assert.deepEqual(await readdir(root),[])
  await send()
  for(const width of widths) {
    await checkFit(page,['html','#approval','#approval .body','#approval .actions'],width)
    await capture('approve-'+width)
  }
  await page.click('#approval [data-action=allow]')
  await page.waitForSelector('#send:not(.busy)',{timeout:240000})
  const message=latest()
  assert.equal(message.detail.tool,'site.react')
  assert.equal(message.detail.failed,false,message.content.slice(0,200))
  const result=JSON.parse(message.content)
  assert.match(result.path,/^react-[1-9]\d*\/preview\.html$/)
  const folder=path.dirname(result.path)
  assert.equal(result.source,folder+'/main.jsx')
  assert.deepEqual((await readdir(path.join(root,folder))).sort(),[...reactFiles].sort())
  assert.equal((await readFile(path.join(root,result.source),'utf8')).trim(),source)
  const card='.message.tool:has(.site-result)'
  const link=page.locator(card+' .site-actions a.primary')
  await link.waitFor()
  const url=await link.getAttribute('href')
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}\/$/)
  assert.notEqual(new URL(url).origin,app.origin)
  assert.ok([...app.api.previews.entries.values()].some(entry=>entry.site.url===url))
  origins.add(new URL(url).origin)
  for(const width of widths){
    await checkFit(page,['html','#thread',card,card+' .results',card+' .site-result',card+' .site-actions',card+' .toolbar'],width)
    await page.locator('#thread').evaluate(el=>{el.scrollTop=el.scrollHeight})
    await capture('card-'+width)
  }
  await page.click(card+' [data-action=preview][data-id="'+result.source+'"]')
  assert.equal((await page.locator('#dialog[open] pre.preview').textContent()).trim(),source)
  await page.click('#dialog [data-action=close]')
  await page.click(card+' [data-action=task-history]')
  await page.waitForSelector('#dialog[open] .task-history')
  const names=await page.locator('.task-history [data-file] summary strong').allTextContents()
  assert.deepEqual(names.sort(),reactFiles.map(name=>folder+'/'+name).sort())
  await page.waitForSelector('#undo-history')
  await capture('history')
  await page.click('#dialog [data-action=close]')
  const opened=context.waitForEvent('page')
  const loaded=context.waitForEvent('response',response=>response.url()===url)
  await link.click()
  preview=await opened
  await preview.waitForSelector('main h1')
  assert.equal(preview.url(),url)
  assert.equal(await preview.title(),'Тихая глина')
  assert.equal(await preview.evaluate(()=>window.opener===null),true)
  assert.match((await loaded).headers()['content-security-policy'],/frame-ancestors 'none'/)
  assert.match(await preview.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'),/default-src 'none'/)
  const credits=await preview.locator('#fc-design-notices').evaluate(template=>template.content.textContent)
  for(const name of ['react@','react-dom@','scheduler@'])assert.ok(credits.includes(name))
  const items=preview.locator('main li')
  const search=preview.getByRole('textbox',{name:'Поиск'})
  for(const width of widths) {
    await checkFit(preview,['html','main'],width)
    assert.equal(await items.count(),3)
    await capture('preview-'+width,preview)
    await search.focus()
    await preview.keyboard.press('Tab')
    await preview.keyboard.press('Tab')
    assert.equal(await preview.locator(':focus').innerText(),'Чашки')
    await preview.keyboard.press('Enter')
    assert.equal(await items.count(),2)
    await search.fill('УтРО')
    assert.deepEqual(await items.allTextContents(),['Чашки · Утро'])
    await capture('filter-'+width,preview)
    await preview.getByRole('button',{name:'Вазы'}).click()
    assert.equal(await items.count(),0)
    await search.fill('')
    assert.deepEqual(await items.allTextContents(),['Вазы · Туман'])
    await preview.getByRole('button',{name:'Все'}).click()
    assert.equal(await items.count(),3)
    report.widths.push({width,counts:[3,2,1,0,1,3]})
  }
  await preview.close()
  await page.reload()
  await link.waitFor()
  await page.locator(card+' [data-action=preview][data-id="'+result.source+'"]').waitFor()
  assert.equal(await page.locator('#approval[open]').count(),0)
  // Revoking file access must hide the card and invalidate the existing URL.
  store.configure({permissions:{...store.config().permissions,read:'deny'}})
  const denied=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(5000)})
  assert.equal(denied.status,403)
  await page.reload()
  await page.waitForSelector('#thread .message.tool')
  assert.equal(await page.locator('.site-result,#thread [data-action=preview]').count(),0)
  assert.deepEqual(blocked,[])
  assert.deepEqual(errors,[])
  Object.assign(report,{success:true,turns,files:names,deniedWithoutWrites:true,previewSeparateOrigin:true,
    noOpener:true,offlinePolicy:true,readRevoked:denied.status,credits:['react','react-dom','scheduler']})
  console.log('PASS React chat · denial · approval · pinned build · source · 6 history entries · private preview · keyboard and pointer · 4 widths · zero external browser requests')
} catch (error) {
  if(errors.length)console.error(errors)
  if(chat)console.error(app.api.store.messages(chat).map(m=>[m.role,m.detail?.tool,m.content.slice(0,160)]))
  if(page && !page.isClosed())await capture('failure').catch(()=>{})
  throw error
} finally {
  console.log(path.relative(process.cwd(),shots))
  await writeFile(path.join(shots,'report.json'),JSON.stringify(report,null,2))
  await browser?.close()
  await app?.close()
  const resolved=await realpath(home)
  assert.ok(resolved===home && path.dirname(home)===temp && /^fc-react-project-[\w-]{6}$/.test(path.basename(home)))
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
