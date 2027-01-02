// Check the browser card against a real temporary project, preview server
// and isolated Chrome capture. Only the model's HTML response is scripted.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {startServer} from '../src/server.mjs'
import {languages} from '../public/languages.mjs'

const html='<!doctype html><html lang="ru"><meta charset="utf-8"><title>Орбита</title>'+
  '<style>body{margin:0;color:white;background:radial-gradient(circle at 75% 55%,#c9a6ff 0,#7260ab 15%,#292445 30%,#100e20 54%);font:20px system-ui;height:100vh}'+
  'nav{padding:42px 8%;border-bottom:1px solid #ffffff44;letter-spacing:7px}article{padding:10% 8%}h1{font-size:84px;font-weight:550;letter-spacing:-4px;line-height:1.04;margin:0 0 42px}p{color:#d3d0e0}</style>'+
  '<nav>ОРБИТА</nav><article><h1>Планетарий<br>под звёздами</h1><p>Наблюдаем ночное небо вместе</p></article></html>'
const {chromium}=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(os.tmpdir(),'fc-site-result-'))
const shots=process.env.FREE_CODE_SHOTS
const errors=[],requests=[]
const gate=Promise.withResolvers()
let app,browser,page,unsafe=false
try {
  if(shots) await mkdir(shots,{recursive:true})
  const permissions={read:'allow',write:'allow',launch:'allow',web:'allow',browser:'allow'}
  app=await startServer({home,seed:{permissions,responseLanguage:'ru',projectContext:false,model:{model:'Пример 9B',context:8192}},
    generate:async()=>html})
  const {api}=app,{store}=api
  // Exercise the file card's automatic capture. A separate site.open event
  // has an explicit capture flag and must not launch the user's desktop.
  api.previews.launch=async()=>assert.fail('Unexpected desktop launch in an isolated screenshot test')
  store.set('modelWelcome',true)
  const chat=store.chats()[0].id,root=store.projects()[0].root
  const stream=api.stream.bind(api),call=api.call.bind(api)
  api.stream=async(input,...args)=>{
    await stream(input,...args)
    if(input.op==='run') await gate.promise
  }
  api.call=async(input,...args)=>{
    if(input.op==='sitePreview') {
      requests.push(input)
      if (unsafe) return {url:'https://example.invalid/',entry:'index.html'}
    }
    return call(input,...args)
  }
  browser=await chromium.launch({channel:'chrome',headless:true})
  const context=await browser.newContext({locale:'ru-RU',viewport:{width:1366,height:900},reducedMotion:'reduce'})
  await context.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}}))
  page=await context.newPage()
  page.setDefaultTimeout(45000)
  page.on('pageerror',err=>errors.push(err.message))
  const card=page.locator('.site-result:visible')
  const link=card.locator('.site-link a')
  const button=kind=>card.locator('[data-site="'+kind+'"]')
  const shot=async name=>{
    if(!shots)return
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({path:path.join(shots,'Free-Code-site-result'+name+'.png')})
  }
  const image=()=>page.waitForFunction(()=>document.querySelector('.site-result[aria-busy=false] .site-shot img')?.naturalWidth===1280)
  async function reload(patch) {
    store.configure(patch)
    await page.reload()
    await page.waitForSelector('.message.tool')
    await page.waitForSelector('.chat-row.active',{state:'attached'})
  }
  await page.goto(app.url)
  await page.click('[data-action=idea][data-id=site]')
  await page.fill('#create-form textarea','Создай страницу планетария. Не открывай страницу.')
  await page.click('#create-form [type=submit]')
  await page.waitForSelector('.message.tool')
  assert.equal(await card.count(),0)
  assert.equal(requests.length,0)
  gate.resolve()
  await image()
  assert.match(await readFile(path.join(root,'index.html'),'utf8'),/Планетарий/)
  assert.equal(requests.length,1)
  assert.equal(requests[0].capture,true)
  assert.equal(requests[0].confirmed,false)
  const url=await link.getAttribute('href')
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}\/$/)
  assert.notEqual(new URL(url).origin,app.origin)
  assert.equal(await card.locator('[data-action=forge]').count(),1)
  await shot('')
  await page.setViewportSize({width:390,height:844})
  await shot('-mobile')
  await page.setViewportSize({width:1366,height:900})
  await button('copy').click()
  assert.equal(await page.evaluate(()=>window.copied),url)
  await button('zoom').click()
  await page.waitForSelector('#dialog img.preview')
  await page.keyboard.press('Escape')
  const [popup]=await Promise.all([page.waitForEvent('popup'),card.locator('a.primary').click()])
  assert.match(await popup.innerText('body'),/Планетарий/)
  assert.ok(await popup.evaluate(()=>window.opener===null))
  await popup.close()
  const previous=await card.locator('img').getAttribute('src')
  await writeFile(path.join(root,'index.html'),html.replace('Планетарий','Новая страница'))
  await button('refresh').click()
  await image()
  assert.ok(previous!==await card.locator('img').getAttribute('src'))
  assert.match(await (await fetch(await link.getAttribute('href'))).text(),/Новая страница/)
  assert.equal(requests.length,2)
  await api.previews.clear()
  const latest=store.add(chat,'tool','OK',{tool:'code.edit',path:'index.html'})
  store.add(chat,'tool','Fail',{tool:'code.edit',path:'index.html',failed:true})
  store.add(chat,'tool','OK',{tool:'files.read',path:'index.html'})
  await reload({permissions:{...permissions,read:'ask',browser:'ask'}})
  await button('read').waitFor()
  assert.equal(requests.length,2)
  assert.equal(await card.count(),1)
  await button('read').click()
  await button('capture').waitFor()
  assert.ok(url!==await link.getAttribute('href'))
  assert.equal(requests.length,3)
  assert.deepEqual(requests.at(-1),{op:'sitePreview',chat,seq:latest.seq,capture:false,confirmed:true})
  await button('capture').click()
  await image()
  assert.deepEqual(requests.at(-1),{op:'sitePreview',chat,seq:latest.seq,capture:true,confirmed:true})
  assert.ok(!JSON.stringify(store.messages(chat)).includes('data:image/jpeg'))
  await page.setViewportSize({width:320,height:750})
  await reload({permissions:{...permissions,web:'deny'}})
  await link.waitFor()
  assert.equal(await button('capture').count(),0)
  assert.equal(await card.locator('[data-action=forge]').count(),0)
  assert.equal(requests.at(-1).capture,false)
  assert.match(await card.innerText(),/Снимок недоступен/)
  const before=requests.length
  await reload({mode:'chat',permissions})
  assert.equal(await card.count(),0)
  await reload({mode:'agent',permissions:{...permissions,read:'deny'}})
  assert.equal(await card.count(),0)
  assert.equal(requests.length,before)
  await reload({mode:'readonly',permissions})
  await link.waitFor()
  assert.equal(requests.at(-1).capture,false)
  assert.equal(await button('capture').count(),0)
  assert.equal(await card.locator('[data-action=forge]').count(),0)
  for(const [id,,language] of languages) {
    if(!language) continue
    await reload({responseLanguage:id,mode:'agent',permissions:{...permissions,launch:'ask'}})
    await button('capture').waitFor()
    assert.equal(requests.at(-1).confirmed,false)
    assert.equal(requests.at(-1).capture,false)
    const result=await card.evaluate(el=>[el.clientWidth,el.scrollWidth,el.querySelector('strong').innerText])
    assert.ok(result[0]+1>=result[1],id+' '+result)
    assert.ok(result[2].length>0)
    if(id==='en') assert.match(await card.innerText(),/Allow browser and take screenshot/)
  }
  unsafe=true
  await reload({responseLanguage:'ru'})
  await card.locator('[role=status]:not(:has(.spinner))').waitFor()
  assert.equal(await card.locator('a').count(),0)
  assert.equal(await card.locator('[data-action=forge]').count(),0)
  assert.deepEqual(errors,[])
  console.log('Site result: real HTML, local link, screenshot, refresh, last edit, access controls, URL validation and 17 languages OK')
} catch(error) {
  console.error('Test UI',await page?.locator('body').innerText().then(s=>s.replace(/[0-9a-f]{64}/g,'…').slice(-980)).catch(()=>''),requests.slice(-3),errors)
  throw error
} finally {
  gate.resolve()
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
