// Real browser, local server, settings and credential storage. The outbound
// provider HTTPS transport and the optional screenshot PC are fixtures.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { Readable } from 'node:stream'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startServer } from '../src/server.mjs'
import { cloudProviders } from '../public/cloud-catalog.mjs'
import { recommend, recommendedTier } from '../src/setup/model-set.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(tmpdir(),'fc-cloud-ui-'))
const shots=process.env.FREE_CODE_SHOTS
if(shots) await mkdir(shots,{recursive:true})
const calls=[],problems=[],requests=[]
const firstFallback=Promise.withResolvers()
const original=https.request
https.request=(url,options,resolve)=>{
  const req=new EventEmitter()
  req.setTimeout=()=>{}
  req.end=body=>{
    const host=new URL(url).hostname
    const service={'openrouter.ai':'openrouter','api.groq.com':'groq',
      'generativelanguage.googleapis.com':'google','api.z.ai':'zai','integrate.api.nvidia.com':'nvidia'}[host]
    assert.ok(service)
    const auth=options.headers.Authorization
    assert.match(auth,/^Bearer fixture-(denied|accepted[0-5])$/)
    calls.push(url)
    let status=200,headers={},data
    if(auth==='Bearer fixture-denied') {
      status=401
      data=JSON.stringify({error:{message:auth}})
    } else if(url.endsWith('/key')) data=JSON.stringify({data:{is_free_tier:true}})
    else if(url.endsWith('/models')) {
      const models=cloudProviders.find(p=>p.id===service).models.map(m=>({id:m.id}))
      if(service==='google')for(const model of models)model.id='models/'+model.id
      // The second OpenRouter key has access to Gemma only.
      if(auth==='Bearer fixture-accepted1') models.shift()
      data=JSON.stringify({data:[...models,{id:'paid/not-eligible'}]})
    } else {
      assert.ok(url.endsWith('/chat/completions'))
      const payload=JSON.parse(body)
      assert.ok(!body.includes('fixture-'))
      requests.push({service,payload})
      if(service==='openrouter') {
        status=429
        headers={'retry-after':'120'}
        data=JSON.stringify({error:{message:auth}})
      } else {
        const chunk={model:payload.model,choices:[{delta:{content:'Ответ резервной модели'}}]}
        data='data: '+JSON.stringify(chunk)+'\n\ndata: [DONE]\n\n'
      }
    }
    const res=Readable.from([data])
    res.statusCode=status
    res.headers=headers
    if(service==='groq' && url.endsWith('/chat/completions') && requests.length===2)
      firstFallback.promise.then(()=>resolve(res))
    else resolve(res)
  }
  return req
}
syncBuiltinESMExports()
let app,browser
try {
  app=await startServer({home,seed:{responseLanguage:'ru'},updates:{request:async()=>{throw Error('offline')}}})
  const {api}=app
  const get=api.call.bind(api)
  const recommended=await get({op:'recommendations'})
  if(shots) {
    // Capture a fresh PC with a fictional folder rather than a local user name.
    const free=80*1024**3
    Object.assign(recommended.hardware,{freeDiskBytes:free,ramBytes:16*1024**3,freeRamBytes:12*1024**3,
      d3d12:false,gpus:[],vulkan:null,threads:8})
    recommended.folders=[{id:'profile',online:true,free,path:'D:\\Models'}]
    recommended.folderId=recommended.defaultFolder='profile'
    recommended.presets=recommend(recommended)
    recommended.recommended=recommendedTier(recommended,recommended.presets)
  }
  const saved=()=>api.state().remote.cloud
  const profiles=()=>api.state().remote.profiles
  api.call=async(input,...args)=>{
    if(input.op==='recommendations') return recommended
    const result=await get(input,...args)
    if(input.op==='state') {
      result.starter=true
      result.welcome=!api.store.get('modelWelcome')
    }
    return result
  }
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage({locale:'ru-RU',viewport:{width:1280,height:840},reducedMotion:'reduce'})
  page.setDefaultTimeout(20000)
  page.on('pageerror',error=>problems.push(error.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==new URL(app.url).origin) {
      problems.push('Unexpected browser request to '+url.origin)
      return route.abort()
    }
    if(url.pathname==='/hf-search') return route.fulfill({json:{models:[]}})
    return route.continue()
  })
  const click=name=>page.click('#dialog [data-action="'+name+'"]')
  const wait=selector=>page.waitForSelector(selector)
  const submit='#cloud-plan button[type=submit]'
  async function shot(name) {
    if(shots) await page.locator('#dialog').screenshot({path:path.join(shots,name+'.png')})
  }
  async function sizes(name) {
    for(const width of [1280,768,640,390,320]) {
      await page.setViewportSize({width,height:width>700?840:760})
      const bad=await page.evaluate(()=>[...document.querySelectorAll(
        '#dialog,.body,.model-nav,.model-nav button,.welcome-choice,#cloud-plan,.cloud-key-row,.cloud-model-row,.cloud-check'
      )].filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>[el.className,el.scrollWidth,el.clientWidth]))
      assert.deepEqual(bad,[],name+' · '+width+' · '+JSON.stringify(bad))
      if(width===1280 || width===320) await shot(name+'-'+width)
    }
    await page.setViewportSize({width:1280,height:840})
  }
  async function pane() {
    await page.click('#model')
    if(await page.locator('#popover .cloud-picker:visible').count())await page.click('#popover [data-action=cloud-mode]')
    if(!await page.locator('#cloud-plan').count()) await click('cloud-mode')
    await wait('#cloud-plan')
  }
  async function closed() {
    await page.waitForSelector('#dialog',{state:'hidden'})
    assert.doesNotMatch(await page.evaluate(()=>document.body.innerHTML+JSON.stringify(localStorage)+JSON.stringify(sessionStorage)),/fixture-accepted/)
  }
  for(const lang of ['en','ru']) {
    await page.goto('about:blank')
    api.store.set('modelWelcome',false)
    api.store.configure({responseLanguage:lang})
    await page.goto(app.url)
    await wait('.welcome-choices').catch(async e=>{
      console.error(problems,await page.textContent('#dialog'))
      throw e
    })
    assert.match(await page.innerText('.welcome-choices'),lang==='ru'?/Рекомендуем новичкам/:/Best for beginners/)
    await sizes('start-'+lang)
    if(lang==='ru') {
      await page.focus('[data-action=welcome-local]')
      await page.keyboard.press('Enter')
      await wait('#model-set')
      if(shots) {
        await page.setViewportSize({width:1366,height:1080})
        assert.equal(await page.locator('#model-set select[name=folderId] option:checked').count(),1)
        assert.match(await page.locator('#model-set select[name=folderId]').innerText(),/D:\\Models/)
        await shot('picker-ru')
        await page.setViewportSize({width:1280,height:840})
      }
      await click('cloud-mode')
    } else await click('welcome-cloud')
    await wait('#cloud-plan')
    assert.equal(await page.getAttribute('#cloud-get','href'),cloudProviders[0].keysUrl)
    await sizes('cloud-'+lang)
    assert.equal(await page.isDisabled(submit),true)
    assert.deepEqual(calls,[])
  }
  await page.selectOption('#cloud-service','groq')
  await page.fill('#cloud-key','fixture-accepted0')
  await page.check('#cloud-consent')
  assert.equal(await page.isDisabled(submit),true)
  await page.check('#cloud-free')
  assert.equal(await page.isEnabled(submit),true)
  await page.selectOption('#cloud-service','openrouter')
  assert.equal(await page.inputValue('#cloud-key'),'')
  assert.equal(await page.isChecked('#cloud-consent'),false)
  assert.deepEqual(calls,[])
  await page.fill('#cloud-key','fixture-denied')
  await page.check('#cloud-consent')
  await page.click(submit)
  await wait('#cloud-plan [role=status]:has-text("HTTP 401")')
  assert.equal(saved(),null)
  const stale=await browser.newPage({locale:'ru-RU',viewport:{width:1280,height:840}})
  stale.on('pageerror',error=>problems.push(error.message))
  await stale.route('**/*',route=>new URL(route.request().url()).origin===app.origin?route.continue():route.abort())
  await stale.goto(app.url)
  // This second tab is intentionally opened before setup is committed. A
  // selected chat appears before its messages finish loading and the first-run
  // dialog opens. Wait for the dialog itself before dismissing it.
  await stale.waitForSelector('#dialog[open] .welcome-choices')
  await stale.keyboard.press('Escape')
  await stale.waitForSelector('#dialog',{state:'hidden'})
  const privateText='Только локальная проверка старой вкладки'
  await stale.fill('#prompt',privateText)
  await page.fill('#cloud-key','fixture-accepted0')
  await page.check('#cloud-consent')
  await page.click(submit)
  await closed()
  await stale.click('#send')
  await stale.waitForSelector('#notice:has-text("получателей")')
  assert.equal(await stale.inputValue('#prompt'),privateText)
  assert.equal(requests.length,0)
  assert.equal(api.store.messages(api.store.chats()[0].id).length,0)
  await stale.close()
  assert.equal(calls.length,3)
  assert.deepEqual(saved().routes.map(r=>r.model),cloudProviders[0].models.map(m=>m.id))
  await pane()
  for(const service of ['openrouter','groq']) {
    const total=profiles().length+1
    await page.click('.cloud-profiles summary')
    await page.selectOption('#cloud-service',service)
    await page.fill('#cloud-key','fixture-accepted'+(total-1))
    await click('cloud-add-key')
    await wait('.cloud-profile:nth-of-type('+total+')')
    assert.equal(await page.isChecked('#cloud-consent'),false)
  }
  await sizes('pool-ru')
  assert.equal(await page.locator('[data-cloud-model]:checked').count(),4)
  await page.check('#cloud-consent')
  assert.equal(await page.isDisabled(submit),true)
  await page.check('#cloud-free')
  assert.equal(await page.isEnabled(submit),true)
  await click('cloud-down')
  assert.equal(await page.isChecked('#cloud-consent'),false)
  await page.locator('[data-cloud-model]').last().uncheck()
  await page.check('#cloud-consent')
  await page.check('#cloud-free')
  await page.click(submit)
  await closed()
  assert.equal(saved().routes.length,3)
  assert.equal(saved().routes[0].model,cloudProviders[0].models[1].id)
  assert.equal(saved().routes[0].keyIds.length,2)
  assert.deepEqual(saved().routes[1].keyIds,[profiles()[0].id])
  assert.deepEqual(profiles()[1].models,[cloudProviders[0].models[1].id])
  assert.equal(saved().routes[2].keyIds.length,1)
  assert.doesNotMatch(JSON.stringify(api.state()),/fixture-/)
  if(process.platform==='win32') {
    const rows=api.store.get('apiProfiles')
    assert.ok(rows.every(r=>r.sealed && !r.key))
    assert.doesNotMatch(JSON.stringify(rows),/fixture-/)
  }
  assert.equal(requests.length,0)
  assert.match(await page.innerText('#model'),/Gemma 4 31B/)
  assert.match(await page.getAttribute('#model','title'),/google\/gemma-4-31b-it:free/)
  await page.click('#task-mode')
  assert.equal(await page.locator('#popover [data-action=set-task-mode][data-id=continuous]:enabled').count(),0)
  await page.keyboard.press('Escape')
  await page.fill('#prompt','Проверка подключения')
  await page.click('#send')
  // Hold the fallback HTTP response while the settings UI repaints. The
  // current request keeps medium even if the user picks low for the next one.
  try {
    await wait('#model[title*="Groq"]:has-text("GPT-OSS 120B")')
    assert.match(await page.getAttribute('#effort','title'),/Максимальное для этой модели соответствует высокому/)
    await page.click('#effort')
    assert.match(await page.innerText('#popover [data-model-effort]'),/Максимальное для этой модели соответствует высокому/)
    await page.click('#popover [data-action=set-effort][data-id=low]')
    await page.waitForFunction(()=>document.querySelector('#effort').title.includes('Низкое'))
    assert.match(await page.getAttribute('#model','aria-label'),/Groq.*openai\/gpt-oss-120b.*Усилие среднее/)
    assert.match(await page.getAttribute('#effort','aria-label'),/Максимальное для этой модели соответствует высокому/)
    assert.match(await page.innerText('#working'),/Резервная модель.*Groq/)
  } finally { firstFallback.resolve() }
  await wait('.message.assistant:has-text("Ответ резервной модели")')
  await wait('#model:has-text("Gemma 4 31B")')
  assert.match(await page.getAttribute('#effort','title'),/Низкое.*включают рассуждение модели/)
  assert.deepEqual(requests.map(r=>r.service),['openrouter','groq'])
  assert.deepEqual(requests[0].payload.messages,requests[1].payload.messages)
  assert.equal(requests[1].payload.model,cloudProviders[1].models[0].id)
  assert.equal(requests[0].payload.reasoning_effort,undefined)
  assert.deepEqual(requests[0].payload.reasoning,{enabled:false})
  assert.deepEqual(requests[0].payload.provider.max_price,{prompt:0,completion:0,request:0,image:0})
  assert.equal(requests[1].payload.provider,undefined)
  assert.equal(requests[1].payload.reasoning_effort,'medium')
  const caption=await page.locator('.message.assistant .model-used').last().innerText()
  assert.match(caption,/Groq/)
  assert.match(caption,/openai\/gpt-oss-120b/)
  assert.match(caption,/Резервная модель/)
  assert.doesNotMatch(caption,/Автовыбор выключен|Основная модель/)
  assert.match(caption,/Усилие среднее/)
  assert.doesNotMatch(await page.innerText('body'),/fixture-/)
  await page.fill('#prompt','Повторная проверка')
  await page.click('#send')
  await page.locator('.message.assistant:has-text("Ответ резервной модели")').nth(1).waitFor()
  assert.deepEqual(requests.map(r=>r.service),['openrouter','groq','groq'])
  assert.equal(requests[2].payload.reasoning_effort,'low')
  assert.match(JSON.stringify(requests[2].payload.messages),/Ответ резервной модели/)
  assert.match(await page.locator('.message.assistant .model-used').last().innerText(),/Усилие низкое/)
  await page.waitForSelector('#notice',{state:'hidden'})
  if(shots) await page.screenshot({path:path.join(shots,'response.png')})
  // Deliver one synthetic approval through the real request and decision UI.
  // Never capture the desktop or send anything to a provider in this probe.
  const agentRun=api.agent.run.bind(api.agent)
  let deniedScreen=false
  api.agent.run=async(input,send,signal)=>{
    assert.equal(input.text,'Тест разрешения снимка')
    const recipients=cloudProviders[0].models.filter(model=>model.vision).map(({id})=>({service:'openrouter',model:id}))
    const call={tool:'vision.screen',args:{model:recipients[0].model,recipients,path:'frame.png',remote:true,
      provider:'remote',windowTitle:'Макет <Demo>'}}
    try {
      await api.agent.approvals.ask({call,permissions:['read','screen'],chat:input.chat,root:'D:\\Demo'},send,signal)
    } catch(error) {
      assert.match(error.message,/отклонили/)
      deniedScreen=true
    }
  }
  await page.fill('#prompt','Тест разрешения снимка')
  await page.click('#send')
  await page.waitForSelector('#approval[open]')
  try {
    const approval=page.locator('#approval')
    const copy=await approval.innerText()
    assert.match(copy,/Передать снимок окна/)
    assert.match(copy,/Макет <Demo>/u)
    assert.match(copy,/выберет доступную бесплатную модель/)
    assert.doesNotMatch(copy,/всех мониторов|fixture-|gpt-oss-120b/)
    assert.deepEqual(await approval.locator('ol li').allTextContents(),['OpenRouter · openrouter/free','OpenRouter · google/gemma-4-31b-it:free'])
    for(const width of [320,390,768,1280]) {
      await page.setViewportSize({width,height:840})
      assert.ok(await approval.locator('.body').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'recipient overflow at '+width)
      if(shots && width===390)await approval.screenshot({path:path.join(shots,'screen-consent.png')})
    }
  } finally {
    await page.click('#approval [data-action=deny]')
    await page.waitForSelector('#approval[open]',{state:'detached'})
    api.agent.run=agentRun
  }
  for(let n=0;n<40&&!deniedScreen;n++)await page.waitForTimeout(50)
  assert.ok(deniedScreen)
  assert.equal(requests.length,3)
  // A stale local pin must stay visible and require an explicit choice.
  const project=api.store.projects()[0].id
  const pin={provider:'ollama',model:'fixture local pin'}
  api.store.set('pin:'+project,pin)
  await page.reload()
  await wait('#model[data-action=project-pin]')
  assert.match(await page.getAttribute('#model','aria-label'),/недоступна/)
  assert.deepEqual(api.store.get('pin:'+project),pin)
  await page.click('#model')
  await page.click('#popover [data-action=pin-model][data-id=auto]')
  await wait('#model[data-action=cloud-picker]')
  assert.equal(api.store.get('pin:'+project),null)
  await pane()
  for(const service of ['google','zai','nvidia']) {
    const count=profiles().length
    await page.click('.cloud-profiles summary')
    await page.selectOption('#cloud-service',service)
    await page.fill('#cloud-key','fixture-accepted'+count)
    await click('cloud-add-key')
    await wait('.cloud-profile:nth-of-type('+(count+1)+')')
  }
  await page.check('#cloud-free')
  await page.check('#cloud-consent')
  await page.click(submit)
  await closed()
  const originalChat=api.store.chats()[0].id
  for(const width of [320,390,768,1280]) {
    await page.setViewportSize({width,height:760})
    await page.click('#model')
    await wait('.cloud-picker')
    assert.equal(await page.locator('.cloud-picker [data-action=cloud-select]').count(),6)
    assert.ok(await page.locator('#popover').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    if(shots)await page.screenshot({path:path.join(shots,'picker-'+width+'.png')})
    await page.keyboard.press('Escape')
  }
  await page.fill('#prompt','Проверка черновика')
  for(const service of ['google','zai','nvidia']) {
    await page.click('#model')
    await page.click('#popover [data-action=cloud-select][data-id='+service+']')
    const provider=cloudProviders.find(p=>p.id===service)
    await wait('#model:has-text("'+provider.models[0].name+'")')
    assert.equal(saved().choices[originalChat],service)
    if(service==='google')assert.equal(await page.inputValue('#prompt'),'Проверка черновика')
    const replyIndex=await page.locator('.message.assistant:has-text("Ответ резервной модели")').count()
    await page.fill('#prompt','Запрос '+service)
    await page.click('#send')
    await page.locator('.message.assistant:has-text("Ответ резервной модели")').nth(replyIndex).waitFor()
    assert.equal(requests.at(-1).service,service)
    assert.equal(requests.at(-1).payload.provider,undefined)
    assert.match(JSON.stringify(requests.at(-1).payload.messages),/Ответ резервной модели/)
  }
  assert.deepEqual(requests.map(r=>r.service),['openrouter','groq','groq','google','zai','nvidia'])
  await page.reload()
  await wait('#model:has-text("NVIDIA NIM")')
  await page.click('[data-action=new-chat][data-id="'+project+'"]')
  await wait('#model:has-text("Авто")')
  await page.click('[data-action=select][data-id="'+originalChat+'"]')
  await wait('#model:has-text("NVIDIA NIM")')
  await page.click('#model')
  await page.click('#popover [data-action=cloud-select][data-id=auto]')
  await wait('#model:has-text("Авто")')
  assert.equal(saved().choices[originalChat],undefined)
  await pane()
  await click('cloud-off')
  await page.waitForSelector('[data-action=cloud-off]',{state:'detached'})
  assert.equal(saved().active,false)
  assert.equal(api.store.get('modelWelcome'),true)
  assert.notEqual(api.store.config().model.provider,'remote')
  await page.keyboard.press('Escape')
  await closed()
  await page.reload()
  await wait('.chat-row.active')
  assert.equal(await page.locator('.welcome-choices').count(),0)
  assert.deepEqual(problems,[])
  console.log('Welcome RU/EN · local and cloud · 5 widths · window screenshot recipients and denial · stale tab draft protected · stale pin resolved · consent, rejected key, pool, order, free tier, disconnect, HTTP 429 fallback, cooldown, effort and model label · OK (mock provider HTTPS)')
} finally {
  await browser?.close()
  https.request=original
  syncBuiltinESMExports()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
