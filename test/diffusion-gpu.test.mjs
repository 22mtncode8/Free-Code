import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { packageTools } from '../src/setup/download.mjs'
import { clipTokens, directMLSize, dmlArchive } from '../src/setup/image-directml.mjs'
import { verifyRuntime, checkedModel } from '../src/setup/image-runtime.mjs'
import { diffusionBytes, diffusionSizes, localImage, samplingProgress, setupDiffusion, vulkanDevice } from '../src/setup/diffusion.mjs'

test('only completed denoising steps advance progress across split engine output',()=>{
  const steps=[]
  const observe=samplingProgress(20,n=>steps.push(n))
  assert.equal(observe(Buffer.from('\r  |########      | 12/20 - 500MB/s\r\n[I] loading 14/20 tensors\n')),false)
  assert.equal(observe(Buffer.from('\r  |==>       | 1/2')),false)
  assert.equal(observe(Buffer.from('0 -  25.89s/it - ETA 08:09\u001b[K\r  |====>     | 2/20 - 25s/it')),true)
  assert.equal(observe(Buffer.from('\nFC_STEP 2/20\nFC_STEP 21/20\nFC_STEP 3/7\nFC_ST')),false)
  assert.equal(observe(Buffer.from('EP 3/20\r\nFC_STEP 4/20\n')),true)
  assert.equal(observe(Buffer.from('GPU diagnostics: FC_STEP 7/20\n')),false)
  assert.deepEqual(steps,[1,2,3,4])
})

test('image sizes cover each backend and the extra decoder probe in auto mode',()=>{
  assert.equal(diffusionBytes,903675609)
  assert.equal(diffusionSizes.fast.cpu,diffusionBytes)
  assert.equal(diffusionSizes.photo.cpu,2488355575)
  assert.equal(diffusionSizes.photo.auto,diffusionSizes.photo.cpu+directMLSize('photo')+23999917)
  for (const quality of ['fast','photo']) {
    const {auto,cpu,gpu}=diffusionSizes[quality]
    assert.ok(auto >= cpu+directMLSize(quality,true))
    assert.ok(auto >= gpu)
    assert.ok(gpu >= directMLSize(quality)+23999917)
  }
})

test('Vulkan selection requires an advertised hardware ID and compares individual GPUs',()=>{
  assert.equal(vulkanDevice('CPU\tIntel Xeon\nVulkan 1.2 required'),undefined)
  assert.equal(vulkanDevice('Vulkan0\tllvmpipe\nVulkan1,CPU\tMixed'),undefined)
  const list='Vulkan0\tRadeon A\r\nVulkan1\tRadeon B\r\nVulkan2\tRadeon A\r\nCPU\tAMD\r\n'
  const gpus=[{name:'Radeon A',vramBytes:6},{name:'Radeon B',vramBytes:8},{name:'Radeon A',vramBytes:6}]
  assert.deepEqual(vulkanDevice(list,gpus),{id:'Vulkan1',gpuName:'Radeon B',vram:8})
})

test('CLIP tokenizer merges repeated pairs, preserves Unicode bytes and reserves the end token',()=>{
  const vocab={'aa</w>':11,aa:12,'a</w>':13,'Ã©</w>':14}
  const merges='#version: 0.2\na a</w>\na a\nÃ ©</w>\n'
  const ids=clipTokens('AAAA É',vocab,merges)
  assert.deepEqual(ids.slice(0,6),[49406,12,11,14,49407,49407])
  assert.equal(ids.length,77)
  const long=clipTokens('a '.repeat(100),vocab,merges)
  assert.deepEqual(long,[49406,...Array(75).fill(13),49407])
  assert.throws(()=>clipTokens('b',vocab,merges),/CLIP/)
})

test('image engine and model validation reject an extra DLL and same-size model tampering',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'fc-diffusion-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const folder=path.join(home,'runtime','packages')
  await mkdir(folder,{recursive:true})
  const sha=createHash('sha256').update('good').digest('hex')
  const spec={file:'test.onnx',bytes:4,sha,name:'model'}
  const file=path.join(folder,spec.file)
  await writeFile(file,'good')
  const signal=new AbortController().signal
  await verifyRuntime(folder,signal,{[spec.file]:sha})
  assert.equal(await checkedModel(home,spec,signal),file)
  await writeFile(path.join(folder,'extra.DLL'),'good')
  await assert.rejects(verifyRuntime(folder,signal,{[spec.file]:sha}),/модуль/)
  await writeFile(file,'evil')
  await assert.rejects(checkedModel(home,spec,signal),/model/)
})

test('an old Vulkan loader tries DirectML and only auto can fall back to CPU',
  {skip:process.platform!=='win32' || process.arch!=='x64'},async()=>{
    for (const mode of ['auto','gpu','cpu']) {
      const calls=[]
      const context={home:tmpdir(),hardware:{vulkan:'1.1.0'},signal:new AbortController().signal,
        paths:{sdEngine:'native',imageDevice:mode},progress(){},async unpack({archive}) {
          calls.push(archive.name)
          throw Error('driver unavailable')
        }}
      await assert.rejects(setupDiffusion(context),/driver unavailable/)
      assert.deepEqual(calls,[
        ...mode==='cpu'?[]:['ONNX Runtime DirectML'],
        ...mode==='gpu'?[]:['stable-diffusion.cpp']
      ])
    }
  })

