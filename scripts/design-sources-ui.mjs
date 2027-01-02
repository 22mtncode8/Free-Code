// Browser verification of the actual plugin catalog, confirmations and project files.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startServer } from '../src/server.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(os.tmpdir(),'fc-design-ui-'))
let server,browser,page
const errors=[]
try {
  const permissions={read:'allow',write:'allow',remove:'allow',launch:'allow',shell:'allow',web:'allow'}
  server=await startServer({home,seed:{permissions,responseLanguage:'ru',model:{model:'fixture-9b'},projectContext:false},
    generate:async()=>{throw Error('The library should not require an LLM.')}})
  await server.api.call({op:'dismissWelcome'})
  const root=server.api.store.projects()[0].root
  browser=await chromium.launch({channel:'chrome',headless:true})
  page=await browser.newPage({locale:'ru-RU',viewport:{width:1280,height:860}})
  page.setDefaultTimeout(15000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
  await page.goto(server.url)
  await page.waitForSelector('.chat-row.active')
  const click=selector=>page.locator(selector).first().click()
  const act=(action,id)=>click('[data-action="'+action+'"]'+(id?'[data-id="'+id+'"]':''))
  async function library(id,query) {
    await click('nav [data-action=plugins]')
    if (!server.api.store.get('installed').includes(id)) {
      await act('install',id)
      await page.locator('#catalog [data-action=plugin-use][data-id='+id+']').waitFor()
    }
    await act('plugin',id)
    await act('design-library',id)
    await page.locator('#design-find').fill(query)
  }
  async function operation(op,allow=true) {
    await click('[data-op='+op+']')
    await page.waitForSelector('#approval[open]')
    await act(allow?'allow':'deny')
    await page.waitForSelector('#send:not(.busy)',{timeout:120000})
  }
  const svg=path.join(root,'fc-design/lucide/coffee/coffee.svg')
  await library('lucide','кофе')
  await page.locator('#design-detail svg[data-lucide=coffee]').waitFor()
  await operation('add',false)
  await assert.rejects(readFile(svg))
  await library('lucide','coffee')
  await page.locator('#design-caption').fill('Чашка кофе')
  await operation('add')
  assert.match(await readFile(svg,'utf8'),/aria-label="Чашка кофе"/)
  await library('lucide','coffee')
  await operation('undo')
  await assert.rejects(readFile(svg))
  await library('awesome','Тесла')
  await page.locator('#design-detail strong',{hasText:'tesla'}).waitFor()
  await page.locator('.design-strip span').first().waitFor()
  for (const width of [320,390,768,1440]) {
    await page.setViewportSize({width,height:820})
    const overflow=await page.locator('#dialog .body').evaluate(el=>el.scrollWidth-el.clientWidth)
    assert.ok(overflow<=1,'overflow '+width+'px '+overflow)
  }
  await click('#dialog [data-action=close]')
  await library('reactbits','градиент')
  await page.locator('[data-key="GradientText"]').click()
  await page.locator('.design-shine').waitFor()
  if (process.argv.includes('--online')) {
    await operation('add')
    const demo=path.join(root,'fc-design/reactbits/GradientText/preview.html')
    const code=await readFile(demo,'utf8')
    assert.match(code,/THIRD_PARTY_NOTICES/)
    await library('reactbits','GradientText')
    await operation('undo')
    await assert.rejects(readFile(demo))
  }
  assert.deepEqual(errors,[])
  console.log('PASS library: RU/EN, denial, approved SVG, rollback, reference, 320/390/768/1440, React Bits',process.argv.includes('--online')?'installed and rolled back':'local preview')
} catch(error) {
  console.error(errors.slice(0,4))
  console.error((await page?.locator('body').innerText())?.slice(-950))
  throw error
} finally {
  await browser?.close()
  await server?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
