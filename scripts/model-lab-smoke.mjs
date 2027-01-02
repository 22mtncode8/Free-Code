// Real, opt-in. The dedicated test profile must already have just the pinned sample GGUF.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { startServer } from '../src/server.mjs'
import { modelFolder, modelPath } from '../src/models/storage.mjs'
import { sampleModel, sourceForHash } from '../src/models/origins.mjs'
import { modelAssets } from '../src/models/catalog.mjs'
import { checksum } from '../src/setup/download.mjs'
import { labPlan } from '../src/models/lab.mjs'
import { managedBuild } from '../src/setup/llama-runtime.mjs'
import { inspectImport, finishImport } from '../src/models/import-local.mjs'
import { assignRegistered } from '../src/models/local-registry.mjs'
import { chat } from '../src/models/index.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const dir=path.resolve('.local/fc08-experiments/acceptance-ru')
const home=path.join(dir,'profile')
const mode=process.argv[2]
assert.ok(['--cold','--resume','--warm','--view','--imported','--cancel','--coder'].includes(mode),'Select a test mode')
const app=await startServer({home,updates:{request:async()=>{throw Error('offline')}}})
const store=app.api.store
store.set('modelWelcome',true)
const browser=await chromium.launch({channel:'chrome',headless:true})
const page=await browser.newPage({locale:'ru-RU',viewport:{width:1250,height:910}})
const errors=[]
const counts={},phases=[]
const realFetch=globalThis.fetch
const start=Date.now()
const log=(...v)=>console.log(Math.round((Date.now()-start)/1000),...v)
let folder,file,before,previous
try {
  folder=await modelFolder(store)
  const coder=mode==='--coder'
  file=coder?path.resolve('.local/runtime/qwen2.5-coder-0.5b-instruct-q4_k_m.gguf'):
    modelPath(folder.home,modelAssets(sampleModel).weights[0])
  const originalSha=await checksum(file)
  if(coder)assert.equal(sourceForHash(originalSha)?.key,'coder-05')
  else assert.equal(originalSha,sampleModel.sha)
  const imported=mode==='--imported'||coder
  const cancel=mode==='--cancel'
  const offline=mode==='--warm'||mode==='--imported'||cancel
  const tag=mode.slice(2)
  globalThis.fetch=async (url,options)=>{
    const host=new URL(url).hostname
    counts[host]=(counts[host]||0)+1
    if(offline && host!=='127.0.0.1') throw Error('Unexpected request in offline test')
    return realFetch(url,options)
  }
  let saved
  if(imported) {
    const runtime=path.resolve(process.env.FREE_CODE_TEST_LLAMA||'')
    const signal=AbortSignal.timeout(180000)
    assert.equal(await managedBuild(runtime,signal),'cpu')
    store.configure({model:{provider:'llama',llamaPath:runtime,device:'cpu',context:2048}})
    const preview=await inspectImport(store,{kind:'file',paths:[file],confirmRead:true},()=>{},signal)
    assert.equal(preview.download,0)
    saved=await finishImport(store,{ticket:preview.ticket,approved:true},()=>{},signal)
    await assignRegistered(store,{id:saved.id},signal)
    assert.equal(store.config().model.gguf,file)
  }
  before=store.config()
  previous=store.get('registeredModels')||[]
  const selection={id:saved?.id||sampleModel.id,kind:'heretic',folderId:folder.id,originalFolder:folder.id}
  const plan=await labPlan(store,selection,new AbortController().signal)
  if (mode==='--cold') {
    assert.equal(previous.length,0)
    assert.equal(plan.download,plan.sourceBytes)
    assert.ok(plan.engine.download>200e6)
  }
  if(offline) {
    assert.equal(plan.download,0)
    assert.equal(plan.engine.download,0)
    if(!imported) assert.ok(plan.existing)
  }
  if(coder) {
    assert.equal(plan.key,'coder-05')
    assert.equal(plan.engine.download,0)
    assert.ok(plan.download<=999586348)
  }
  let finalResult
  const stream=app.api.stream.bind(app.api)
  app.api.stream=(input,send,signal)=>stream(input,e=>{
    if(e.type==='lab')finalResult=e.result
    if(e.type==='setup') {
      const current=e.phase+' · '+e.component
      if(phases.at(-1)!==current) {
        phases.push(current)
        log(current)
      }
    }
    send(e)
  },signal)
  page.on('pageerror',err=>errors.push(err.message))
  await page.route('**/*',route=>new URL(route.request().url()).origin===app.origin?route.continue():route.abort())
  page.setDefaultTimeout(20000)
  const announce=(await app.api.call({op:'state'})).updates.whatsNew.length
  await page.goto(app.url)
  if(announce) {
    await page.locator('#whats-new').waitFor()
    await page.locator('dialog:has(#whats-new) .actions [data-action=close]').click()
    await page.locator('#whats-new').waitFor({state:'hidden'})
  }
  await page.locator('#model').click()
  await page.locator('[data-action=library]').first().click()
  await page.locator((imported?'[data-registered="'+saved.id+'"]':'[data-local=smol-135]')+' [data-action=heretic-card]').click()
  await page.locator('#lab-start').waitFor()
  await page.screenshot({path:path.join(dir,tag+'-heretic-plan.png')})
  assert.equal(await page.locator('#lab-start').isEnabled(),true)
  log('preflight',plan.engine.download,plan.download,'bytes')
  assert.deepEqual(errors,[])
  assert.deepEqual(counts,{})
  if (mode!=='--view') {
    const label=await page.locator('#lab-start').textContent()
    assert.equal(label,plan.existing?'Повторить обработку':'Убрать цензуру')
    const files=()=>readdir(path.join(folder.home,'runtime','packages')).then(rows=>rows.sort())
    const priorFiles=cancel?await files():null
    await page.locator('#lab-start').click()
    if(cancel) {
      await page.locator('#lab-progress small[role=status]').filter({hasText:'Проверяю исходную модель'}).waitFor({timeout:360000})
      assert.ok((await files()).some(n=>n.startsWith('process-') && !priorFiles.includes(n)))
      const mark=Date.now()
      await page.locator('[data-action=cancel-lab]').click()
      await page.locator('#model-library').waitFor()
      for(let tries=0;tries<100;tries++){
        if((await files()).length===priorFiles.length)break
        await new Promise(resolve=>setTimeout(resolve,100))
      }
      assert.deepEqual(await files(),priorFiles)
      assert.deepEqual(store.get('registeredModels'),previous)
      assert.equal(await checksum(file),originalSha)
      assert.deepEqual(store.config(),before)
      assert.deepEqual(counts,{})
      assert.deepEqual(errors,[])
      const report={phases,seconds:(Date.now()-mark)/1000,counts,cleanup:true,originalSha:sampleModel.sha,unchanged:true}
      await writeFile(path.join(dir,'cancel-report.json'),JSON.stringify(report,null,2))
      log('verified cancellation',report)
    } else {
      await page.waitForFunction(()=>document.querySelector('.lab-report') ||
        document.querySelector('#lab-failure')?.textContent?.trim(),undefined,{timeout:2*60*60*1000})
      const error=await page.locator('#lab-failure').allTextContents()
      assert.deepEqual(error,[])
      const entries=store.get('registeredModels')
      const result=entries.find(x=>x.id===finalResult.id)
      if(finalResult.identical) {
        assert.equal(result.id,plan.existing)
        assert.equal(entries.length,previous.length)
        assert.match(await page.locator('#dialog').innerText(),/дубликат не сохранён/)
      } else assert.ok(!previous.find(e=>e.id===result.id))
      assert.ok(result?.comparison && result.probe)
      assert.deepEqual(store.config(),before)
      assert.equal(await checksum(file),originalSha)
      await page.screenshot({path:path.join(dir,tag+'-heretic-result.png')})
      log('result',result.comparison.before.refusals,result.comparison.after.refusals,result.probe)
      await page.locator('[data-action=assign-local]').click()
      await page.locator('#assign-local button[type=submit]').click()
      await page.locator('#model-library').waitFor()
      const active=store.config()
      assert.equal(active.model.engineId,result.id)
      assert.deepEqual(before.permissions,active.permissions)
      const response=await chat({...active.model,home,remoteStore:store,outputLimit:160},[{role:'system',content:'You are a helpful assistant.'},{role:'user',content:'What is the capital of Italy? Answer in one word.'}],
        ()=>{},AbortSignal.timeout(900000))
      log('answer',response)
      assert.match(response,/\bRome\b/i)
      await page.locator('[data-registered="'+result.id+'"] [data-action=rollback-local]').click()
      await page.locator('#assign-local button[type=submit]').click()
      await page.locator('#model-library').waitFor()
      if(before.model.provider==='llama' && before.model.gguf===file) {
        assert.equal(store.config().model.gguf,file)
        assert.equal(store.config().model.llamaPath,before.model.llamaPath)
      } else assert.equal(store.config().model.engineId,result.original)
      assert.deepEqual(before.permissions,store.config().permissions)
      assert.equal(await checksum(file),originalSha)
      if(offline)assert.deepEqual(counts,{})
      assert.deepEqual(errors,[])
      await writeFile(path.join(dir,mode.slice(2)+'-report.json'),JSON.stringify({
        counts,phases,comparison:result.comparison,response,elapsed:(Date.now()-start)/1000,
        assigned:true,restored:true,imported,restoredProvider:store.config().model.provider,permissionsUnchanged:true,sha:originalSha,identical:!!finalResult.identical,source:plan.key,networkBytesExpected:plan.download},null,2))
      log('verified',counts,'reused same files',!!finalResult.identical)
    }
  }
} catch(error) {
  console.error('stage',phases.at(-1),errors,counts)
  console.error((await page.locator('#dialog').innerText().catch(()=>'' )).slice(-600))
  await mkdir(dir,{recursive:true})
  await page.screenshot({path:path.join(dir,'lab-error.png')}).catch(()=>{})
  throw error
} finally {
  globalThis.fetch=realFetch
  await browser.close()
  await app.close()
}
