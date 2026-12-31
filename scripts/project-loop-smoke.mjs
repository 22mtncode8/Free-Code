// Real editor, chat UI, test process and database. Only model replies are
// scripted, so this check does not need a model download, an API or a GPU.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startServer } from '../src/server.mjs'

const home=await mkdtemp(path.join(os.tmpdir(),'fc-test-run-'))
const shots=process.env.FREE_CODE_SHOTS
const {chromium}=createRequire(import.meta.url)('playwright')
const queue=[
  {brief:'Исправить расчёт цены со скидкой.',tasks:[{title:'Проверить скидки в price.mjs',check:'Все три теста проходят',requiresAction:true}]},
  {tool:'code.edit',args:{path:'price.mjs',before:'price*discount/100',after:'price*(100-discount)/100'}},
  'Исправил расчёт цены и запустил тесты.',
  {ok:true,summary:'Оба повторных запуска подтвердили результат.'},
  {ok:true,answer:'Исправил расчёт в price.mjs. При скидке 15% цена снижается с 200 до 170. Все три теста прошли дважды.'}
]
let app,browser
try {
  app=await startServer({home,seed:{responseLanguage:'ru',model:{model:'Пример 9B',context:8192},taskMode:'continuous',
    permissions:{read:'allow',write:'allow',shell:'allow'}},generate:async (_,messages)=>{
      if (queue.length===4) assert.match(messages.at(-1).content,/AssertionError|not ok/)
      assert.ok(queue.length)
      const next=queue.shift()
      return typeof next==='string'?next:JSON.stringify(next)
    }})
  const {store}=app.api
  store.set('modelWelcome',true)
  const root=store.projects()[0].root
  await writeFile(path.join(root,'price.mjs'),'export const priceAfter=(price,discount)=>price*discount/100\n')
  const tests=[
    "import {priceAfter} from './price.mjs'",
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    ...[[0,200],[15,170],[100,0]].map(([discount,value])=>
      "test('Скидка "+discount+"%',()=>assert.equal(priceAfter(200,"+discount+"),"+value+"))")
  ].join('\n')
  await writeFile(path.join(root,'price.test.mjs'),tests)
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage({locale:'ru-RU',viewport:{width:1366,height:900},reducedMotion:'reduce'})
  const errors=[]
  page.setDefaultTimeout(25000)
  page.on('pageerror',err=>errors.push(err.message))
  await page.goto(app.url)
  await page.waitForSelector('.chat-row.active')
  await page.fill('#prompt','Запусти тесты проекта и исправь расчёт скидки в price.mjs.')
  await page.keyboard.press('Enter')
  await page.waitForSelector('#send:not(.busy)')
  await page.waitForSelector('.message.assistant .plan-tests').catch(async error=>{
    console.error('Remaining replies:',queue.length,'Errors:',errors,'UI:',(await page.innerText('body')).slice(-1150))
    throw error
  })
  const status=await page.innerText('.message.assistant .plan-tests')
  assert.match(status,/Тесты пройдены/)
  assert.match(status,/3 \/ 3/)
  assert.match(status,/Запусков тестов · 3/)
  assert.match(status,/Исправлений · 1/)
  assert.equal(await readFile(path.join(root,'price.test.mjs'),'utf8'),tests)
  assert.match(await readFile(path.join(root,'price.mjs'),'utf8'),/100-discount/)
  await page.reload()
  await page.click('.message.assistant .plan-progress summary')
  assert.equal(await page.innerText('.message.assistant .plan-tests'),status)
  if (shots) {
    await mkdir(shots,{recursive:true})
    await page.locator('.message.assistant').scrollIntoViewIfNeeded()
    await page.screenshot({path:path.join(shots,'Free-Code-autotest.png')})
  }
  assert.equal(queue.length,0)
  assert.deepEqual(errors,[])
  console.log('Continuous project UI: red → source edit → green twice, saved counters after reload OK')
} finally {
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
