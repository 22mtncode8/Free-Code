// Real local UI, diagnostics, copies and routing. Responses are scripted;
// this test does not load model weights or execute generated source.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startServer } from '../src/server.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(os.tmpdir(),'fc-compare-ui-'))
const calls=[],errors=[]
let app,browser,page
try {
  const model={provider:'llama',model:'Alpha 9B',gguf:'sample-a.gguf',context:8192}
  const code={...model,model:'Beta 14B',gguf:'sample-b.gguf'}
  app=await startServer({home,seed:{model,routing:{enabled:true,code},responseLanguage:'ru',projectContext:false},generate:async(profile,messages,emit)=>{
    calls.push(messages)
    await delay(120)
    const result=profile.model===model.model?'const n = 2':'const n = ;'
    emit(result)
    return result
  }})
  await app.api.call({op:'dismissWelcome'})
  const store=app.api.store,root=store.projects()[0].root
  await writeFile(path.join(root,'demo.js'),'const n = 1')
  browser=await chromium.launch({channel:'chrome',headless:true})
  page=await browser.newPage({locale:'ru-RU',viewport:{width:1280,height:840}})
  page.setDefaultTimeout(20000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/hf-search',route=>route.fulfill({json:{models:[]}}))
  await page.goto(app.url)
  await page.waitForSelector('.chat-row.active')
  await page.fill('#prompt','Исправь код demo.js')
  const estimate=page.locator('#task-estimate')
  await estimate.waitFor()
  assert.match(await estimate.innerText(),/Beta 14B/)
  console.log('Estimate',await estimate.innerText())
  await page.click('#model')
  await page.click('#dialog [data-action=recommend]')
  const click=key=>page.locator('[data-compare="'+key+'"]').click()
  await click('pc')
  await page.locator('.compare-kits article').nth(2).waitFor({timeout:61000})
  const data=await page.locator('.compare-content').innerText()
  console.log('PC',data)
  assert.ok(data.includes('RAM'))
  await click('models')
  await page.locator('.compare-form textarea[name=task]').fill('Исправь demo.js так, чтобы n было 2.')
  await click('files')
  await page.locator('.compare-files label',{hasText:'demo.js'}).click()
  assert.equal(await page.locator('.compare-form input[name=output]').inputValue(),'demo.js')
  assert.equal(await page.locator('.compare-form textarea[name=files]').inputValue(),'demo.js')
  await page.locator('.compare-form textarea[name=checks]').fill('n = 2')
  await click('run')
  await page.locator('.compare-pair article').nth(1).waitFor()
  assert.equal(calls.length,2)
  assert.deepEqual(calls[0],calls[1])
  const result=await page.locator('.compare-content').innerText()
  assert.match(result,/1 ошибок/)
  assert.match(result,/Совпадений 1 \/ 1/)
  assert.equal(await readFile(path.join(root,'demo.js'),'utf8'),'const n = 1')
  assert.deepEqual(await readdir(root),['demo.js'])
  for (const width of [320,390,768,1440]) {
    await page.setViewportSize({width,height:820})
    const overflow=await page.locator('.compare-panel').evaluate(el=>el.scrollWidth-el.clientWidth)
    assert.ok(overflow<=1,'overflow at '+width+'px '+overflow)
  }
  await click('winner-0')
  assert.equal(store.config().routing.code.model,code.model)
  await click('winner-0')
  await page.locator('.compare-status',{hasText:'Alpha 9B'}).waitFor()
  assert.equal(store.config().routing.code.model,model.model)
  assert.deepEqual(errors,[])
  console.log('PASS isolated comparison · two scripted replies · winner assigned · widths 320/390/768/1440')
} catch(error) {
  console.error(errors.slice(0,4))
  console.error((await page?.locator('body').innerText())?.slice(-950))
  throw error
} finally {
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
