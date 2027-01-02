// Optional local UI test. Uses an existing Playwright installation and Chrome.
// The app profile and both browser profiles are isolated. No model is loaded.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startServer } from '../src/server.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const shots=process.env.FREE_CODE_SHOTS || path.resolve('.local','quality-ui')
const home=await mkdtemp(path.join(tmpdir(),'fc-quality-ui-'))
const html='<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Ветер</title></head>\n'+
  '<body style="margin:0"><main style="width:360px"><h1>Меню кафе «Ветер»</h1></main></body></html>'
const task='Меню кафе «Ветер»'
const sample='src/'+('ordering-'.repeat(7))+'prices.js'
const replies=[
  {tool:'files.read',args:{path:'src/price.js',start:31,lines:10}},
  {before:'const ready = count > min;',after:'const ready = count >= min;'},
  [9,0,false,9], // One deliberate miss to exercise both statuses.
  {files:['b.js','a.js'],count:3}
]
let app,browser,page,calls=0,concepts=0,probes=0
const errors=[]
const capture=async name=>page.screenshot({path:path.join(shots,'quality-'+name+'.png'),animations:'disabled'})
const submit=async text=>{
  const count=await page.locator('#thread .inspection').count()
  await page.fill('#prompt',text)
  await page.click('#send:not(.busy)')
  await page.locator('#thread .inspection').nth(count).waitFor()
  await page.waitForSelector('#send:not(.busy)')
}
const fits=async selector=>{
  const widths=await page.locator(selector).evaluateAll(items=>items.filter(node=>node.clientWidth &&
    node.scrollWidth>node.clientWidth+1).map(node=>[node.className||node.id||node.tagName,node.clientWidth,node.scrollWidth]))
  assert.deepEqual(widths,[],selector+' horizontal overflow '+JSON.stringify(widths))
}
try {
  await mkdir(shots,{recursive:true})
  const permissions={read:'allow',write:'allow',browser:'ask',web:'ask',launch:'ask',shell:'deny'}
  app=await startServer({home,seed:{permissions,responseLanguage:'ru',projectContext:false,model:{model:'Тестовая модель 9B'},
      routing:{enabled:true,code:{model:'Тестовая модель кода 7B'}}},
    generate:async(config,messages,onToken)=>{
      if (config.structuredReply==='siteConcept') {
        assert.ok(messages.at(-1).content.includes(task))
        concepts++
        return JSON.stringify({concept:'Буквы на ветру',composition:'Открытая композиция',palette:'Белый и индиго',
          interaction:'Список позиций',typography:'Крупная антиква',artwork:'Поток воздуха',illustrate:false})
      }
      const testing=config.outputLimit===96
      const answer=testing?JSON.stringify(replies[probes++%replies.length]):html
      if (!testing) {
        assert.ok(messages.at(-1).content.includes(task))
        calls++
      }
      onToken(answer)
      return answer
    }})
  const {store}=app.api,root=store.projects()[0].root,chat=store.chats()[0].id
  store.set('modelWelcome',true)
  store.set('installed',['files','code','navigator','quality','layout'])
  await mkdir(path.join(root,'src'))
  await writeFile(path.join(root,sample),'export function calculate(price, count) { return price * count }\n'+
    'const note = "<img onerror=alert(1)>"; calculate(7, 2)\n')
  browser=await chromium.launch({channel:'chrome',headless:true})
  page=await browser.newPage({locale:'ru-RU',viewport:{width:1366,height:900},reducedMotion:'reduce'})
  page.setDefaultTimeout(20000)
  page.on('pageerror',error=>errors.push(error.message))
  page.on('console',message=>{if (message.type()==='error') errors.push(message.text())})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if (url.origin!==app.origin) { errors.push('Unexpected request to '+url.origin);return route.abort() }
    if (url.pathname==='/hf-search') return route.fulfill({json:{models:[]}})
    return route.continue()
  })
  await page.goto(app.url)
  await page.waitForSelector('.chat-row.active')
  const openSettings=async()=>{
    await page.click('footer [data-action=settings]')
    await page.waitForSelector('#settings-form [name=quickSites]')
  }
  const saveSettings=async()=>{
    await page.click('#settings-form [type=submit]')
    await page.waitForSelector('#dialog',{state:'hidden'})
  }
  const toggle=page.locator('#settings-form [name=quickSites]')
  await openSettings()
  assert.equal(await toggle.isChecked(),false)
  assert.match(await page.innerText('#quick-sites-help'),/дизайн.*код.*готовые макеты/)
  await capture('settings')
  await toggle.check()
  await saveSettings()
  assert.equal(store.config().quickSites,true)
  await page.reload()
  await page.waitForSelector('.chat-row.active')
  await openSettings()
  assert.equal(await toggle.isChecked(),true)
  await toggle.uncheck()
  await saveSettings()
  assert.equal(store.config().quickSites,false)
  await page.click('[data-action=idea][data-id=site]')
  await page.fill('#create-form textarea',task)
  await page.click('#create-form [type=submit]')
  const check=page.locator('#thread [data-action=check-layout]')
  await check.waitFor()
  assert.equal(await readFile(path.join(root,'index.html'),'utf8'),html)
  const first=page.locator('#thread .inspection').first()
  assert.match(await first.innerText(),/Проверка без запуска.*HTML/)
  assert.match(await first.innerText(),/Предупреждения 1/)
  await first.locator('summary').click()
  assert.match(await first.innerText(),/viewport/)
  await capture('file')
  await check.click()
  await page.waitForSelector('#approval[open]')
  assert.match(await page.innerText('#approval'),/index\.html/)
  assert.equal(await check.count(),0)
  await page.click('#approval [data-action=allow]')
  await page.waitForSelector('.inspection-widths',{state:'attached',timeout:45000})
  await page.waitForSelector('#send:not(.busy)')
  const report=JSON.parse(store.messages(chat).at(-1).content)
  assert.equal(report.ok,false,JSON.stringify(report))
  assert.deepEqual(report.widths.map(row=>[row.width,row.overflow]),[[320,40],[390,0],[1280,0]])
  assert.match(await page.innerText('.inspection-widths'),/320 px[\s\S]*40 px[\s\S]*390 px[\s\S]*1280 px/)
  await capture('layout')
  await submit('Проверь код index.html')
  assert.equal(await check.count(),1)
  assert.match(await page.locator('.inspection').last().innerText(),/Предупреждения 1/)
  await submit('Найди символ calculate')
  const last=page.locator('#thread .inspection').last()
  assert.match(await last.innerText(),/Объявления 1.*Упоминания 1/)
  assert.match(await last.innerText(),/<img onerror/)
  assert.equal(await last.locator('img').count(),0)
  await submit('Покажи структуру файла '+sample)
  assert.match(await last.innerText(),/function calculate/)
  assert.equal(calls,1)
  assert.equal(concepts,1)
  assert.match(await first.innerText(),/Буквы на ветру/)
  const containers='html, #thread, .inspection, .inspection ul, .inspection li, .tool .toolbar'
  await fits(containers)
  await capture('navigator')
  // Saved examples make both design paths visible independently of which
  // generation strategy the test model used for the previous page.
  for (const [file,origin] of [['quick.html',{assembled:true}],['custom.html',{originalDesign:true,visualReview:true,designVariant:true,
    illustrated:true,photo:{model:'Realistic Vision 1.4'},authorView:true,
    swatches:['#ffd858','#ff8344','#7f5044','#142044','url(invalid)'],designNote:'Цветная афиша <img onerror=alert(1)>'}]]) {
    await writeFile(path.join(root,file),html)
    if (origin.designVariant) store.add(chat,'user','Создай сайт театра с афишей',{})
    store.add(chat,'tool',JSON.stringify({path:file}),{tool:'files.create',path:file,
      verification:{kind:'html',errors:[],warnings:[],...origin}})
  }
  await page.reload()
  await page.waitForSelector('.chat-row.active')
  const design=page.locator('#thread .inspection').filter({hasText:'Цветная афиша'})
  await design.waitFor()
  assert.match(await design.innerText(),/Дизайн модели/)
  assert.match(await design.innerText(),/Автор видел изображение/)
  assert.match(await design.innerText(),/Оценка по снимкам/)
  assert.equal(await design.locator('img').count(),0)
  assert.equal(await design.locator('circle[fill]').count(),4)
  assert.equal(await page.locator('#thread .inspection').filter({hasText:'Готовый макет'}).count(),1)
  await design.scrollIntoViewIfNeeded()
  await capture('design')
  const count=store.messages(chat).length
  await page.click('[data-action=design-variant]')
  assert.match(await page.inputValue('#prompt'),/^Создай сайт театра с афишей\nДругой дизайн с нуля/)
  assert.equal(store.messages(chat).length,count)
  await page.fill('#prompt','')
  await openSettings()
  await toggle.check()
  await page.selectOption('#settings-form [name=theme]','light')
  await saveSettings()
  assert.equal(store.config().quickSites,true)
  await page.waitForSelector('html[data-theme=light]')
  await page.waitForSelector('#notice',{state:'hidden'})
  await openSettings()
  for (const width of [390,320]) {
    await page.setViewportSize({width,height:844})
    await fits('#settings-form, #quick-sites-help, #settings-form label.preference')
    const help=page.locator('#quick-sites-help')
    await help.evaluate(element=>element.scrollIntoView({block:'center',behavior:'instant'}))
    const bounds=await help.boundingBox(),dialog=await page.locator('#dialog').boundingBox()
    assert.ok(bounds.y>=dialog.y && bounds.y+bounds.height<=dialog.y+dialog.height)
    if (width===320) await capture('settings-mobile')
  }
  await page.keyboard.press('Escape')
  for (const width of [390,320]) {
    await page.setViewportSize({width,height:844})
    await last.scrollIntoViewIfNeeded()
    await fits(containers)
    if (width===390) await capture('mobile')
    const measurements=page.locator('.inspection-widths')
    await measurements.evaluate(element=>element.scrollIntoView({block:'center',behavior:'instant'}))
    const box=await measurements.boundingBox()
    assert.ok(box.y>0 && box.y+box.height<(await page.locator('#prompt').boundingBox()).y)
    await capture('layout-'+width)
  }
  await page.setViewportSize({width:1366,height:900})
  await page.click('#model')
  await page.click('#dialog [data-action=recommend]')
  const benchmarks=page.locator('#dialog [data-benchmarks]')
  await benchmarks.getByRole('button',{name:'Проверить модель кода'}).click()
  await benchmarks.getByText(/3\/4/).waitFor()
  assert.match(await benchmarks.innerText(),/✗ Логика/)
  assert.equal(probes,4)
  await benchmarks.getByRole('button',{name:'Проверить основную модель'}).click()
  await benchmarks.getByRole('button',{name:'Проверить основную модель'}).waitFor()
  const checks=await benchmarks.locator('p[role=status]').allTextContents()
  assert.equal(checks.filter(row=>row.includes('3/4')).length,2,JSON.stringify(checks))
  assert.match(checks.join('\n'),/Тестовая модель 9B.*3\/4/)
  assert.match(checks.join('\n'),/Тестовая модель кода 7B.*3\/4/)
  assert.equal(probes,8)
  await benchmarks.scrollIntoViewIfNeeded()
  await capture('benchmark')
  await page.keyboard.press('Escape')
  store.set('installed',['files','code','navigator','quality'])
  await page.reload()
  const offer=page.locator('#thread [data-action=plugin][data-id=layout]')
  await offer.click()
  await page.waitForSelector('#dialog [data-action=install][data-id=layout]')
  assert.equal(store.get('installed').includes('layout'),false)
  assert.equal(await check.count(),0)
  await page.keyboard.press('Escape')
  await page.click('footer [data-action=settings]')
  await page.click('#dialog [data-action=settings][data-id=permissions]')
  await page.selectOption('#settings-form [name=read]','deny')
  await saveSettings()
  assert.equal(await check.count(),0)
  assert.equal(await offer.count(),0)
  assert.equal(await page.locator('#thread .inspection').count(),0)
  assert.doesNotMatch(await page.locator('#thread').textContent(),/onerror=alert|Цветная афиша/)
  assert.deepEqual(errors,[])
  console.log('Quality UI OK · isolated model fixture · 1366, 390, 320 px · screenshots '+shots)
} catch (error) {
  if (page && !page.isClosed()) await capture('failure').catch(()=>{})
  console.error(errors)
  throw error
} finally {
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true})
}
