// Real browser, API, database and file tools. Stub large transfers and
// generation only. No user models, private chats or live network required.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startServer } from '../src/server.mjs'
import { models, modelAssets } from '../src/models/catalog.mjs'
import { languages } from '../public/languages.mjs'
import { GiB } from '../public/model-sizes.mjs'

const home=await mkdtemp(path.join(os.tmpdir(),'fc-model-hub-'))
const shots=process.env.FREE_CODE_SHOTS
if(shots) await mkdir(shots,{recursive:true})
const {chromium}=createRequire(import.meta.url)('playwright')
const queue=[
  {brief:'Подготовить результат и сверить файл',tasks:[
    {title:'Создать файл проекта',check:'Записан result.txt',requiresAction:true},
    {title:'Проверить содержимое',check:'В файле есть ответ',requiresAction:true}
  ]},
  {tool:'files.create',args:{path:'result.txt',content:'Ответ'}},
  'Файл записан.',{ok:true,summary:'Результат сохранён'},
  'wait',
  {tool:'files.read',args:{path:'result.txt'}},'Содержимое верное.',
  {ok:true,summary:'Проверил текст'},{ok:true,answer:'Готово. Текст в result.txt проверен.'}
]
let app,browser
try {
  const pkg=path.join(home,'runtime','packages')
  await mkdir(pkg,{recursive:true})
  const partial=path.join(pkg,modelAssets(models.find(m=>m.id==='coder-15')).weights[0].file+'.part')
  await writeFile(partial,'partial')
  app=await startServer({home,seed:{responseLanguage:'ru',model:{model:'Qwen3.5 9B'},permissions:{write:'allow'}},
    generate:async(model,messages,onToken,signal)=>{
      signal.throwIfAborted()
      assert.ok(queue.length)
      const next=queue.shift()
      if (next==='wait') return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
      return typeof next==='string'?next:JSON.stringify(next)
    }
  })
  const {api}=app,store=api.store
  const get=api.call.bind(api),run=api.stream.bind(api)
  const transfers=[]
  store.set('modelWelcome',true)
  api.call=async(input,...args)=>{
    const data=await get(input,...args)
    if(input.op==='state') data.starter=true
    if(input.op==='library'){
      data.free=9.8e9
      data.ram=48*GiB
      for(const row of data.models.filter(m=>['q35-9','coder-7','image-photo-dml'].includes(m.id))) {
        Object.assign(row,{stored:row.bytes+row.vision,visionReady:!!row.vision,remaining:0,visionRemaining:0,ready:true,present:true})
        if(row.id==='q35-9') row.roles=['default']
      }
    }
    return data
  }
  api.stream=async(input,send,signal)=>{
    if(!['downloadLocal','activateLocal'].includes(input.op)) return run(input,send,signal)
    transfers.push(input)
    send({type:'setup',phase:'download',component:'fixture',percent:55,loaded:55,bytes:100})
    send({type:'library',result:{id:input.id}})
  }
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage({locale:'ru-RU',viewport:{width:1366,height:840},reducedMotion:'reduce'})
  page.setDefaultTimeout(16000)
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  const wait=selector=>page.waitForSelector(selector)
  const click=name=>page.click('[data-action="'+name+'"]')
  const shot=async name=>{if(shots) await page.screenshot({path:path.join(shots,name+'.png')})}
  const close=async()=>{await page.keyboard.press('Escape');await page.waitForSelector('#dialog',{state:'hidden'})}
  await page.goto(app.url)
  await wait('.chat-row.active')
  await page.click('#model')
  await click('library')
  await wait('#model-library')
  assert.equal(await page.locator('[data-local=q35-9] [data-action=delete-local]').count(),0)
  assert.ok(await page.isVisible('[data-local=q35-9] [data-action=disconnect-local]'))
  await page.click('[data-local=coder-15] [data-action=delete-local]')
  await click('confirm')
  await wait('#model-library')
  await assert.rejects(readFile(partial),{code:'ENOENT'})
  await shot('Free-Code-library')
  const rows=page.locator('#weight-catalog .weight-row')
  assert.ok(await rows.count()>5)
  assert.equal(await rows.first().locator('.weight-warning').count(),0)
  assert.match(await page.innerText('[data-local=ds41-flash] .weight-warning'),/Нужно освободить/)
  await page.selectOption('#weight-tier','top')
  assert.match(await rows.first().innerText(),/Топовые/)
  assert.equal(await page.locator('#weight-catalog [data-local=q35-08]').count(),0)
  await page.check('#weight-fit')
  assert.equal(await rows.count(),0)
  await page.selectOption('#weight-tier','image')
  assert.ok(await rows.count()>0)
  assert.equal(await page.locator('#weight-catalog .weight-warning').count(),0)
  await page.selectOption('#weight-tier','all')
  assert.ok(await page.isVisible('#weight-catalog [data-local=q35-08]'))
  assert.equal(await page.locator('#weight-catalog [data-local=ds41-flash]').count(),0)
  await page.uncheck('#weight-fit')
  await page.fill('#weight-search','DeepSeek')
  assert.equal(await page.locator('#weight-catalog .weight-row').count(),1)
  await page.click('#weight-catalog [data-action=download-local]')
  assert.ok(await page.isDisabled('#weight-form [type=submit]'))
  assert.match(await page.innerText('#weight-preview'),/Нужно освободить/)
  await click('library')
  await page.click('[data-local=q35-08] [data-action=download-local]')
  await page.uncheck('#weight-form [name=vision]')
  await page.click('#weight-form [type=submit]')
  await wait('#model-library')
  assert.equal(transfers[0].id,'q35-08')
  assert.equal(transfers[0].vision,false)
  await page.click('[data-local=coder-7] [data-action=connect-local]')
  assert.equal(await page.inputValue('#weight-form [name=role]'),'code')
  await page.click('#weight-form [type=submit]')
  await wait('#model-library')
  assert.equal(transfers[1].role,'code')
  await close()
  await page.click('#task-mode')
  await page.click('[data-action=set-task-mode][data-id=continuous]')
  await page.selectOption('#time-limit select','120')
  await shot('Free-Code-time-limit')
  await page.click('#time-limit [type=submit]')
  await wait('#task-mode:has-text("120")')
  assert.equal(store.config().continuousMinutes,120)
  await page.fill('#prompt','Подготовь пример и проверь результат')
  await page.keyboard.press('Enter')
  await wait('#output .plan-progress li.done')
  await page.waitForFunction(()=>document.querySelector('#working span:not(.spinner)')?.textContent?.includes('этап'))
  const elapsed=await page.innerText('#output .plan-elapsed')
  assert.match(elapsed,/^\d\d:\d\d:\d\d$/)
  await page.waitForFunction(value=>document.querySelector('#output .plan-elapsed')?.textContent!==value,elapsed)
  await shot('Free-Code-continuous')
  await page.keyboard.press('Escape')
  await wait('[data-action=resume-plan]')
  await page.reload()
  await wait('[data-action=resume-plan]')
  await click('resume-plan')
  await page.selectOption('#time-limit select','60')
  await page.click('#time-limit [type=submit]')
  await wait('.message.assistant:has-text("в result.txt проверен")')
  await wait('#send:not(.busy)')
  assert.equal(await page.locator('.message.user').count(),1)
  assert.match(await page.textContent('.message.assistant .plan-elapsed'),/^\d\d:\d\d:\d\d$/)
  assert.equal(await page.locator('[data-action=resume-plan]').count(),0)
  assert.equal(queue.length,0)
  assert.equal(await readFile(path.join(store.projects()[0].root,'result.txt'),'utf8'),'Ответ')
  assert.equal(store.config().continuousMinutes,60)
  assert.match(await page.innerText('.message.assistant .plan-proof'),/Файл перечитан после записи/)
  assert.match(await page.innerText('.message.assistant .plan-proof'),/Команд в терминале · 0/)
  const snippet='<button type="button">**test**</button>'
  const plan={tasks:[{title:'Показать пример кнопки',requiresAction:false}]}
  queue.push(plan,snippet,{ok:true,summary:'OK'},{ok:true,answer:''})
  await page.fill('#prompt','Реализуй кнопку на HTML. Верни только код.')
  await page.keyboard.press('Enter')
  await wait('.message.assistant .code pre code')
  assert.equal(await page.textContent('.message.assistant .code pre code'),snippet)
  assert.equal(await page.locator('.message.assistant .code pre button').count(),0)
  await wait('#send:not(.busy)')
  const feedback='Измените подпись <button> в примере'
  queue.push(plan,snippet,{ok:false,feedback},snippet,snippet)
  await page.fill('#prompt','Сделай другую кнопку. Верни только код.')
  await page.keyboard.press('Enter')
  await wait('.message.error details.draft')
  await page.click('.message.error details.draft summary')
  assert.equal(await page.textContent('.draft .review-note span'),feedback)
  assert.equal(await page.locator('.draft .review-note button').count(),0)
  assert.equal(await page.textContent('.draft pre code'),snippet)
  assert.equal(await page.locator('.draft pre button').count(),0)
  assert.equal(await page.locator('.draft [data-action=copy-code]').count(),1)
  assert.equal(await page.locator('[data-action=resume-plan]').count(),1)
  assert.equal(queue.length,0)
  await page.locator('[data-action=resume-plan]').scrollIntoViewIfNeeded()
  await shot('Free-Code-unverified')
  for(const [id,,language] of languages) {
    if(!language) continue
    await page.setViewportSize({width:1280,height:840})
    await page.click('footer [data-action=settings]')
    await page.selectOption('#settings-form [name=responseLanguage]',id)
    await page.click('#settings-form [type=submit]')
    await page.waitForSelector('#dialog',{state:'hidden'})
    await page.click('#model')
    await click('library')
    await wait('#model-library')
    for (const width of [1280,640,390,320]) {
      await page.setViewportSize({width,height:width>800?840:720})
      const bad=await page.evaluate(()=>[...document.querySelectorAll('#dialog,.body,.model-nav,.weight-row,.weight-sizes,.weight-head,.weight-filters,.plan-progress,.plan-proof,.controls')].filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+3).map(el=>el.className))
      if(bad.length) errors.push({id,width,bad})
      if(id==='ru' && width===390) await shot('Free-Code-library-small')
    }
    await close()
  }
  assert.deepEqual(errors,[])
  console.log('Library · catalog, partial removal, capacity, routing, continuous work, Esc + reload + resume, 17 languages × 4 widths OK')
} finally {
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
