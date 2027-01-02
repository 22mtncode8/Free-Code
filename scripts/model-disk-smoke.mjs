// Opt-in Windows test. Uses only the isolated test profile prepared for moe-check.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { startServer } from '../src/server.mjs'
import { registeredModels, verifyRegistered } from '../src/models/local-registry.mjs'
import { labPlan } from '../src/models/lab.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const dir=path.resolve('.local/fc08-meta/disk-ui')
await mkdir(dir,{recursive:true})
const home=path.resolve('.local/fc08-experiments/lab')
const errors=[],requests=[],checks=[]
const realFetch=globalThis.fetch
const offline=async url=>{requests.push(new URL(url).hostname);throw Error('offline test')}
const app=await startServer({home,updates:{request:async()=>{throw Error('offline updater')}}})
const store=app.api.store
store.set('modelWelcome',true)
const browser=await chromium.launch({channel:'chrome',headless:true})
const page=await browser.newPage({locale:'ru-RU',viewport:{width:1250,height:910}})
const signal=AbortSignal.timeout(240000)
try {
  globalThis.fetch=offline
  const config=store.config()
  const tiny=registeredModels(store).find(x=>x.external && x.source==='tiny-moe' && x.profile.provider==='disk')
  assert.ok(tiny,'First import the TinyMoE sample into the isolated test profile')
  await verifyRegistered(store,tiny,signal,{full:true})
  const control=await labPlan(store,{kind:'disk',diskKey:'qwen3-30'},signal)
  assert.equal(control.download,61079708647)
  page.on('pageerror',err=>errors.push(err.message))
  await page.route('**/*',route=>new URL(route.request().url()).origin===app.origin?route.continue():route.abort())
  page.setDefaultTimeout(20000)
  const announce=(await app.api.call({op:'state'})).updates.whatsNew.length
  await page.goto(app.url)
  if(announce) {
    await page.locator('#whats-new').waitFor()
    await page.locator('dialog:has(#whats-new) .actions [data-action=close]').click()
    await page.locator('#whats-new').waitFor({state:'hidden'})
  }
  await page.locator('#model').click()
  await page.locator('[data-action=library]').first().click()
  const qwenPlan=async()=>{
    await page.locator('#model-library [data-action=disk-card]').first().click()
    await page.locator('#disk-target').selectOption('qwen3-30')
    await page.waitForFunction(()=>document.querySelector('#lab-plan h3')?.textContent.includes('30B'))
  }
  await qwenPlan()
  const check=async (name,width)=>{
    await page.setViewportSize({width,height:900})
    await page.locator('#lab-start').scrollIntoViewIfNeeded()
    const layout=await page.locator('#lab-plan').evaluate(el=>{
      const dialog=el.closest('dialog')
      const start=el.querySelector('#lab-start').getBoundingClientRect()
      return {overflow:Math.max(dialog.scrollWidth-dialog.clientWidth,el.scrollWidth-el.clientWidth),
        visible:start.left>=0 && start.right<=innerWidth && start.top>=0 && start.bottom<=innerHeight}
    })
    await page.screenshot({path:path.join(dir,name+'-'+width+'.png')})
    checks.push({name,width,...layout})
    assert.ok(layout.overflow<=1 && layout.visible,JSON.stringify(checks.at(-1)))
  }
  assert.equal(await page.locator('#lab-start').isDisabled(),!!control.blocked)
  assert.equal(await page.locator('[name=kv]').inputValue(),'768')
  assert.equal(await page.locator('#lab-failure').innerText(),control.blocked)
  const io=await page.locator('#lab-io').innerText()
  assert.match(io,/32 токенов, пакеты по 16/)
  assert.match(io,/11010\.43–114690\.43 МиБ/)
  assert.match(io,/Только чтение|Недостаточно места для проверки чтения/)
  const installed=page.locator('#lab-plan [data-action=library]')
  if(control.blocked)assert.equal(await installed.innerText(),'Выбрать установленную модель')
  for(const width of [1440,768,390,320])await check('qwen',width)
  await installed.click()
  const card=page.locator('[data-registered="'+tiny.id+'"]')
  await card.waitFor()
  if(control.blocked) {
    await qwenPlan()
    await page.locator('#lab-back [data-action=disk-card][data-id="'+tiny.id+'"]').click()
  } else await card.locator('[data-action=disk-card]').click()
  await page.locator('#lab-start').waitFor()
  assert.match(await page.locator('#lab-plan h3').innerText(),/TinyMoE/)
  assert.equal(await page.locator('#disk-target').count(),0)
  const ram=await page.locator('#lab-ram').innerText()
  await page.locator('[name=cache]').fill('8192')
  assert.equal(await page.locator('#lab-start').isDisabled(),true)
  assert.match(await page.locator('#lab-failure').innerText(),/помещаются/)
  await page.locator('[name=cache]').fill('36')
  assert.notEqual(await page.locator('#lab-ram').innerText(),ram)
  await page.locator('[name=kv]').fill('59')
  assert.match(await page.locator('#lab-failure').innerText(),/KV/)
  await page.locator('[name=kv]').fill('64')
  assert.equal(await page.locator('#lab-start').isEnabled(),true)
  await page.locator('[name=cache]').fill(String(tiny.options.cacheMiB))
  for(const width of [320,390,768,1440])await check('tiny',width)
  const started=Date.now()
  await page.locator('#lab-start').click()
  await card.waitFor({timeout:180000})
  const measured=store.get('measured:'+tiny.id)
  assert.ok(measured.at>=started && measured.routed>0 && measured.tokens>0 && measured.bytesPerToken>0)
  await verifyRegistered(store,tiny,signal,{full:true})
  assert.deepEqual(store.config(),config)
  assert.deepEqual(requests,[])
  assert.deepEqual(errors,[])
  assert.match(await card.innerText(),/Чтение на токен/)
  await card.screenshot({path:path.join(dir,'metrics.png')})
  const report={checks,blocked:control.blocked,download:control.download,io,openedAlternative:!!control.blocked,requests,errors,measured}
  await writeFile(path.join(dir,'report.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify(report))
} catch(e) {
  console.error((await page.locator('dialog').innerText().catch(()=>'' )).slice(-600))
  await page.screenshot({path:path.join(dir,'error.png')}).catch(()=>{})
  throw e
} finally {
  globalThis.fetch=realFetch
  await browser.close()
  await app.close()
}
