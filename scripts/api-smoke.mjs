// Full UI and local API, isolated database. Only the outbound HTTPS transport
// is simulated. No live provider, account or model weights are required.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import https from 'node:https'
import { Readable } from 'node:stream'
import { startServer } from '../src/server.mjs'
import { languages } from '../public/languages.mjs'
import { apiStrings } from '../public/api-strings.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(tmpdir(),'fc-api-ui-'))
const shots=process.env.FREE_CODE_SHOTS
if(shots) await mkdir(shots,{recursive:true})
const key='dummy-ui-key-free-code', replacement='dummy-key-rotated'
const original=https.request
const calls=[]
https.request=(url,options,resolve)=>{
  const req=new EventEmitter()
  req.setTimeout=()=>{}
  req.end=body=>{
    const token=options.headers.Authorization
    calls.push({url,token,body})
    const bad=token==='Bearer rejected-dummy'
    const result=bad?JSON.stringify({error:{message:token}}):url.endsWith('/models') ?
      JSON.stringify({data:[{id:'example-chat'},{id:'example-vision'},{id:'<img id="unsafe">'}]}) :
      'data: '+JSON.stringify({choices:[{delta:{content:'Ответ через API'}}]})+'\n\ndata: [DONE]\n\n'
    const res=Readable.from([result])
    res.statusCode=bad?401:200
    resolve(res)
  }
  return req
}
syncBuiltinESMExports()
let app,browser
try {
  app=await startServer({home,seed:{responseLanguage:'ru',model:{model:'local-chat'},mode:'agent',taskMode:'continuous',
    routing:{enabled:true,code:{model:'local-code'}}}})
  const store=app.api.store
  store.set('modelWelcome',true)
  const before=store.config()
  assert.equal(before.taskMode,'continuous')
  const locales=languages.map(([id])=>id).filter(id=>id!=='auto' && id!=='custom')
  for(const row of apiStrings) {
    assert.equal(row.length,locales.length,row[0])
    assert.ok(row.every(text=>text.trim()))
  }
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage({locale:'ru-RU',viewport:{width:1280,height:840},reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  page.setDefaultTimeout(16000)
  const click=name=>page.click('[data-action="'+name+'"]')
  const wait=selector=>page.waitForSelector(selector)
  const shot=async name=>{if(shots) await page.screenshot({path:path.join(shots,name+'.png')})}
  async function hub() {
    await page.waitForSelector('.chat-row.active',{state:'attached'})
    await page.click('#model')
    if(!await page.locator('.api-hub').count()) await click('api-hub')
    await wait('.api-hub form')
  }
  async function save() {
    await page.click('#api-key-form [type=submit]')
    await wait('#api-use-form')
  }
  async function noKey() {
    const state=JSON.stringify(app.api.state())
    const html=await page.evaluate(()=>document.body.innerHTML+JSON.stringify(localStorage)+JSON.stringify(sessionStorage))
    for(const secret of [key,replacement,'rejected-dummy']) {
      assert.ok(!state.includes(secret))
      assert.ok(!html.includes(secret))
    }
    assert.equal(await page.locator('#unsafe').count(),0)
  }
  await page.goto(app.url)
  await hub()
  await wait('#api-key')
  assert.equal(await page.getAttribute('#api-key','type'),'password')
  assert.equal(await page.getAttribute('#api-key','name'),null)
  await shot('Free-Code-api-setup')
  await page.fill('#api-key',key)
  await page.click('[name=service][value=custom]+span')
  assert.equal(await page.inputValue('#api-key'),'')
  await page.fill('#api-base','http://127.0.0.1:7000')
  await page.fill('#api-key',key)
  await click('api-list')
  await wait('.api-hub [role=status].danger')
  assert.equal(calls.length,0)
  await page.click('[name=service][value=openai]+span')
  await page.fill('#api-key','rejected-dummy')
  await click('api-list')
  await wait('.api-hub [role=status]:has-text("401")')
  await noKey()
  await page.fill('#api-key',key)
  await click('api-list')
  await wait('#api-catalog')
  await page.selectOption('#api-catalog','example-vision')
  await save()
  await noKey()
  assert.equal(store.config().model.model,'local-chat')
  assert.equal(await page.inputValue('#api-catalog'),'example-vision')
  assert.equal(await page.isDisabled('#api-use-form [type=submit]'),true)
  await page.check('#api-vision')
  assert.match(await page.innerText('#api-data'),/вывод терминала, данные из браузера и снимки экрана/)
  await page.check('#api-consent')
  await page.click('[name=capability][value=top]+span')
  assert.equal(await page.isChecked('#api-consent'),false)
  await page.check('#api-consent')
  await shot('Free-Code-api-model')
  await page.click('#api-use-form [type=submit]')
  await page.waitForSelector('#dialog',{state:'hidden'})
  const connected=store.config()
  assert.equal(connected.model.model,'example-vision')
  assert.equal(connected.model.provider,'remote')
  assert.equal(connected.model.capability,'top')
  assert.equal(connected.model.vision,true)
  assert.equal(connected.taskMode,'normal')
  assert.equal(calls.filter(call=>call.url.endsWith('/chat/completions')).length,0)
  assert.deepEqual(connected.routing,{enabled:false,analysis:null,code:null,vision:null})
  await page.fill('#prompt','Проверка подключения')
  await page.click('#send')
  await wait('.message.assistant:has-text("Ответ через API")')
  assert.equal(calls.at(-1).url,'https://api.openai.com/v1/chat/completions')
  assert.equal(calls.at(-1).token,'Bearer '+key)
  assert.ok(!calls.at(-1).body.includes(key))
  await hub()
  await wait('#api-active')
  await shot('Free-Code-api-active')
  await click('api-edit')
  assert.equal(await page.inputValue('#api-key'),'')
  await page.fill('#api-key',replacement)
  await save()
  await click('api-list')
  await wait('#api-catalog')
  assert.equal(calls.at(-1).token,'Bearer '+replacement)
  await click('api-disconnect')
  await page.waitForSelector('#api-active',{state:'detached'})
  assert.deepEqual(store.config().model,before.model)
  assert.deepEqual(store.config().routing,before.routing)
  await click('api-add')
  await page.click('[name=service][value=custom]+span')
  await page.fill('#api-base','https://gateway.example.test/v1/chat/completions')
  await page.fill('#api-name','API <img id="unsafe">')
  await page.fill('#api-key',key)
  await save()
  assert.equal(await page.locator('#api-profile option').count(),2)
  await noKey()
  await page.fill('#api-model','provider/model')
  await page.check('#api-consent')
  assert.equal(await page.isEnabled('#api-use-form [type=submit]'),true)
  await click('api-delete')
  await click('confirm')
  await wait('#api-use-form')
  assert.equal(apiCount(),1)
  await noKey()
  for (const [i,id] of locales.entries()) {
    store.configure({responseLanguage:id,theme:i%2?'light':'dark'})
    await page.reload()
    await hub()
    await wait('#api-use-form')
    if(id!=='ru') assert.doesNotMatch(await page.innerText('.api-hub'),/Разрешаю отправлять|Получить список моделей/)
    for(const stage of ['saved','add']) {
      if(stage==='add') {await click('api-add'); await wait('#api-key-form')}
      for(const width of [1280,640,390,320]) {
        await page.setViewportSize({width,height:width>800?840:760})
        const bad=await page.evaluate(()=>[...document.querySelectorAll(
          '#dialog,.body,.api-hub,.api-hub form,.api-card,.api-options,.api-hub .field,.api-hub button,.api-options span'
        )].filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.className || el.tagName))
        if(bad.length) errors.push({id,width,stage,bad})
        if(id==='ru' && width===390) await shot('Free-Code-api-'+stage+'-mobile')
      }
    }
  }
  assert.deepEqual(errors,[])
  assert.ok(calls.every(request=>request.url.startsWith('https://api.openai.com/v1/')))
  console.log('API UI · ephemeral profile, masked input, catalogue, consent, chat, key rotation, local restore, deletion · 17 locales × 4 widths × 2 screens OK')
  function apiCount() {return app.api.state().remote.profiles.length}
} finally {
  https.request=original
  syncBuiltinESMExports()
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
