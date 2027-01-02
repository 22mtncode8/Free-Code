// Exercise the real browser and local API, substituting only downloads and the
// external model server. Does not read the user's database or move the pointer.
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { startServer } from '../src/server.mjs'
import { modelSettings } from '../src/settings.mjs'
import { languages } from '../public/languages.mjs'
import { directMLModel } from '../src/models/directml.mjs'
import { dualCandidate, estimateModels } from '../public/model-sizes.mjs'
import { recommend, recommendedTier } from '../src/setup/model-set.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(tmpdir(),'fc-models-ui-'))
const shots=process.env.FREE_CODE_SHOTS
if (shots) await mkdir(shots,{recursive:true})
const app=await startServer({home,seed:{responseLanguage:'ru'},generate:async(model,messages,onToken,signal,runtime)=>{
  runtime?.({device:'cpu'})
  onToken('Локальный ответ')
  return 'Локальный ответ'
}})
let browser,attempts=0,finishBackground
try {
  const {api}=app
  const get=api.call.bind(api),run=api.stream.bind(api)
  const recommended=await get({op:'recommendations'})
  // This script uses fake downloads. Keep its virtual machine independent of
  // disk space or load on the test host, including on an underpowered laptop.
  Object.assign(recommended.hardware,{freeDiskBytes:80*1024**3,ramBytes:48*1024**3,freeRamBytes:30*1024**3})
  for (const m of recommended.models.filter(m=>['q35-9','coder-7'].includes(m.id))) {
    m.download=m.visionDownload=0
  }
  recommended.presets=recommend(recommended)
  recommended.recommended=recommendedTier(recommended,recommended.presets)
  api.call=async(input,...args)=>{
    if (input.op==='models') return input.config.provider==='directml' ?
      [{name:directMLModel.name,device:'gpu'}]:[{name:'analysis-v2',size:900000000}]
    if (input.op==='recommendations') return recommended
    const result=await get(input,...args)
    if (input.op==='state') {
      result.starter=true
      result.welcome=!api.store.get('modelWelcome')
    }
    return result
  }
  api.stream=async(input,send,signal)=>{
    if (input.op==='checkModelKit') {
      assert.equal(input.confirm,true)
      assert.equal(input.selection.analysis,'q35-9')
      send({type:'kitCheck',id:'verify',started:true,model:'Qwen3.5 9B'})
      const checks=['ru','code','fix','tool','vision'].map(id=>({id,model:'Qwen3.5 9B',passed:true,device:'cpu',ms:100}))
      const result=recommended.trials.quick={checks,passed:true,ms:500}
      send({type:'kitResult',result})
      return
    }
    if (input.op!=='modelSet') return run(input,send,signal)
    attempts++
    send({type:'setup',component:'Qwen3.5',phase:'download',bytes:532517120,loaded:159755136,percent:30})
    if (attempts<=2) return new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    if (attempts===4) {
      await new Promise(resolve=>{
        signal.addEventListener('abort',resolve,{once:true})
        finishBackground=resolve
      })
      signal.throwIfAborted()
    }
    const model=modelSettings({model:'Qwen3.5 9B',vision:true})
    const code=modelSettings({model:'Qwen2.5 Coder 7B'})
    api.store.installModels({model,routing:{code}},null)
    recommended.configured=input.selection
    send({type:'modelSet',statuses:{analysis:{model:model.model,device:'cpu',fallback:'vulkan-version'},code:{model:code.model,device:'gpu',gpuCount:2,acceleration:'opencl',gpuName:'2 × AMD FirePro D700'}}})
  }
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage({locale:'ru-RU',viewport:{width:1366,height:840},reducedMotion:'reduce'})
  await page.route('**/hf-search',route=>route.fulfill({json:{models:[]}}))
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  page.setDefaultTimeout(12000)
  const click=name=>page.click('[data-action="'+name+'"]')
  const wait=selector=>page.waitForSelector(selector)
  async function recommendations() {
    await page.click('#dialog .model-nav [data-action=recommend]')
    await wait('#model-set')
  }
  const close=async()=>{await page.keyboard.press('Escape');await page.waitForSelector('#dialog',{state:'hidden'})}
  const shot=async name=>{if (shots) await page.screenshot({path:path.join(shots,name+'.png')})}
  await page.goto(app.url)
  await page.click('#dialog [data-action=welcome-local]')
  await wait('#model-set')
  assert.equal(await page.isVisible('#dialog [data-action=library]'),true)
  const rates=await page.evaluate(async()=>{
    const meter=(await import('/installer.mjs')).transferMeter()
    const event={phase:'download',component:'file A',bytes:1500000000,loaded:300000000}
    return [meter(event,1000),meter({...event,loaded:310000000},6000),
      meter({...event,component:'file B',loaded:720000000},6500),meter({phase:'test'},7200)]
  })
  assert.equal(rates[0],'')
  assert.match(rates[1],/2 МБ.*До конца файла.*10 мин/)
  assert.deepEqual(rates.slice(2),['',''])
  assert.equal(attempts,0)
  assert.equal(await page.locator('.model-tiers button').count(),3)
  assert.equal(await page.locator('.model-tiers small').filter({hasText:'Подключено'}).count(),0)
  assert.equal(await page.locator('.model-tiers [aria-pressed=true]').getAttribute('data-id'),recommended.recommended || 'quick')
  assert.ok((await page.locator('.machine-specs').textContent()).includes(String(recommended.hardware.threads)))
  await shot('Free-Code-models')
  for (const id of ['quick','balanced','max']) {
    const estimate=estimateModels(recommended,recommended.presets[id])
    assert.equal(await page.locator('.model-tiers [data-id="'+id+'"] .tier-issue').count(),estimate.space && estimate.memory?0:1)
  }
  await page.click('[data-action=model-tier][data-id=quick]')
  assert.equal(await page.inputValue('[name=analysis]'),'q35-9')
  assert.equal(await page.inputValue('[name=code]'),'coder-7')
  assert.match(await page.innerText('.model-tiers [data-id=balanced]'),/Кандидат/)
  assert.match(await page.innerText('.model-tiers [data-id=max]'),/Кандидат/)
  await page.click('#model-trial button')
  await wait('#model-trial details[open]')
  assert.match(await page.innerText('#model-trial details'),/Тест пройден · 5 \/ 5/)
  assert.equal(attempts,0)
  await page.click('.tune-kit summary')
  assert.equal(await page.isDisabled('[name=image]'),false)
  await page.selectOption('[name=analysis]','q35-08')
  assert.equal(await page.isDisabled('[name=image]'),true)
  await page.selectOption('[name=device]','cpu')
  assert.equal(await page.locator('.model-tiers [aria-pressed=true]').count(),0)
  if (recommended.presets.directml && /^1\.[01]/.test(recommended.hardware.vulkan)) {
    await page.selectOption('[name=device]','auto')
    if (dualCandidate(recommended.hardware)) {
      assert.match(await page.innerText('#model-explain'),/OpenCL/)
      assert.doesNotMatch(await page.innerText('#model-warning'),/Vulkan 1.2/)
    }
    await page.click('[data-action=model-tier][data-id=directml]')
    assert.equal(await page.inputValue('[name=analysis]'),'phi-dml')
    assert.equal(await page.inputValue('[name=device]'),'gpu')
    if (recommended.hardware.gpus.some(card=>/FirePro D700/i.test(card.name))) {
      assert.match(await page.innerText('#model-warning'),/ниже одного токена/)
    }
  }
  await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/api') && r.request().postDataJSON().op==='dismissWelcome'),
    page.click('#model-set [data-action=close]')
  ])
  await page.reload()
  await wait('.chat-row.active')
  assert.equal(await page.isVisible('#dialog'),false)
  await page.click('#model')
  await recommendations()
  await page.click('[data-action=model-tier][data-id=quick]')
  await page.click('#model-set button[type=submit]')
  await wait('.model-progress')
  assert.equal(await page.locator('.model-progress progress').getAttribute('value'),'30')
  await click('cancel-models')
  await wait('#model-set button[type=submit]:enabled')
  assert.equal(api.store.config().model.model,'')
  await page.click('#model-set button[type=submit]')
  await page.click('.model-progress [data-action=close]')
  await wait('.composer-wrap .model-progress')
  assert.equal(await page.isVisible('#dialog'),false)
  await page.click('#model')
  await wait('.composer-wrap .model-progress')
  await click('cancel-models')
  await page.waitForSelector('.model-progress',{state:'detached'})
  assert.equal(api.store.config().model.model,'')
  await page.click('#model')
  await recommendations()
  await page.click('[data-action=model-tier][data-id=quick]')
  await page.click('#model-set button[type=submit]')
  await wait('.installed-model')
  assert.equal(await page.locator('.installed-model').count(),2)
  assert.match(await page.innerText('.device-note'),/Vulkan 1.2/)
  assert.match(await page.locator('.installed-model').last().innerText(),/2 GPU \+ CPU/)
  await close()
  assert.match(await page.locator('#model').innerText(),/Qwen3.5/)
  await page.click('#model')
  await recommendations()
  await page.click('[data-action=model-tier][data-id=quick]')
  assert.equal(await page.innerText('#model-status'),'Текущий комплект')
  assert.equal(await page.innerText('.model-tiers [data-id=quick] small'),'Подключено')
  assert.equal(await page.locator('.model-tiers small').filter({hasText:'Подключено'}).count(),1)
  assert.match(await page.innerText('#model-set button[type=submit]'),/Проверить и восстановить/)
  assert.equal(await page.innerText('.model-footer .primary'),'Готово')
  assert.equal(await page.locator('#model-explain [data-id=directml]').count(),0)
  await shot('Free-Code-configured')
  await page.click('.tune-kit summary')
  await page.selectOption('#model-set [name=device]','cpu')
  assert.doesNotMatch(await page.innerText('#model-set button[type=submit]'),/Проверить и восстановить/)
  assert.equal(await page.innerText('.model-tiers [data-id=quick] small'),'Подключено')
  assert.equal(await page.innerText('.model-footer [data-action=close]'),'Позже')
  await page.click('[data-action=model-tier][data-id=quick]')
  assert.equal(await page.innerText('#model-status'),'Текущий комплект')
  await page.click('#model-set button[type=submit]')
  await wait('.model-progress progress[value="30"]')
  await close()
  await wait('.composer-wrap .model-progress')
  await page.fill('#composer textarea','Черновик во время установки')
  await shot('Free-Code-install-background')
  finishBackground()
  await wait('#notice:has-text("Модели готовы")')
  assert.equal(await page.inputValue('#composer textarea'),'Черновик во время установки')
  assert.equal(await page.isVisible('#dialog'),false)
  assert.equal(attempts,4)
  await page.fill('#composer textarea','')
  await page.click('#model')
  await click('advanced-models')
  await page.click('.role-settings summary')
  await page.uncheck('#route-tasks')
  await wait('#route-tasks:enabled')
  assert.equal(api.store.config().routing.enabled,false)
  await page.selectOption('[name=role]','analysis')
  await page.fill('#model-form [name=model]','analysis-v2')
  await page.click('#model-form button[type=submit]')
  await page.waitForSelector('#dialog',{state:'hidden'})
  assert.equal(api.store.config().routing.analysis.model,'analysis-v2')
  assert.equal(api.store.config().routing.enabled,true)
  await page.fill('#composer textarea','Проанализируй текст')
  await page.keyboard.press('Enter')
  await wait('.model-used')
  assert.match(await page.locator('.model-used').last().innerText(),/Анализ.*analysis-v2.*CPU/)
  await page.click('footer [data-action=settings]')
  await page.click('[data-action=settings][data-id=paths]')
  await page.selectOption('[name=imageQuality]','photo')
  await page.selectOption('[name=imageDevice]','gpu')
  await page.click('#settings-form button[type=submit]')
  await page.waitForSelector('#dialog',{state:'hidden'})
  assert.equal(api.store.config().paths.imageQuality,'photo')
  assert.equal(api.store.config().paths.imageDevice,'gpu')
  // Simulate a driver error after a successful GPU installation. The page
  // should obtain consent for the CPU package and resume the same prompt.
  const photoPaths={sdEngine:'native',imageQuality:'photo',imageDevice:'auto'}
  const gpu={backend:'native',engine:'directml',quality:'photo',device:'gpu',requestedDevice:'auto',component:'Realistic Vision'}
  api.store.installPlugin('image',photoPaths,gpu)
  api.store.configure({model:{model:'Qwen3.5 9B'},mode:'agent',permissions:{imageApi:'allow',write:'allow',media:'allow'}})
  const renders=[]
  const plugin=api.agent.catalog.find(p=>p.id==='image')
  const renderer=async args=>{
    const component=api.state().components.image
    renders.push([args.prompt,component.device])
    if (component.device==='gpu') throw Object.assign(Error('Missing photo model'),{imageCpuRequired:true})
    return {model:'Realistic Vision 5.1',device:'cpu',fallback:'directml',fallbackReason:'LOW_VRAM'}
  }
  api.agent.catalog=api.agent.catalog.map(p=>p===plugin?{...p,tools:p.tools.map(tool=>
    tool.name==='image.generate'?{...tool,run:renderer}:tool)}:p)
  let cpuInstalls=0
  api.setup=async(id,{config})=>{
    assert.equal(id,'image')
    assert.equal(config.paths.imageDevice,'cpu')
    cpuInstalls++
    return {...gpu,engine:'cpu',device:'cpu',requestedDevice:'cpu',component:'Realistic Vision 5.1'}
  }
  await page.reload()
  await wait('.chat-row.active')
  const prompt='Generate a realistic photo of a glass house'
  await page.fill('#composer textarea',prompt)
  await page.keyboard.press('Enter')
  await wait('.plugin-offer [data-action=install-continue]')
  assert.match(await page.innerText('.plugin-offer'),/Realistic Vision 5.1/)
  assert.match(await page.innerText('.plugin-offer button'),/CPU.*2,49/)
  assert.equal(cpuInstalls,0)
  await click('install-continue')
  await wait('.model-used:has-text("Realistic Vision 5.1")')
  assert.match(await page.locator('.model-used').last().getAttribute('title'),/видеопамяти/)
  assert.equal(cpuInstalls,1)
  assert.equal(api.store.config().paths.imageDevice,'auto')
  assert.equal(await page.locator('#thread .user').filter({hasText:prompt}).count(),1)
  assert.deepEqual(renders,[['realistic glass house','gpu'],['realistic glass house','cpu']])
  for (const [id,,language] of languages) {
    if (!language) continue
    await page.setViewportSize({width:1280,height:840})
    await page.click('footer [data-action=settings]')
    await page.selectOption('[name=responseLanguage]',id)
    await page.click('#settings-form [type=submit]')
    await page.waitForSelector('#dialog',{state:'hidden'})
    await page.click('#model')
    await recommendations()
    if (id!=='ru') assert.doesNotMatch(await page.innerText('#dialog h2'),/Модели для этого ПК/)
    for (const width of [1280,640,390,320]) {
      await page.setViewportSize({width,height:width>800?840:720})
      const bad=await page.evaluate(()=>[...document.querySelectorAll('#dialog,.body,.model-nav,.model-nav button,.machine-specs,.picker-row,.model-tiers,.model-tiers button,.model-footer,#kit-members,.model-benefits')].filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.className))
      if (bad.length) errors.push({id,width,bad})
      if (id==='ru' && width===390) await shot('Free-Code-models-small')
    }
    await close()
  }
  api.store.configure({routing:{code:{provider:'directml',model:directMLModel.name}}})
  await page.setViewportSize({width:1280,height:840})
  await page.reload()
  await wait('.chat-row.active')
  await page.click('#model')
  await click('advanced-models')
  await page.selectOption('[name=role]','code')
  await click('scan')
  await wait('#models-list .row')
  assert.match(await page.innerText('#models-list'),/Phi-3 Mini.*GPU/s)
  await page.click('#model-form button[type=submit]')
  await page.waitForSelector('#dialog',{state:'hidden'})
  assert.equal(api.store.config().routing.code.provider,'directml')
  assert.equal(api.store.config().model.model,'Qwen3.5 9B')
  assert.equal(attempts,4)
  assert.deepEqual(errors,[])
  console.log('Model picker · first launch, dismissal, foreground and background installation, ETA, cancellation, roles, photo recovery, 17 languages × 4 widths OK')
} finally {
  await browser?.close()
  await app.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
