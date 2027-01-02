// Manual integration check. Use a pre-verified CPU runtime and an existing
// SmolLM2 135M Q4_K_M file. Do not fetch a model or modify a real profile.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startServer } from '../src/server.mjs'
import { managedBuild } from '../src/setup/llama-runtime.mjs'
import { registeredModels, assignRegistered } from '../src/models/local-registry.mjs'
import { verifyGGUFProfile } from '../src/models/gguf-integrity.mjs'
import { stopModels } from '../src/models/index.mjs'
import { pickerScript } from '../src/native.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
// Validate the real Windows Forms controls and PowerShell serialization without
// opening a modal dialog on someone's desktop. Only the user's selection is fake.
for (const kind of ['modelFile','modelParts']) {
  const script="$ProgressPreference='SilentlyContinue'\n"+pickerScript(kind).replace('$d.ShowDialog($owner) -eq "OK"',
    '$d.Multiselect -eq $'+(kind==='modelParts'?'true':'false')+' -and $d.Filter.Contains("*.gguf")')
    .replace('@($d.FileNames)','@("C:\\Модели\\Пример.gguf")')
  const out=execFileSync(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-STA','-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,timeout:30000,encoding:'utf8'})
  assert.deepEqual(JSON.parse(out.trim()),['C:\\Модели\\Пример.gguf'])
}
const runtime=path.resolve(process.argv[2]),gguf=path.resolve(process.argv[3])
assert.equal(await managedBuild(runtime,AbortSignal.timeout(60000)),'cpu')
const before=await stat(gguf)
const home=await mkdtemp(path.join(os.tmpdir(),'fc-import-ui-'))
const errors=[],previews=[],picks=[]
let app,browser,page
try {
  const model={provider:'llama',llamaPath:runtime,device:'cpu',context:2048}
  app=await startServer({home,seed:{model,responseLanguage:'ru',projectContext:false}})
  await app.api.call({op:'dismissWelcome'})
  const store=app.api.store
  const call=app.api.call.bind(app.api)
  app.api.call=(input,...args)=>{
    if (input.op!=='pick') return call(input,...args)
    picks.push(input.kind)
    return Promise.resolve([gguf])
  }
  const stream=app.api.stream.bind(app.api)
  app.api.stream=(input,send,signal)=>stream(input,event=>{
    if (event.type==='importPreview') previews.push(event.result)
    return send(event)
  },signal)
  browser=await chromium.launch({channel:'chrome',headless:true})
  page=await browser.newPage({locale:'ru-RU',viewport:{width:1280,height:840}})
  page.setDefaultTimeout(25000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/hf-search',route=>route.fulfill({json:{models:[]}}))
  await page.goto(app.url)
  await page.waitForSelector('.chat-row.active')
  const action=key=>page.locator('#dialog [data-action="'+key+'"]').first()
  await page.click('#model')
  await action('library').click()
  await action('model-import').click()
  const check=action('inspect-import')
  await page.fill('#import-paths','"'+gguf+'"')
  await check.click()
  await page.locator('#import-preview h3').waitFor()
  assert.equal(previews[0].download,0)
  assert.equal(previews[0].source,'smol-135')
  assert.equal(registeredModels(store).length,0)
  for (const width of [320,390,768,1440]) {
    await page.setViewportSize({width,height:820})
    const overflow=await page.locator('#import-local').evaluate(el=>el.scrollWidth-el.clientWidth)
    assert.ok(overflow<=1,'overflow at '+width+'px '+overflow)
  }
  await check.click()
  await action('model-import').waitFor({timeout:110000})
  const [item]=registeredModels(store)
  assert.equal(item.source,'smol-135')
  assert.equal(item.profile.gguf,gguf)
  assert.equal(item.profile.device,'cpu')
  assert.ok(item.profile.parameterCount>130000000)
  assert.equal(item.profile.vision,false)
  assert.equal(item.external,true)
  await action('model-import').click()
  await action('browse-import').click()
  await check.click()
  await page.locator('#import-preview h3').waitFor()
  assert.deepEqual(picks,['modelFile'])
  assert.equal(previews[1].duplicate,item.id)
  await check.click()
  await action('model-import').waitFor()
  assert.equal(registeredModels(store).length,1)
  // Simulate an unplugged volume in the disposable registry only. The real
  // source model is never renamed, copied or written by this test.
  await assignRegistered(store,{id:item.id},AbortSignal.timeout(60000))
  assert.equal(await verifyGGUFProfile(store,store.config().model),0)
  const missing=path.join(home,'removed-volume')
  const offline={...item,root:missing,profile:{...item.profile,gguf:path.join(missing,path.basename(gguf))}}
  store.set('registeredModels',[offline])
  store.configure({model:offline.profile})
  await action('model-import').click()
  await page.fill('#import-paths',gguf)
  await check.click()
  await page.locator('#import-preview h3').waitFor()
  assert.equal(previews[2].reconnect,missing)
  assert.match(await check.innerText(),/Заменить путь/)
  await check.click()
  await action('model-import').waitFor()
  assert.equal(registeredModels(store).length,1)
  assert.equal(registeredModels(store)[0].id,item.id)
  assert.deepEqual(store.config().model,item.profile)
  assert.equal(await verifyGGUFProfile(store,store.config().model),0)
  assert.equal((await stat(gguf)).mtimeMs,before.mtimeMs)
  assert.deepEqual(errors,[])
  console.log('PASS real CPU import',item.name,item.profile.parameterCount,item.roles,
    '· runtime download 0 · duplicate recognized via picker fixture · offline relink · widths 320/390/768/1440')
} catch(error) {
  console.error(errors.slice(0,4))
  console.error((await page?.locator('body').innerText())?.slice(-1000))
  throw error
} finally {
  await browser?.close()
  await stopModels()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
