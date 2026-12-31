// Optional browser test. The component service is paused at a known download
// boundary so we can exercise cancellation, changing dialogs and chat resume offline.
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { startServer } from '../src/server.mjs'
const {chromium}=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(os.tmpdir(),'fc-plugin-smoke-'))
const app=await startServer({home,seed:{responseLanguage:'ru'}})
const shots=process.env.FREE_CODE_SHOTS
if(shots) await mkdir(shots,{recursive:true})
const browser=await chromium.launch({channel:'chrome',headless:true})
const page=await browser.newPage({viewport:{width:1366,height:840},locale:'ru-RU'})
page.setDefaultTimeout(7500)
const errors=[]
page.on('pageerror',err=>errors.push(err.message))
const click=(action,id)=>page.locator('[data-action="'+action+'"]'+(id?'[data-id="'+id+'"]':'')).first().click()
const shot=async name=>{if(shots) await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'})}
let resolveTransfer
let cancelled=0, completed=0, failNext=false
app.api.setup=async (id,{progress,signal})=>{
  assert.equal(id,'image')
  if (failNext) {
    failNext=false
    throw Error('Не удалось скачать компонент · SDXS-512')
  }
  progress({phase:'download',component:'SDXS-512 DreamShaper',bytes:882587118,loaded:467771172,percent:53})
  await new Promise((resolve,reject)=>{
    resolveTransfer=resolve
    signal.addEventListener('abort',()=>{cancelled++;reject(signal.reason)},{once:true})
  })
  completed++
  return {component:'Stable Diffusion · SDXS-512 DreamShaper',backend:'native',quality:'fast',
    engine:'cpu',device:'cpu',requestedDevice:'auto'}
}
try {
  await app.api.call({op:'dismissWelcome'})
  await page.goto(app.url)
  await page.waitForSelector('.chat-row.active')
  await click('plugins')
  await page.fill('#plugin-q','изображения')
  await click('install','image')
  const progress=page.locator('.package-progress')
  await page.waitForSelector('.package-progress progress[value="53"]')
  await page.waitForTimeout(330)
  assert.ok(await page.locator('#catalog [data-action=install]').isDisabled())
  assert.match(await progress.innerText(),/53%/)
  await shot('plugin-install')
  await page.fill('#plugin-q','image')
  await page.waitForSelector('#catalog [data-action=install][data-id=image]:disabled')
  await page.locator('#dialog [data-action=close]').click()
  await page.waitForSelector('.composer-wrap .package-progress')
  await page.setViewportSize({width:360,height:770})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await click('cancel-plugin')
  await progress.waitFor({state:'hidden'})
  await page.waitForSelector('#notice:has-text("отменена")')
  assert.equal(cancelled,1)
  assert.equal(app.api.state().installed.includes('image'),false)
  assert.equal(app.api.state().components.image,undefined)
  await page.fill('#prompt','Нарисуй синий куб 128×128 в cube.png')
  await page.locator('#send').click()
  await page.waitForSelector('.plugin-offer')
  assert.ok(await page.locator('.plugin-offer>span').evaluate(s=>s.clientWidth>=180 && s.clientHeight<110))
  await click('install-continue')
  await page.waitForSelector('.composer-wrap .package-progress progress[value="53"]')
  await page.waitForTimeout(330)
  assert.ok(await page.locator('.plugin-offer').evaluate(s=>s.clientHeight<170))
  await shot('plugin-mobile')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await page.setViewportSize({width:1366,height:840})
  await page.locator('nav [data-action=plugins]').click()
  await page.waitForSelector('#dialog .package-progress')
  await page.keyboard.press('Escape')
  resolveTransfer()
  await page.waitForSelector('#approval[open]')
  await click('allow')
  await page.waitForFunction(()=>document.querySelector('.thumbnail img')?.naturalWidth===128)
  assert.equal(completed,1)
  assert.equal(await page.locator('#thread .user').count(),1)
  assert.deepEqual(errors,[])
  assert.equal(await progress.count(),0)
  await click('plugins')
  await click('plugin','image')
  await page.waitForSelector('#dialog .package-detail:has-text("SDXS-512")')
  assert.match(await page.locator('.package-detail').innerText(),/Проверить и восстановить/)
  await shot('plugin-ready')
  await click('uninstall','image')
  await page.waitForSelector('#dialog [data-action=install]')
  assert.equal(app.api.state().installed.includes('image'),false)
  assert.ok(app.api.state().components.image)
  failNext=true
  await click('install','image')
  await page.waitForSelector('#dialog #notice:has-text("Не удалось скачать компонент")')
  assert.equal(app.api.state().installed.includes('image'),false)
  await page.locator('#dialog [data-action=plugins]').click()
  await click('install','image')
  await page.waitForSelector('.package-progress progress[value="53"]')
  resolveTransfer()
  await page.waitForSelector('#catalog [data-action=plugin-use][data-id=image]')
  assert.equal(completed,2)
  // Keep the expensive render offline while exercising the same streamed UI.
  const original=app.api.stream.bind(app.api)
  let finish
  app.api.stream=async (input,send,signal)=>{
    if (input.op!=='run' || input.text!=='Фото гор') return original(input,send,signal)
    send({type:'working',label:'Stable Diffusion',tool:'image.generate',
      render:{step:7,steps:20,model:'Realistic Vision',device:'gpu'}})
    await new Promise(resolve=>{finish=resolve;signal?.addEventListener('abort',resolve,{once:true})})
  }
  await page.keyboard.press('Escape')
  await page.fill('#prompt','Фото гор')
  await page.locator('#send').click()
  await page.waitForSelector('#working progress[max="20"][value="7"]')
  assert.match(await page.locator('#working').innerText(),/Realistic Vision.*GPU.*7 \/ 20/s)
  await page.setViewportSize({width:360,height:770})
  assert.ok(await page.locator('#working').evaluate(s=>s.scrollWidth<=s.clientWidth))
  await shot('photo-progress')
  finish()
  await page.waitForSelector('#working',{state:'detached'})
  assert.deepEqual(errors,[])
  console.log('Installer UI OK · progress, filters, background, cancellation, network error, retry, single chat request, preview, removal')
} finally {
  await browser.close()
  await app.close()
  await rm(home,{recursive:true,force:true})
}
