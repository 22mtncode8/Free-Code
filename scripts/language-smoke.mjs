// Optional end-to-end UI test using the same existing Chrome and Playwright as browser-smoke.
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { startServer } from '../src/server.mjs'
import { languages } from '../public/languages.mjs'
import { setLanguage, t } from '../public/i18n.mjs'

const { chromium }=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(tmpdir(),'fc-ui-locales-'))
const server=await startServer({home,seed:{model:{model:'qwen2.5-coder-0.5b-instruct-q4_k_m'}}})
let browser
try {
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage({locale:'ru-RU',viewport:{width:1366,height:840},reducedMotion:'reduce'})
  page.setDefaultTimeout(7500)
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  await server.api.call({op:'dismissWelcome'})
  await page.goto(server.url)
  await page.waitForSelector('.chat-row.active')
  let count=0
  const close=async()=>{await page.keyboard.press('Escape');await page.waitForSelector('#dialog',{state:'hidden'})}
  const size=async(width,height)=>page.setViewportSize({width,height})
  async function checkLayout(id,selectors) {
    const overflow=await page.evaluate(selectors=>[...document.querySelectorAll(selectors)].filter(el=>{
      const r=el.getBoundingClientRect()
      if (!r.width || !r.height || r.y<0 && !el.closest('dialog'))return false
      return el.scrollWidth-el.clientWidth>3 || r.left < -1 || r.right>innerWidth+1
    }).map(el=>[el.id||el.className,el.clientWidth,el.scrollWidth]),selectors)
    if(overflow.length)errors.push([id,overflow])
  }
  for (const [id,,language] of languages) {
    if (!language) continue
    setLanguage({responseLanguage:id})
    await size(1366,840)
    await page.click('footer [data-action=settings]')
    await page.selectOption('[name=responseLanguage]',id)
    await page.click('#settings-form [type=submit]')
    await page.waitForSelector('html[lang='+id+']')
    await page.waitForSelector('#dialog',{state:'hidden'})
    assert.equal(await page.locator('html').getAttribute('dir'),id==='ar'?'rtl':'ltr')
    assert.equal(await page.locator('h1').innerText(),t('Что создадим?'))
    assert.equal(await page.locator('#task-mode').innerText(),t('Обычный'))
    assert.equal(await page.locator('#effort').innerText(),t('Среднее'))
    assert.equal(await page.locator('footer [data-action=settings]').innerText(),t('Настройки'))
    assert.equal(await page.locator('#ideas button').first().innerText(),t('Написать код'))
    await page.click('#effort')
    await checkLayout(id+' choices','#popover,.option-menu')
    await page.keyboard.press('Escape')
    await page.click('nav [data-action=plugins]')
    await page.waitForSelector('#catalog .tile')
    await checkLayout(id+' plugins','#dialog,.body,.tile')
    await close()
    await page.click('footer [data-action=settings]')
    await checkLayout(id+' settings','#dialog,.body,.pair,.field')
    await page.click('[data-action=settings][data-id=permissions]')
    assert.equal(await page.locator('.perm').count(),12)
    await checkLayout(id+' permissions','#dialog,.body,.perm')
    await close()
    for(const w of [1366,900,640,390,320]) {
      await size(w,w>700?810:720)
      await checkLayout(id+' '+w,'main,#deck,.controls,header,#ideas,#composer,#ideas button')
    }
    await page.click('#model')
    await page.click('[data-action=advanced-models]')
    await checkLayout(id+' model','#dialog,.body,.effort-options,.effort-options label,.model-nav')
    await close()
    count++
  }
  assert.deepEqual(errors,[])
  console.log(count+' languages · 5 viewport sizes · model, effort, plugins, permissions and settings OK')
} finally {
  await browser?.close()
  await server.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
