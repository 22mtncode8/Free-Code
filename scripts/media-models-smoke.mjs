// Opt-in Windows acceptance test. Only use the private test profile with pinned CPU runtimes.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { mkdir, mkdtemp, writeFile, readFile, readdir } from 'node:fs/promises'
import { startServer } from '../src/server.mjs'
import { paths } from '../src/paths.mjs'
import { inspectImport, finishImport } from '../src/models/import-local.mjs'
import { addFolder } from '../src/models/storage.mjs'
import { ffmpeg } from '../src/plugins/media/common.mjs'
import { editTool } from '../src/plugins/media/editor.mjs'
import { backgroundProvider, enhanceProvider } from '../src/studio/background-provider.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const dir=path.resolve('.local/fc08-experiments')
const home=path.join(dir,'lab')
const signal=AbortSignal.timeout(900000)
const external=path.join(dir,'media','u2netp.onnx')
const settings={ffmpeg:process.env.FFMPEG||'ffmpeg'}
const test=process.argv.includes('--speech')
const allowNetwork=test||process.argv.includes('--download')
const app=await startServer({home,updates:{request:async()=>{throw Error('offline')}}})
const store=app.api.store
store.set('modelWelcome',true)
const temp=await mkdtemp(path.join(dir,'проверка медиа '))
const models=path.join(temp,'Мои нейросети')
await mkdir(models)
const folder=await addFolder(store,models)
const browser=await chromium.launch({channel:'chrome',headless:true})
const page=await browser.newPage({locale:'ru-RU',viewport:{width:1250,height:910}})
const errors=[],requests=[]
const fetcher=globalThis.fetch
const log=(...args)=>console.log(new Date().toISOString(),...args)
const report={errors,requests}
const before=store.config()
const expected=store.get('mediaModels')||{}
const action=id=>page.locator('[data-action="'+id+'"]').first()
const card=id=>page.locator('[data-media-option="'+id+'"]')
const choice=page.locator('#media-role')
const root=page.locator('#media-panel')
const timeout=600000

async function choose(id,role) {
  await choice.selectOption(role)
  if (await card(id).getByText('Используется',{exact:true}).count()) return
  const assign=card(id).locator('[data-action=media-assign]')
  if (await assign.count()) await assign.click()
  else await card(id).locator('[data-action=media-fetch]').click()
  await page.waitForFunction(([id])=>document.querySelector('[data-media-option="'+id+'"] .media-caption')?.innerText.includes('Используется') ||
    document.querySelector('#toast:not([hidden])')?.textContent?.includes('ошибк'),[id],{timeout})
  log('selected',id)
  const item=store.get('registeredModels').find(e=>e.id===store.get('mediaModels')[role])
  assert.equal(item.provider,id)
  return item
}

