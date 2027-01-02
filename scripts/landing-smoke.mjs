// Optional browser regression test, using the same Playwright and local Chrome
// as scripts/browser-smoke.mjs. No model, profile, downloads or external URLs.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { renderLanding } from '../src/landing/render.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const browser=await chromium.launch({channel:'chrome',headless:true})
const widths=[320,390,768,820,1280,1440]
const variants=[
  ['menu','taco','ru'],['menu','coffee','en'],['menu','pizza','ru'],
  ['menu','table','en'],['portfolio','portfolio','ru'],['studio','studio','en']
]
const errors=[]
try {
  const page=await browser.newPage({reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    errors.push('Unexpected request: '+route.request().url())
    return route.abort()
  })
  for (const [kind,motif,lang] of variants) {
    const data={
      brand:lang==='ru'?'Очень длинное название мастерской':'An Extraordinary Studio',
      category:lang==='ru'?'Локальная кухня':'Work from the studio',
      intro:lang==='ru'?'Готовим из местных продуктов и делаем лепёшки вручную.':'Each of these projects has a different brief and a distinctive result.',
      items:Array.from({length:6},(_,i)=>({
        name:lang==='ru'?'Длинное название позиции в меню '+i:'Collection of recent work '+i,
        group:(lang==='ru'?['Основные блюда','Закуски','Десерты']:['New work','Classics','Specials'])[i%3],
        description:lang==='ru'?'Ингредиенты, способ приготовления и особенности подачи.':'A long description of the ingredients and the cooking method.',
        price:i?650:1350
      }))
    }
    const html=renderLanding(data,{kind,lang,motif})
    for (const width of widths) {
      await page.setViewportSize({width,height:820})
      await page.goto('about:blank')
      await page.setContent(html)
      const stats=await page.evaluate(()=>({
        overflow:document.documentElement.scrollWidth-innerWidth,
        broken:[...document.links].filter(a=>!a.hash || !document.getElementById(a.hash.slice(1))).length,
        missing:[...document.querySelectorAll('button,a')].filter(a=>!a.getAttribute('aria-label')&&!a.textContent.trim()).length
      }))
      assert.deepEqual(errors,[])
      assert.deepEqual(stats,{overflow:0,broken:0,missing:0},kind+' '+width)
      await page.locator('.cta').click()
      await page.waitForFunction(()=>location.hash==='#collection')
      const filters=page.locator('button[data-filter]')
      await filters.nth(1).click()
      assert.equal(await page.locator('article:visible').count(),2)
      await filters.first().click()
      assert.equal(await page.locator('article:visible').count(),6)
      if (kind!=='menu') {
        assert.equal(await page.locator('dialog,#show').count(),0)
        continue
      }
      const add=page.locator('article [data-step="1"]')
      assert.ok((await add.first().getAttribute('aria-label')).includes(data.items[0].name))
      await add.first().click({clickCount:2})
      await add.nth(1).click()
      assert.equal(await page.locator('#count').textContent(),'3')
      const show=page.locator('#show')
      await show.click()
      const dialog=page.locator('dialog[open]')
      assert.ok(await dialog.isVisible())
      assert.equal(await dialog.locator('.line:visible').count(),2)
      assert.equal(await dialog.locator('#choice-0 strong').textContent(),data.items[0].name)
      const total=async()=>Number((await dialog.locator('#total output').textContent()).replace(/\D/g,''))
      assert.equal(await total(),3350)
      assert.equal(await dialog.evaluate(el=>el.scrollWidth-el.clientWidth),0)
      await dialog.locator('#choice-0 [data-step="-1"]').click({clickCount:2})
      assert.equal(await total(),650)
      await dialog.locator('#choice-1 [data-step="-1"]').click()
      assert.equal(await dialog.locator('#empty').isVisible(),true)
      await page.keyboard.press('Escape')
      assert.equal(await dialog.count(),0)
      assert.ok(await show.evaluate(el=>document.activeElement===el))
      assert.equal(await page.locator('#count').textContent(),'0')
    }
    console.log(kind,motif,lang,widths.join('/'))
  }
  assert.deepEqual(errors,[])
} finally {
  await browser.close()
}
