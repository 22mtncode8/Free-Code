// Optional smoke test using an existing Playwright, Chrome, FFmpeg and Python.
// Synthetic paste events stay inside the test page. Never read or overwrite the OS clipboard.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { startServer } from '../src/server.mjs'
import { ffmpeg } from '../src/plugins/media/common.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(tmpdir(),'fc-studio-ui-'))
const settings={ffmpeg:process.env.FFMPEG||'ffmpeg',ffprobe:process.env.FFPROBE||'ffprobe'}
const shots=process.env.FREE_CODE_SHOTS
const errors=[]
let app,browser,page
const capture=async name=>{
  if(!shots)return
  await mkdir(shots,{recursive:true})
  await page.screenshot({path:path.join(shots,'studio-'+name+'.png'),animations:'disabled'})
}
const action=name=>page.locator('[data-studio="'+name+'"]')
const field=name=>page.locator('#dialog input[name="'+name+'"]')
const close=async()=>{
  await page.click('#dialog [data-action=close]')
  await page.waitForSelector('#dialog',{state:'hidden'})
}
async function preview(file) {
  await page.click('#files [data-action=preview][data-id="'+file+'"]')
  await page.waitForSelector('#dialog .studio')
}
async function fits(){
  const widths=await page.locator('#dialog .body,.studio,.studio-row,.studio-grid,.studio-list').evaluateAll(nodes=>
    nodes.filter(n=>n.scrollWidth>n.clientWidth+2).map(n=>[n.className,n.clientWidth,n.scrollWidth]))
  assert.deepEqual(widths,[])
}
async function paste(mode,png='') {
  await page.focus('#prompt')
  await page.evaluate(({mode,png})=>{
    const data=new DataTransfer()
    let directory
    if(mode==='image'){
      const bytes=Uint8Array.from(atob(png),c=>c.charCodeAt(0))
      data.items.add(new File([bytes],'image.png',{type:'image/png'}))
    } else if(mode==='folder'){
      const file=name=>({name,isFile:true,file:resolve=>resolve(new File(['demo'],name))})
      const batches=[[file('.env'),file('selected.py')],[file('not-selected.txt')],[]]
      directory={kind:'file',webkitGetAsEntry:()=>({name:'project',isDirectory:true,
        createReader:()=>({readEntries:ok=>ok(batches.shift())})})}
    } else if(mode==='multi'){
      for(const name of ['001.txt','002.txt'])data.items.add(new File(['text'],name))
    } else data.setData('text/plain','plain')
    const event=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data})
    if(directory)Object.defineProperty(event,'clipboardData',{value:{types:['Files'],files:[],items:[directory]}})
    document.querySelector('#prompt').dispatchEvent(event)
    if(event.defaultPrevented!==(mode!=='text'))throw Error('Incorrect text paste handling')
  },{mode,png})
}
try {
  app=await startServer({home,seed:{paths:settings,permissions:{read:'ask',write:'ask',media:'ask',shell:'ask'},
    responseLanguage:'ru',projectContext:false},updates:{request:async()=>Response.json({tag_name:'v0.7.0'})}})
  const {store}=app.api,root=store.projects()[0].root
  store.set('modelWelcome',true)
  store.set('installed',['terminal','files','code'])
  const src=name=>path.join(root,name)
  const ctx={settings}
  await ffmpeg(ctx,['-f','lavfi','-i','color=white:s=400x280,drawbox=x=130:y=90:w=140:h=100:c=red:t=fill',
    '-frames:v','1',src('source.png')])
  const original=await readFile(src('source.png'))
  await ffmpeg(ctx,['-f','lavfi','-i','testsrc=size=320x200:rate=25','-t','2',
    '-pix_fmt','yuv420p','-c:v','libx264',src('sample.mp4')])
  await ffmpeg(ctx,['-f','lavfi','-i','sine=frequency=300:duration=2',src('tone.wav')])
  await writeFile(src('broken.avi'),'not a media file')
  await writeFile(src('sample.py'),'import sys, time\nprint(sys.argv[1])\nprint("stderr",file=sys.stderr)\nif sys.argv[1]=="stop": time.sleep(20)\nsys.exit(5)')
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu','--mute-audio']})
  page=await browser.newPage({locale:'ru-RU',viewport:{width:1366,height:900},reducedMotion:'reduce'})
  page.setDefaultTimeout(12000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==app.origin){errors.push('Unexpected request to '+url.origin);return route.abort()}
    if(url.pathname==='/hf-search')return route.fulfill({json:{models:[]}})
    return route.continue()
  })
  await page.goto(app.url)
  await page.waitForSelector('.chat-row.active')
  await paste('text')
  await paste('folder')
  await page.waitForSelector('.studio-list')
  assert.equal(await page.locator('.studio-list input').count(),2)
  assert.equal(await page.locator('.studio-list input:checked').count(),0)
  assert.ok(!(await readdir(root)).includes('Вложения'))
  await page.locator('.studio-list input').first().check()
  await capture('folder')
  await page.click('#studio-attach')
  await page.waitForSelector('#attachments .chip')
  const copies=await readdir(src('Вложения'),{recursive:true})
  assert.ok(copies.some(name=>name.endsWith('selected.py')))
  assert.ok(!copies.some(name=>name.endsWith('not-selected.txt')||name.endsWith('.env')))
  await paste('image',original.toString('base64'))
  await page.waitForSelector('#studio-attach')
  // Chrome queues close asynchronously. A previous picker may finish
  // closing after the next paste has already populated the same dialog.
  await page.locator('#dialog').evaluate(el=>el.dispatchEvent(new Event('close')))
  await page.click('#studio-attach')
  await page.locator('#attachments .chip').nth(1).waitFor()
  await paste('multi')
  await page.locator('.studio-list input').last().uncheck()
  await page.click('#studio-attach')
  await page.locator('#attachments .chip').nth(2).waitFor()
  assert.match(await page.innerText('#attachments'),/image.png/)
  await page.locator('#attachments [data-action=detach]').last().click()
  assert.equal(await page.locator('#attachments .chip').count(),2)
  await page.click('#file-toggle')
  await preview('source.png')
  await page.waitForFunction(()=>document.querySelector('.studio-crop img')?.naturalWidth===400)
  const r=await page.locator('.studio-crop img').boundingBox()
  await page.mouse.move(r.x+30,r.y+20)
  await page.mouse.down()
  await page.mouse.move(r.x+360,r.y+260,{steps:5})
  await page.mouse.up()
  assert.ok(Number(await field('width').inputValue())>300)
  await field('resizeWidth').fill('160')
  await field('removeBackground').check()
  await action('render').click()
  await page.locator('.studio-compare figure:last-child img').waitFor()
  await capture('compare')
  await action('reset').click()
  assert.equal(await action('save').isDisabled(),true)
  assert.ok(!(await readdir(root)).includes('source-edit.png'))
  await field('width').fill('360')
  await field('resizeWidth').fill('180')
  await field('removeBackground').check()
  await action('render').click()
  await action('save').click()
  await page.locator('.studio-status [data-action=preview]').waitFor()
  assert.deepEqual(await readFile(src('source.png')),original)
  const result=await readFile(src('source-edit.png'))
  assert.equal(result.readUInt32BE(16),180)
  const chunks=[]
  await ffmpeg(ctx,['-i',src('source-edit.png'),'-pix_fmt','rgba','-f','rawvideo','pipe:1'],{onData:c=>chunks.push(c)})
  assert.equal(Buffer.concat(chunks)[3],0)
  await page.setViewportSize({width:390,height:820})
  await fits()
  await capture('mobile')
  await page.setViewportSize({width:1366,height:900})
  await close()
  for(const [name,tag] of [['tone.wav','audio'],['sample.mp4','video']]){
    await preview(name)
    await page.waitForFunction(tag=>document.querySelector('#dialog '+tag)?.readyState>=1,tag)
    await field('start').fill('0.2')
    await field('end').fill('0.9')
    await action('play').click()
    await page.waitForFunction(tag=>{
      const el=document.querySelector('#dialog '+tag)
      return el.paused && el.currentTime>=0.89 && el.currentTime<1.3
    },tag)
    await action('clip').click()
    await page.locator('.studio-status [data-action=preview]').waitFor()
    await capture(tag)
    await close()
  }
  await preview('broken.avi')
  await page.waitForFunction(()=>document.querySelector('.studio-status')?.textContent.includes('FFmpeg'))
  await close()
  await preview('sample.py')
  await page.waitForFunction(()=>document.querySelector('[name=interpreter]')?.value)
  assert.equal(await action('launch').isDisabled(),true)
  await field('args').fill('["ok"]')
  await action('check').click()
  await page.locator('.studio-command').waitFor()
  assert.match(await page.innerText('.studio-command'),/sample\.py/)
  await field('timeout').fill('20')
  assert.equal(await action('launch').isDisabled(),true)
  await action('check').click()
  await action('launch').click()
  await page.waitForFunction(()=>document.querySelector('.studio-status')?.textContent.includes('Код завершения 5'))
  assert.match(await page.innerText('.studio-log .stdout'),/ok/)
  assert.match(await page.innerText('.studio-log .stderr'),/stderr/)
  await capture('python')
  await field('args').fill('["stop"]')
  await action('check').click()
  await action('launch').click()
  await page.waitForFunction(()=>document.querySelector('.studio-log')?.textContent.includes('stop'))
  await action('stop').click()
  await page.waitForFunction(()=>document.querySelector('.studio-status')?.textContent.includes('Остановлено'))
  await close()
  assert.deepEqual(errors,[])
  console.log('Studio UI OK · isolated Chrome profile · simulated folder, screenshot, multiple files · PNG, MP4, WAV · codec error · Python exit and stop')
} catch(error){
  if(page && !page.isClosed()){
    await capture('failure').catch(()=>{})
    console.error((await page.locator('#dialog .body').textContent({timeout:500}).catch(()=>''))?.slice(-500),errors)
  }
  throw error
} finally {
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