test('a DirectML photo install reserves the device for the probe, leaving chat available during downloads',
  {skip:process.platform!=='win32' || process.arch!=='x64'},async t=>{
    const home=await mkdtemp(path.join(tmpdir(),'fc-exclusive-'))
    t.after(()=>rm(home,{recursive:true,force:true}))
    const events=[]
    const context={home,hardware:{vulkan:'1.1.0'},signal:new AbortController().signal,
      paths:{sdEngine:'native',imageQuality:'photo',imageDevice:'gpu'},progress(){},
      async unpack(){events.push('runtime')},
      async obtain(){events.push('decoder');return 'unused'},
      async withDevice(work){
        assert.equal(typeof work,'function')
        events.push('probe')
        throw Error('probe intercepted')
      }}
    await assert.rejects(setupDiffusion(context),/probe intercepted/)
    assert.deepEqual(events,['runtime','decoder','probe'])
  })

test('a cancelled DirectML probe never initiates a fallback download and GPU exposes memory errors',
  {skip:process.platform!=='win32' || process.arch!=='x64'},async()=>{
    for (const mode of ['auto','gpu']) {
      const abort=new AbortController()
      const calls=[]
      const context={home:tmpdir(),hardware:{vulkan:'1.1.0'},signal:abort.signal,progress(){},
        paths:{sdEngine:'native',imageQuality:'photo',imageDevice:mode},
        async unpack({archive}) {
          calls.push(archive.name)
          if (mode==='auto') abort.abort()
          throw Object.assign(Error('Unavailable'),{code:'LOW_VRAM'})
        }}
      await assert.rejects(setupDiffusion(context),mode==='auto'?{name:'AbortError'}:{code:'LOW_VRAM'})
      assert.deepEqual(calls,['ONNX Runtime DirectML'])
    }
  })

// Optional integration run against an already prepared, isolated Windows profile.
// Network is disabled so this test never initiates a multi-gigabyte download.
const prepared=process.env.FREE_CODE_IMAGE_TEST_HOME && path.resolve(process.env.FREE_CODE_IMAGE_TEST_HOME)
// Optional read-only DirectML weights in another library. Extract only the
// runtime in our disposable home, never unpack anything under that library.
const weightHome=process.env.FREE_CODE_IMAGE_TEST_WEIGHTS && path.resolve(process.env.FREE_CODE_IMAGE_TEST_WEIGHTS)
test('installed local image pipeline reports its actual backend and writes a PNG',
  {skip:(!prepared && !weightHome) || process.platform!=='win32' || process.arch!=='x64'},async t=>{
    const temp=await mkdtemp(path.join(tmpdir(),'fc-image-test-'))
    t.after(()=>rm(temp,{recursive:true,force:true}))
    const target=path.join(temp,'fox.png')
    const signal=AbortSignal.timeout(4200000)
    const paths={sdEngine:'native',imageQuality:process.env.FREE_CODE_IMAGE_TEST_QUALITY??'fast',
      imageDevice:process.env.FREE_CODE_IMAGE_TEST_DEVICE??'gpu'}
    const home=weightHome?path.join(temp,'isolated'):prepared
    const tools=packageTools({home,signal,request:async()=>{throw Error('Missing local asset')}})
    if(weightHome) {
      const storage=path.join(home,'runtime','packages')
      await mkdir(storage,{recursive:true})
      await copyFile(await checkedModel(weightHome,dmlArchive,signal),path.join(storage,dmlArchive.file))
      tools.obtain=spec=>checkedModel(weightHome,spec,signal)
    }
    const image=await setupDiffusion({home,paths,signal,progress(){},...tools,weightHome,preferDirectML:!!weightHome})
    const updates=[],start=performance.now()
    const result=await localImage({home,weightHome,components:{image},signal,imageProgress:event=>updates.push(event)},target,{
      prompt:'a photograph of a red fox in the snow',width:512,height:512,steps:20,seed:207})
    t.diagnostic(JSON.stringify({...result,renderSeconds:(performance.now()-start)/1000}))
    const png=await readFile(target)
    assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a')
    assert.equal(png.length,result.bytes)
    assert.equal(result.quality,paths.imageQuality)
    assert.equal(result.steps,paths.imageQuality==='photo'?20:1)
    const final=updates.slice(updates.findLastIndex(event=>event.step===0))
    assert.deepEqual(final.map(e=>e.step),Array.from({length:result.steps===1?1:result.steps+1},(_,i)=>i))
    assert.ok(final.every(e=>e.steps===result.steps && e.device===result.device && e.model===result.model))
    if (paths.imageDevice!=='auto') assert.equal(result.device,paths.imageDevice)
    if (result.device==='gpu') {
      assert.match(result.acceleration,/^(vulkan|directml)$/)
      assert.ok(result.gpuName)
    } else assert.equal(result.acceleration,'cpu')
  })
