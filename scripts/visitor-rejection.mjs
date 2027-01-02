// Optional UI acceptance using a synthetic low-contrast suggestion. No model or user profile.
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { startServer } from '../src/server.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(tmpdir(),'fc-visitor-rejection-'))
const output=path.resolve('.local','fc08-sites')
const source='<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
  '<title>Мастерская</title><style>body{background:#fff;margin:8%;color:#214332;font:18px/1.4 system-ui}h1{font-size:30px}button{background:#174937;color:white;border:0;border-radius:20px;padding:12px 20px}</style></head>'+
  '<body><main><h1>Веломастерская</h1><p>Настройка тормозов от 900 ₽</p>'+
  '<button onclick="this.textContent=\'С 10 до 19\'">Время работы</button></main></body></html>'
let app,browser,page
const errors=[]
await mkdir(output,{recursive:true})
const dir=await mkdtemp(path.join(output,'reject-'))
const shot=name=>page.screenshot({path:path.join(dir,name+'.png')})
try{
  console.log(dir)
  app=await startServer({home,seed:{model:{model:'Fixture 9B'},effort:'max',mode:'agent',responseLanguage:'ru',projectContext:false,
    permissions:{read:'allow',write:'allow',web:'allow',browser:'allow',launch:'allow',shell:'deny'}},
    generate:async model=>{
      assert.equal(model.structuredReply,'sitePatch')
      return JSON.stringify({edits:[{path:'index.html',before:'#214332',after:'#eeeeee'}]})
    },updates:{request:async()=>Response.json({tag_name:'v0.7.0'})}})
  const {store}=app.api
  store.set('installed',['files','code','layout'])
  store.set('modelWelcome',true)
  const target=path.join(store.projects()[0].root,'index.html')
  await writeFile(target,source,{flag:'wx'})
  app.api.agent.previews={prepare:async()=>{throw Error('Rejected page should not launch')},remember:()=>{}}
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu','--mute-audio']})
  page=await browser.newPage({locale:'ru-RU',viewport:{width:1250,height:840}})
  page.setDefaultTimeout(45000)
  page.on('pageerror',err=>errors.push(err.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==app.origin){errors.push('Unexpected request outside the app');return route.abort()}
    if(url.pathname==='/hf-search')return route.fulfill({json:{models:[]}})
    return route.continue()
  })
  await page.goto(app.url)
  await page.waitForSelector('.chat-row.active')
  await page.fill('#prompt','Измени цвет текста на сайте index.html')
  await page.press('#prompt','Enter')
  // The actual chat UI asks to review proposed edits even in the allow
  // profile. Approve only this synthetic project's exact color substitution.
  await page.getByRole('button',{name:'Разрешить один раз',exact:true}).click()
  await page.waitForSelector('[data-action=visit-rejected]')
  assert.match(await page.locator('.message.error').last().innerText(),/Сохранена предыдущая версия/)
  await shot('chat')
  const response=page.waitForResponse(r=>r.url()===app.origin+'/api' && r.request().postDataJSON().op==='visitorCheck')
  await page.click('[data-action=visit-rejected]')
  const report=await (await response).json()
  assert.equal(report.rejected,true)
  assert.deepEqual(report.snapshots.map(s=>s.width),[320,390,768,1440])
  assert.ok(report.snapshots.every(s=>s.before!==s.after))
  await page.click('[data-visit="390"]')
  await page.waitForFunction(()=>document.querySelectorAll('.visitor-shots img').length===2 &&
    [...document.querySelectorAll('.visitor-shots img')].every(el=>el.naturalWidth===390))
  await shot('comparison')
  await page.setViewportSize({width:320,height:780})
  assert.ok(await page.locator('#dialog .body').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.equal(await readFile(target,'utf8'),source)
  assert.deepEqual(errors,[])
  console.log('Verified rejection, unchanged file, comparison in chat and four snapshot pairs')
}catch(error){
  if(page && !page.isClosed()){
    await shot('failure').catch(()=>{})
    console.error((await page.locator('body').innerText()).slice(-900))
  }
  throw error
}finally{
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
