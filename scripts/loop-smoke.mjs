// Optional Chrome smoke check, invoked separately from node --test.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startServer } from '../src/server.mjs'
import { languages } from '../public/languages.mjs'

const { chromium }=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(os.tmpdir(),'fc-test-loop-'))
let browser,app
try {
  app=await startServer({home})
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage({reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  // Load the app's real styles, without its chat observers or resize handlers.
  await page.route('**/app.mjs',route=>route.fulfill({contentType:'text/javascript',body:''}))
  await page.goto(app.url)
  await page.evaluate(async()=>{
    const {planProgress}=await import('/continuous-ui.mjs')
    const {setLanguage}=await import('/i18n.mjs')
    const state={tasks:[{title:'Проверить изменение',check:'Тесты проходят',status:'working'}],
      index:0,actions:3,reviews:7,deadline:Date.now()+3600000,startedAt:Date.now(),minutes:60}
    const root=document.createElement('div')
    root.id='preview-tests'
    document.body.replaceChildren(root)
    document.body.style.display='block'
    window.showPlan=(phase,tests,live=false,responseLanguage='ru')=>{
      setLanguage({responseLanguage})
      root.innerHTML=planProgress({...state,phase,tests},live)
      return root.innerText
    }
  })
  const render=(...args)=>page.evaluate(args=>window.showPlan(...args),args)
  assert.doesNotMatch(await render('completed'),/Запусков тестов/)
  const counts={runs:2,fixes:1,passed:91,total:177,failures:86}
  const failed={...counts,label:'<img src=x onerror="alert(1)">',status:'failed'}
  const result=await render('repairing',failed,true)
  assert.match(result,/Исправляю ошибки по результатам тестов/)
  assert.match(result,/Проверки модели · 7/)
  assert.match(result,/Запусков тестов · 2/)
  assert.match(result,/Исправлений · 1/)
  assert.match(result,/91 \/ 177/)
  assert.match(result,/Тесты не пройдены/)
  assert.match(result,/<img src=/)
  assert.equal(await page.locator('.plan-tests img').count(),0)
  assert.match(await render('testing',{status:'running',runs:1,fixes:0},true),/Запускаю тесты/)
  assert.match(await render('testing',{status:'running',runs:1,fixes:0}),/Ожидает продолжения/)
  assert.match(await render('stopped',{status:'running',runs:1,fixes:0}),/Автоматическая проверка прервана/)
  assert.match(await render('failed',{status:'blocked',runs:0,fixes:0}),/Автоматическая проверка прервана/)
  assert.match(await render('completed',{status:'missing',runs:0,fixes:0}),/Тесты проекта не найдены/)
  assert.match(await render('stalled',{status:'changed',runs:2,fixes:1}),/Проверки проекта изменились/)
  const success=await render('completed',{status:'passed',runs:2,fixes:1})
  assert.match(success,/Тесты пройдены/)
  assert.doesNotMatch(await page.innerText('.plan-tests'),/\//)
  assert.doesNotMatch(await render('completed',{status:'passed',runs:0,fixes:1}),/Тесты пройдены/)
  assert.doesNotMatch(await render('completed',{status:'passed',runs:1,fixes:1,verified:false}),/Тесты пройдены/)
  assert.doesNotMatch(await render('completed',{...counts,status:'passed'}),/Тесты пройдены/)
  for(const [id,,language] of languages){
    if(!language) continue
    for(const width of [320,1280]){
      await page.setViewportSize({width,height:760})
      await page.evaluate(w=>{document.documentElement.dataset.theme=w===320?'light':'dark'},width)
      const text=await render('repairing',{...failed,label:'a'.repeat(160)},true,id)
      if(id!=='ru')assert.doesNotMatch(text,/Тесты не пройдены|Запусков тестов|Исправлений|Проверки модели|Исправляю ошибки/)
      assert.ok(await page.evaluate(()=>[...document.querySelectorAll('#preview-tests,.plan-progress,.plan-tests')].every(el=>el.scrollWidth<=el.clientWidth+1 && el.clientWidth<=innerWidth)),id+' '+width)
    }
  }
  assert.deepEqual(errors,[])
  console.log('Continuous mode: statuses, counts, saved plans, HTML escaping, 17 languages × 2 widths OK')
} finally {
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true})
}