try {
  globalThis.fetch=async (url,options)=>{
    requests.push(new URL(url).hostname)
    if(!allowNetwork)throw Error('Unexpected request during offline smoke')
    return fetcher(url,options)
  }
  page.on('pageerror',err=>errors.push(err.message))
  await page.route('**/*',route=>new URL(route.request().url()).origin===app.origin?route.continue():route.abort())
  page.setDefaultTimeout(25000)
  const proposal=await inspectImport(store,{kind:'file',paths:[external],confirmRead:true},()=>{},signal)
  assert.deepEqual(proposal.roles,['background'])
  log('confirmed import',proposal.name,proposal.download)
  const original=await readFile(external)
  const loaded=await finishImport(store,{ticket:proposal.ticket,approved:true},()=>{},signal)
  assert.ok(loaded.id)
  assert.deepEqual(await readFile(external),original)
  const duplicate=await inspectImport(store,{kind:'file',paths:[external],confirmRead:true},()=>{},signal)
  assert.equal(duplicate.duplicate,loaded.id)
  const announce=(await app.api.call({op:'state'})).updates.whatsNew.length
  await page.goto(app.url)
  if(announce) {
    await page.locator('#whats-new').waitFor()
    await page.locator('dialog:has(#whats-new) .actions [data-action=close]').click()
    await page.locator('#whats-new').waitFor({state:'hidden'})
  }
  await page.click('#model')
  await action('library').click()
  await action('media-models').click()
  await choice.waitFor()
  await choice.selectOption('background')
  for(const width of [320,390,768,1440]) {
    await page.setViewportSize({width,height:900})
    assert.equal(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,'panel overflows at '+width)
    await page.screenshot({path:path.join(temp,'catalog-'+width+'.png')})
  }
  for(const role of ['generateImage','editImage','background','tts','asr','videoAnalysis','generateVideo']) {
    await choice.selectOption(role)
    assert.ok(await root.locator('.media-pick').count()>=2)
  }
  assert.deepEqual(store.get('mediaModels')||{},expected)
  assert.equal(requests.length,0)
  await choose('u2netp','background')
  await choose('espcn','editImage')
  const ctx={settings,...paths(temp),signal,backgroundRemoval:backgroundProvider(store),enhancement:enhanceProvider(store)}
  const source=path.join(temp,'source.png')
  await ffmpeg(ctx,['-f','lavfi','-i','color=white:s=144x130,drawbox=x=30:y=30:w=80:h=68:c=red:t=fill',
    '-frames:v','1',source])
  const data=await readFile(source)
  const edit=await editTool.run({input:'source.png',output:'test.png',x:8,y:5,width:126,height:120,
    removeBackground:true,enhance:true},ctx)
  assert.equal(edit.method,'model+enhance')
  assert.deepEqual([edit.width,edit.height],[378,360])
  assert.deepEqual(await readFile(source),data)
  const raw=[]
  await ffmpeg(ctx,['-i',path.join(temp,'test.png'),'-pix_fmt','rgba','-f','rawvideo','pipe:1'],{onData:c=>raw.push(c)})
  const rgba=Buffer.concat(raw)
  assert.equal(rgba.length,edit.width*edit.height*4)
  const center=rgba[4*(180*378+189)+3]
  const edge=rgba[3]
  assert.ok(center>200 && edge<40,'expected transparent edge + opaque center, got '+edge+' and '+center)
  Object.assign(report,{edit,alpha:{center,edge},originalUnchanged:true,duplicate:true})
  log('edit',edit,center,edge)
  assert.deepEqual((await readdir(home)).filter(n=>n.startsWith('studio-')),[])
  await choice.selectOption('background')
  await page.selectOption('#media-choice','')
  await action('media-apply').click()
  await page.waitForFunction(()=>!document.querySelector('[data-media-option="u2netp"] .media-caption')?.innerText.includes('Используется'))
  await choice.waitFor()
  assert.equal(store.get('mediaModels')?.background,undefined)
  await assert.rejects(()=>ctx.backgroundRemoval(data,signal),/изменилась/)
  await choose('u2netp','background')
  if(test) {
    await choice.selectOption('tts')
    await page.selectOption('[name=folderId]',folder)
    await page.waitForFunction(id=>document.querySelector('#media-panel [name=folderId]')?.value===id,folder)
    const voice=await choose('piper-ru-denis','tts')||store.get('registeredModels').find(e=>e.id===store.get('mediaModels')?.tts)
    const prior=store.get('mediaModels')
    await assert.rejects(()=>app.api.call({op:'assignRegistered',id:voice.id,role:'generateImage'},signal),/Несовместимая/)
    assert.deepEqual(store.get('mediaModels'),prior)
    report.ttsMismatchRejected=true
    report.ttsPath=path.relative(dir,voice.root)
    log('tts blocked',report.ttsPath)
  }
  assert.deepEqual(before.permissions,store.config().permissions)
  assert.deepEqual(errors,[])
  if(!allowNetwork)assert.deepEqual(requests,[])
  await writeFile(path.join(temp,'report.json'),JSON.stringify(report,null,2))
  log('verified',path.relative(dir,temp))
} catch(error) {
  log('stage',errors,requests.length,await page.locator('#dialog').innerText({timeout:1500}).catch(()=>''))
  await page.screenshot({path:path.join(temp,'error.png')}).catch(()=>{})
  throw error
} finally {
  globalThis.fetch=fetcher
  await browser.close()
  await app.close()
}
