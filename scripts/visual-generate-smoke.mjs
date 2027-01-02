// Optional: path to the read-only directory containing the pinned SDXS checkpoint and CLI archive.
import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import { mkdir, mkdtemp, copyFile, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { openStore } from '../src/store.mjs'
import { inspectImport, finishImport } from '../src/models/import-local.mjs'
import { assignRegistered, registeredModels } from '../src/models/local-registry.mjs'
import { imageProvider } from '../src/models/visual-runtime.mjs'
import { imagePlugin } from '../src/plugins/media/graphics.mjs'
import { diffusionWeights, visualArchive } from '../src/setup/diffusion.mjs'
import { checksum } from '../src/setup/download.mjs'
import { paths } from '../src/paths.mjs'

const source=path.resolve(process.argv[2])
const signal=AbortSignal.timeout(900000)
const tmp=await mkdtemp(path.resolve('.local/fc08-experiments/тест иллюстрации '))
const home=path.join(tmp,'profile')
const store=await openStore(home)
const real=globalThis.fetch
const requests=[]
globalThis.fetch=async url=>{requests.push(new URL(url).hostname);throw Error('offline test')}
const report={}
try {
  const [model]=diffusionWeights('fast')
  const file=path.join(source,model.file)
  const archive=path.join(source,visualArchive.file)
  assert.equal(await checksum(archive,signal),visualArchive.sha)
  const cache=path.join(home,'runtime','packages')
  await mkdir(cache,{recursive:true})
  await copyFile(archive,path.join(cache,visualArchive.file),constants.COPYFILE_EXCL)
  const started=performance.now()
  const preview=await inspectImport(store,{kind:'file',paths:[file],confirmRead:true},()=>{},signal)
  assert.deepEqual(preview.roles,['generateImage'])
  assert.equal(preview.download,0)
  assert.equal(preview.trialImageSize,256)
  assert.ok(!preview.configurationOnly)
  const saved=await finishImport(store,{ticket:preview.ticket,approved:true},()=>{},signal)
  assert.equal(saved.trialImageSize,preview.trialImageSize)
  assert.ok(!saved.configurationOnly)
  report.probe=registeredModels(store).find(item=>item.id===saved.id).probe
  assert.equal(report.probe.trialImageSize,256)
  assert.ok(report.probe.bytes>1024)
  assert.ok(!(await readdir(home)).some(name=>name.startsWith('image-probe-')))
  await assignRegistered(store,{role:'generateImage',id:saved.id},signal)
  report.selectedSec=(performance.now()-started)/1000
  const provider=imageProvider(store)
  assert.ok(provider)
  await assert.rejects(assignRegistered(store,{id:saved.id,role:'tts'},signal),/Несовместимая/)
  const progress=[]
  const ctx={home,...paths(tmp),settings:{sdEngine:'webui'},signal,assignedImage:provider,
    imageProgress:e=>progress.push(e)}
  const generate=imagePlugin.tools.find(t=>t.name==='image.generate')
  const begin=performance.now()
  const output='result.png'
  const result=await generate.run({output,width:512,height:512,seed:42,
    prompt:'Studio photograph of a shiny red apple on a pale green tabletop, soft shadows, centered, no text'},ctx)
  report.elapsedSec=(performance.now()-begin)/1000
  const png=await readFile(path.join(tmp,output))
  assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16),512)
  assert.equal(png.readUInt32BE(20),512)
  assert.ok(png.length>12000)
  assert.equal(result.device,'cpu')
  assert.equal(result.steps,1)
  assert.ok(progress.length>0)
  assert.equal(result.model,'SDXS 512')
  await assignRegistered(store,{role:'generateImage',id:''},signal)
  await assert.rejects(provider.resolve(signal),/изменился/)
  assert.equal(await checksum(file,signal),model.sha)
  assert.deepEqual(requests,[])
  Object.assign(report,{result,progress,requests,sha:model.sha,originalPreserved:true,staleAssignmentRejected:true})
  await writeFile(path.join(tmp,'report.json'),JSON.stringify(report,null,2))
  console.log(tmp,report)
} finally {
  globalThis.fetch=real
  store.close()
  // Only the disposable profile and CLI copy are removed. Preserve the result and metrics.
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
