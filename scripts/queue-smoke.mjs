// Real browser/server/chat state. Model generation is held by the test so
// preemption, chat switching and reload are deterministic without a model.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,rm} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {startServer} from '../src/server.mjs'

const home=await mkdtemp(path.join(os.tmpdir(),'fc-queue-'))
const shots=process.env.FREE_CODE_SHOTS
const {chromium}=createRequire(import.meta.url)('playwright')
const errors=[],requests=[],gates=[],active=new Set()
let app,browser,page
function hold(){
  const ready=Promise.withResolvers(),reply=Promise.withResolvers()
  gates.push({ready,reply})
  return {reject:()=>reply.reject(Error('Тестовый сбой')),started:ready.promise,release:()=>reply.resolve('Проверено.')}
}
try {
  if(shots) await mkdir(shots,{recursive:true})
  app=await startServer({home,seed:{responseLanguage:'ru',model:{model:'Пример 9B'},projectContext:false,
    permissions:{read:'allow',write:'allow'}},generate:async(_,messages,onToken,signal)=>{
      signal.throwIfAborted()
      const gate=gates.shift()
      if (!gate) return 'Готово.'
      gate.ready.resolve()
      signal.addEventListener('abort',()=>gate.reply.reject(signal.reason),{once:true})
      return gate.reply.promise
    }})
  const {api}=app
  api.store.set('modelWelcome',true)
  const stream=api.stream.bind(api)
  api.stream=async(input,...args)=>{
    if(input.op!=='run') return stream(input,...args)
    if(active.has(input.chat)) errors.push('overlap in '+input.chat)
    active.add(input.chat)
    requests.push(input)
    try {return await stream(input,...args)}
    finally {active.delete(input.chat)}
  }
  browser=await chromium.launch({channel:'chrome',headless:true})
  page=await browser.newPage({locale:'ru-RU',viewport:{width:1366,height:840},reducedMotion:'reduce'})
  page.setDefaultTimeout(18000)
  page.on('pageerror',err=>errors.push(err.message))
  const send=async value=>{await page.fill('#prompt',value);await page.press('#prompt','Enter')}
  const queue=page.locator('#message-queue')
  const rows=queue.locator('li')
  const idle=()=>page.waitForSelector('#send:not(.busy)')
  const waitN=n=>page.waitForFunction(count=>document.querySelectorAll('#message-queue li').length===count,n)
  const click=name=>page.click('[data-action="'+name+'"]')
  const waitStarted=async gate=>{
    const timeout=AbortSignal.timeout(18000)
    await Promise.race([gate.started,new Promise((_,reject)=>timeout.addEventListener('abort',()=>reject(Error('generation did not start'))))])
  }
  await page.goto(app.url)
  await page.waitForSelector('.chat-row.active')
  const first=hold()
  await send('Текущий вопрос')
  await waitStarted(first)
  await send('В очереди номер один')
  await page.fill('#prompt','Удалить')
  await page.click('#enqueue')
  await send('Срочный вопрос')
  await waitN(3)
  await rows.nth(1).locator('[data-action=queue-remove]').click()
  await rows.first().locator('.queue-text').click()
  await page.fill('#edit-queued textarea','Следующий вопрос')
  await page.click('#edit-queued [type=submit]')
  await waitN(2)
  assert.match(await rows.first().innerText(),/Следующий вопрос/)
  assert.equal(requests.length,1)
  await page.fill('#prompt','Черновик для сохранения')
  if(shots) await page.screenshot({path:path.join(shots,'Free-Code-queue.png')})
  for(const width of [320,390,720,1024,1366]) {
    await page.setViewportSize({width,height:800})
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('#message-queue,.controls,#composer,#deck')]
      .filter(el=>el.clientWidth+2<el.scrollWidth).map(el=>el.id||el.className)),[])
    if(width===320 && shots) await page.screenshot({path:path.join(shots,'Free-Code-queue-small.png')})
  }
  await rows.last().locator('[data-action=queue-now]').click()
  await page.waitForSelector('.message.user:has-text("Следующий вопрос")')
  await idle()
  assert.deepEqual(requests.map(r=>r.text),['Текущий вопрос','Срочный вопрос','Следующий вопрос'])
  assert.match(await page.innerText('#thread'),/Остановлено/)
  assert.equal(await page.inputValue('#prompt'),'Черновик для сохранения')
  assert.equal(await queue.isVisible(),false)

  const background=hold()
  await send('Длинный вопрос')
  await waitStarted(background)
  await page.setInputFiles('#upload',{name:'example.txt',mimeType:'text/plain',buffer:Buffer.from('Пример')})
  await page.waitForSelector('#attachments .chip')
  await send('Вопрос с вложением')
  await waitN(1)
  assert.match(await rows.first().innerText(),/example\.txt/)
  const previous=requests.at(-1).chat
  await page.click('nav [data-action=new-chat]')
  await page.waitForFunction(id=>localStorage.getItem('currentChat')!==id,previous)
  assert.equal(await queue.isVisible(),false)
  await page.fill('#prompt','Другой чат')
  background.release()
  await page.waitForSelector('.chat-row:not(.active) .spinner',{state:'hidden'})
  assert.equal(requests.at(-1).chat,previous)
  assert.equal(requests.at(-1).text,'Вопрос с вложением')
  assert.match(requests.at(-1).attachments[0],/\.txt$/)
  assert.equal(await page.inputValue('#prompt'),'Другой чат')
  assert.equal(await page.locator('#thread .message').count(),0)

  const paused=hold()
  await send('Второй чат')
  await waitStarted(paused)
  await send('Следующий <img src=x onerror=alert()>')
  await waitN(1)
  assert.equal(await queue.locator('img').count(),0)
  await page.keyboard.press('Escape')
  await idle()
  await page.waitForSelector('[data-action=queue-resume]')
  const count=requests.length
  await page.reload()
  await page.waitForSelector('[data-action=queue-resume]')
  assert.equal(requests.length,count)
  assert.equal(await queue.locator('img').count(),0)
  await click('queue-resume')
  await page.waitForSelector('.message.user:has-text("Следующий <img")')
  await idle()
  assert.equal(requests.length,count+1)
  assert.notEqual(requests.at(-1).chat,previous)
  assert.equal(await queue.isVisible(),false)
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('free-code-queue-v1')),null)
  // Finishing the current turn cannot race an edit dialog, and a manual
  // pause must not preempt the model that is still answering.
  const editing=hold()
  await send('Изменение между ходами')
  await waitStarted(editing)
  await send('До изменения')
  await click('queue-edit')
  await page.fill('#edit-queued textarea','После изменения')
  const beforeEdit=requests.length
  editing.release()
  await idle()
  assert.equal(requests.length,beforeEdit)
  await page.click('#edit-queued [type=submit]')
  await page.waitForSelector('.message.user:has-text("После изменения")')
  await idle()
  assert.equal(requests.length,beforeEdit+1)
  const manual=hold()
  await send('Ожидание паузы')
  await waitStarted(manual)
  await send('Дождался продолжения')
  await click('queue-pause')
  assert.equal(await page.locator('#send.busy').count(),1)
  manual.release()
  await idle()
  assert.equal(requests.at(-1).text,'Ожидание паузы')
  await click('queue-resume')
  await page.waitForSelector('.message.user:has-text("Дождался продолжения")')
  await idle()
  const failed=hold()
  await send('Ожидание ошибки')
  await waitStarted(failed)
  await send('После ошибки')
  failed.reject()
  await page.waitForSelector('[data-action=queue-resume]')
  await idle()
  assert.equal(requests.at(-1).text,'Ожидание ошибки')
  await click('queue-remove')
  assert.equal(await queue.isVisible(),false)
  assert.deepEqual(errors,[])
  console.log('Queue: FIFO, priority interruption, editor, delete, pending draft, 5 widths, attachments, background chat, Esc, reload, resume OK')
} catch(error) {
  console.error('Test UI',await page?.locator('body').innerText().then(s=>s.slice(-900)).catch(()=>''),requests.map(r=>r.text),errors)
  throw error
} finally {
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
