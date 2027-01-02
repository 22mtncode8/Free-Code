// Optional UI verification. Requires an existing Playwright installation and Chrome.
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { startServer } from '../src/server.mjs'
import { starterConfig } from '../src/starter.mjs'
import { basicPlugins } from '../public/capabilities.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const home = await mkdtemp(path.join(os.tmpdir(), 'free-code-smoke-'))
const real = process.argv.includes('--real')
const shots = process.env.FREE_CODE_SHOTS
if (shots) await mkdir(shots, { recursive:true })
const model = real ? starterConfig(path.resolve('.local')) : { model:'test-local' }
const generate = real ? undefined : async (config, messages, onToken) => {
  const output = messages[0].content.includes('raw file content') ? 'def double(x):\n    return x * 2'
    : messages[0].content.startsWith('Translate ') ? 'The response is in English.'
    : 'Это исходное сообщение на русском языке.'
  onToken(output)
  return output
}
// Keep the routine UI check offline. The native SD smoke uses its own weights.
const webui=createServer((req,res)=>{
  assert.equal(req.url,'/sdapi/v1/sd-models')
  res.end(JSON.stringify([{model_name:'fixture'}]))
})
await new Promise(resolve=>webui.listen(0,'127.0.0.1',resolve))
const server = await startServer({home,seed:{model,paths:{sdEngine:'webui',sdUrl:'http://127.0.0.1:'+webui.address().port}},generate})
const root = server.api.store.projects()[0].root
let browser, page
const errors = []
const snap = async name => {
  if (shots) await page.screenshot({path:path.join(shots, name + '.png'),animations:'disabled'})
}
try {
  browser = await chromium.launch({channel:'chrome',headless:true})
  page = await browser.newPage({viewport:{width:1366,height:840},locale:'ru-RU'})
  await page.route('**/hf-search',route=>route.fulfill({json:{models:[]}}))
  page.setDefaultTimeout(7500)
  page.on('pageerror', e => errors.push(e.message))
  page.on('response',response=>{
    if (response.status()>=400) {
      const request=response.request()
      const route=new URL(response.url()).pathname
      const op=route==='/api'?request.postDataJSON()?.op:''
      errors.push([response.status(),route,op].join(' '))
    }
  })
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  const click = selector => page.locator(selector).first().click()
  const act = (action, id) => click('[data-action="' + action + '"]' + (id ? '[data-id="' + id + '"]' : ''))
  const ask = async text => {
    await page.locator('#prompt').fill(text)
    await click('#send:not(.busy)')
  }
  async function approve(allow=true) {
    await page.waitForSelector('#approval[open]',{timeout:60000})
    await act(allow?'allow':'deny')
    await page.waitForSelector('#send:not(.busy)')
  }
  await server.api.call({op:'dismissWelcome'})
  await page.goto(server.url)
  await page.waitForSelector('.chat-row.active')
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await page.evaluate(() => document.fonts.ready)
  await page.waitForFunction(count=>[...document.querySelectorAll('#ideas img')].length===count&&[...document.querySelectorAll('#ideas img')].every(i=>i.naturalWidth>0),real?2:4)
  await snap('home')
  await click('#task-mode')
  assert.equal(await page.locator('[data-action=set-task-mode]').count(),real?3:4)
  await act('set-task-mode','thoughtful')
  await page.waitForSelector('#task-mode:has-text("Вдумчивый")')
  await click('#effort')
  assert.equal(await page.locator('[data-action=set-effort]').count(),4)
  await snap('effort')
  await act('set-effort','high')
  await page.waitForSelector('#effort:has-text("Высокое")')
  await page.reload()
  await page.waitForSelector('#task-mode:has-text("Вдумчивый")')
  await page.waitForSelector('#effort:has-text("Высокое")')
  await click('#task-mode')
  await act('set-task-mode','normal')
  await page.waitForSelector('#task-mode:has-text("Обычный")')
  await click('#model')
  await act('advanced-models')
  assert.equal(await page.inputValue('[name=effort]:checked'),'high')
  await click('label:has([name=effort][value=medium])')
  await page.waitForSelector('#effort:has-text("Среднее")')
  await snap('model')
  await page.keyboard.press('Escape')
  if(real) {
    await click('nav [data-action=models]')
    await act('advanced-models')
    await act('scan')
    // A cold GGUF start verifies the managed binary and loads the weights.
    await page.waitForSelector('[data-action=use-model]',{timeout:60000})
    await act('use-model')
    await page.waitForSelector('#dialog',{state:'hidden'})
  }
  await act('idea','code')
  await page.locator('#create-form [name=task]').fill('Write a Python function double(x) that returns 2*x. Just this one function.')
  await click('#create-form [type=submit]')
  await page.waitForSelector('#approval[open]',{timeout:60000})
  await snap('approval')
  await approve()
  const generated = await readFile(path.join(root,'main.py'),'utf8')
  assert.match(generated,/def double\(/)
  console.log('Model generated', generated.slice(0,200))
  await act('files')
  await click('#files [data-action=preview]')
  assert.match(await page.locator('pre.preview').innerText(),/def double/)
  await page.keyboard.press('Escape')
  await click('#file-toggle')
  await ask('Создай файл skip.txt с текстом «ignored»')
  await approve(false)
  assert.ok(!(await readdir(root)).includes('skip.txt'))
  await ask('Замени в файле main.py «def double(» на «def twice(»')
  await approve()
  assert.match(await readFile(path.join(root,'main.py'),'utf8'),/def twice/)
  // Both creation and editing now offer undo. Target the edit, not the
  // earlier revision that created main.py and is no longer current.
  const project=server.api.store.projects()[0].id
  const revision=server.api.store.messages(server.api.store.chats()[0].id).findLast(m=>m.detail.tool==='code.edit').detail.revision
  assert.ok(revision)
  await act('restore',project+':'+revision)
  await act('confirm')
  await page.locator('#notice').filter({hasText:'main.py'}).waitFor()
  assert.equal(await readFile(path.join(root,'main.py'),'utf8'),generated)
  if (real) {
    await click('nav [data-action=plugins]')
    assert.equal(await page.locator('#catalog .tile').count(),basicPlugins.length)
    assert.equal(await page.locator('[data-action=install][data-id=sound]').count(),0)
    await page.keyboard.press('Escape')
    // Media actions below are deterministic plugin calls. Use a medium
    // fixture now that the real 0.5B starter only has the basic plugins.
    server.api.store.configure({model:{provider:'ollama',model:'fixture-9b',gguf:''}})
    await page.reload()
    await page.waitForSelector('.chat-row.active')
  }
  await click('nav [data-action=plugins]')
  await snap('plugins')
  await act('install','sound')
  await act('plugin','sound')
  await click('#dialog details:has([data-action=tool]) > summary')
  await act('tool','sound.effect')
  await click('#tool-form [type=submit]')
  await approve()
  assert.equal((await readFile(path.join(root,'ping.wav'))).toString('ascii',0,4),'RIFF')
  await act('preview','ping.wav')
  await page.waitForSelector('audio.preview')
  await page.keyboard.press('Escape')
  await page.locator('#thread [data-action=remember]').last().click()
  await page.fill('input[name=name]','Звук')
  await page.fill('input[name=id]','save-ping')
  assert.match(await page.inputValue('textarea[name=example]'),/sound.effect/)
  await click('#skill-form [type=submit]')
  await act('replay','save-ping')
  assert.equal(await page.inputValue('input[name=effect]'),'ping')
  await page.fill('input[name=output]','saved.wav')
  await click('#tool-form [type=submit]')
  await approve()
  assert.equal((await readFile(path.join(root,'saved.wav'))).toString('ascii',0,4),'RIFF')
  await ask('Покажи список файлов проекта')
  await page.waitForSelector('.results')
  assert.match(await page.locator('.results').innerText(),/saved.wav/)
  await act('new-project')
  await page.locator('#project-form [name=name]').fill('Новая игра')
  await click('#project-form [type=submit]')
  await page.waitForSelector('#crumb:has-text("Новая игра")')
  await click('nav [data-action=new-chat]')
  await page.waitForFunction(()=>document.querySelectorAll('.chat-row').length===3)
  await click('nav [data-action=plugins]')
  await act('new-skill')
  await page.fill('input[name=name]','Тестовый навык')
  await page.fill('input[name=id]','my-test')
  await page.fill('textarea[name=description]','Проверка установки')
  await page.fill('textarea[name=instructions]','Напиши ОК.')
  await click('#skill-form [type=submit]')
  await act('plugin-use','my-test')
  assert.equal(await page.inputValue('#prompt'),'')
  assert.match(await page.locator('#attachments').innerText(),/Тестовый навык/)
  await act('detach-skill')
  await ask('Нарисуй синий куб 128x128 в cube.png')
  await page.waitForSelector('.plugin-offer')
  await act('install-continue')
  await page.waitForSelector('.media-confirm')
  assert.equal(server.api.state().components.image.backend,'webui')
  assert.match(await page.locator('.media-confirm').innerText(),/128 × 128 px/)
  assert.equal(await page.locator('#approval details[open]').count(),0)
  await approve()
  await page.waitForSelector('.thumbnail img')
  await page.waitForFunction(()=>document.querySelector('.thumbnail img')?.naturalWidth===128)
  assert.equal(await page.locator('#thread .user').count(),1)
  assert.equal(await page.locator('.plugin-offer').count(),0)
  await snap('cube')
  await click('.thumbnail')
  await page.waitForSelector('img.preview')
  await page.keyboard.press('Escape')
  await ask('Создай файл guide.py с текстом «demo_context_378»')
  await approve()
  if(!real) {
    await ask('Объясни что в guide.py')
    await page.waitForSelector('.assistant .context')
    assert.match(await page.locator('.assistant .context').last().textContent(),/guide.py/)
  }
  await click('footer [data-action=settings]')
  const language = 'select[name=responseLanguage]'
  const customLanguage = 'input[name=customLanguage]'
  assert.equal(await page.inputValue(language),'auto')
  await page.selectOption(language,'custom')
  await page.fill(customLanguage,'русский / английский')
  await page.selectOption(language,'en')
  assert.equal(await page.locator(customLanguage).isDisabled(),true)
  await click('#settings-form [type=submit]')
  await page.waitForSelector('#dialog',{state:'hidden'})
  await page.reload()
  await page.waitForSelector('.chat-row.active')
  assert.equal(await page.locator('html').getAttribute('lang'),'en')
  assert.match(await page.locator('footer').innerText(),/Settings/)
  assert.match(await page.locator('#effort').innerText(),/Medium/)
  if (!real) {
    await ask('Как работает выбор языка?')
    await page.waitForSelector('.assistant .original')
    await page.getByText('The response is in English.',{exact:true}).waitFor()
    await click('.assistant .original summary')
    assert.equal(await page.locator('.original p').innerText(),'Это исходное сообщение на русском языке.')
    await page.reload()
    await page.waitForSelector('.assistant .original:not([open])')
  }
  await click('footer [data-action=settings]')
  assert.equal(await page.inputValue(language),'en')
  await page.selectOption(language,'ar')
  await click('#settings-form [type=submit]')
  await page.waitForSelector('html[lang=ar][dir=rtl]')
  await page.waitForSelector('#dialog',{state:'hidden'})
  await click('footer [data-action=settings]')
  await page.selectOption(language,'custom')
  assert.equal(await page.inputValue(customLanguage),'')
  await page.fill(customLanguage,'Татарский')
  await click('#settings-form [type=submit]')
  await page.waitForSelector('#dialog',{state:'hidden'})
  for (const theme of ['light', 'dark']) {
    await click('footer [data-action=settings]')
    assert.equal(await page.inputValue(language),'custom')
    assert.equal(await page.inputValue(customLanguage),'Татарский')
    await page.selectOption('select[name=theme]',theme)
    await click('#settings-form [type=submit]')
    await page.waitForSelector('html[data-theme='+theme+']')
    await page.reload()
    await page.waitForSelector('.chat-row.active')
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
  }
  await snap('dark')
  await page.setViewportSize({width:390,height:844})
  await snap('narrow')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth))
  await click('#expand')
  await act('search')
  await page.fill('#search-box','double')
  await click('#matches [data-action=select]')
  await page.waitForSelector('#thread .tool')
  assert.deepEqual(errors,[])
  console.log('Browser smoke OK')
} catch(err) {
  console.error(errors)
  if(page) {
    console.error((await page.locator('body').innerText()).slice(-1800))
    await snap('failure')
  }
  throw err
} finally {
  webui.close()
  await browser?.close()
  await server.close()
  await rm(home,{recursive:true,force:true})
}
