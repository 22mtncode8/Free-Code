import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { API } from '../src/api.mjs'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { addFolder, setDefaultFolder } from '../src/models/storage.mjs'
import { openStore } from '../src/store.mjs'
import { models, modelFiles } from '../src/models/catalog.mjs'
import { directMLModel } from '../src/models/directml.mjs'
import { directMLDownloads } from '../src/models/directml-runtime.mjs'
import { runtimeSizes } from '../src/setup/llama-runtime.mjs'
import { diffusionSizes } from '../src/setup/diffusion.mjs'
import { modelOptions, recommend, recommendedTier, validateSelection, installModels } from '../src/setup/model-set.mjs'
import { kitKey } from '../src/setup/kit-trial.mjs'
import { estimateModels, GiB } from '../public/model-sizes.mjs'
import { settings } from '../src/settings.mjs'

const small={analysis:'q35-9',code:'coder-15',image:'fast',vision:true,device:'auto'}
const hardware={threads:24,ramBytes:48*GiB,freeRamBytes:28*GiB,freeDiskBytes:60*GiB,
  gpus:[{name:'first',vramBytes:6*GiB},{name:'second',vramBytes:6*GiB}],vulkan:'1.1.0',avx2:false}
function options(overrides={}) {
  const entries=models.map(({id,role,bytes,projector})=>({id,role,bytes,download:bytes,
    projector:projector?.bytes||0,visionDownload:projector?.bytes||0}))
  return {models:[...entries,{...directMLModel,download:directMLModel.bytes,standalone:true}],
    hardware:{...hardware,...overrides},diffusionSizes,runtimeSizes}
}
async function fixture(t) {
  const home=await mkdtemp(path.join(tmpdir(),'fc-model-choice-'))
  const store=await openStore(home)
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true})})
  const controller=new AbortController()
  const records=[]
  const engines={
    options:async()=>options(),runtime:async({device})=>({llamaPath:'llama-server',device}),
    packages:()=>({obtain:async spec=>{records.push(spec.file);return path.join(home,spec.file)}}),
    test:async model=>[{name:model.model,device:'cpu',fallback:'no-offload',headers:{Authorization:'secret'}}],
    setup:async(id,{config})=>{
      assert.equal(id,'image')
      assert.equal(config.paths.sdEngine,'native')
      return {backend:'native',quality:config.paths.imageQuality,requestedDevice:config.paths.imageDevice,device:'gpu',component:'Test'}
    }
  }
  const install=(selection=small,extra={})=>installModels(store,selection,()=>{},controller.signal,{...engines,...extra})
  return {home,store,controller,install,records}
}

test('recommendations account for disk, free RAM, CPU, Vulkan and the largest individual GPU',()=>{
  const data=options()
  const {quick,balanced,max}=recommend(data)
  assert.deepEqual(quick,{...small,analysis:'q35-9',code:'coder-7',image:'none'})
  assert.deepEqual(balanced,{...small,analysis:'q38-27',code:'coder-14',image:'photo'})
  assert.equal(max.analysis,'q4-35')
  assert.equal(max.code,'')
  assert.equal(recommendedTier(data,recommend(data)),'quick')
  data.tests={[kitKey(balanced)]:{passed:true}}
  assert.equal(recommendedTier(data,recommend(data)),'balanced')
  data.tests[kitKey(balanced)].passed=false
  assert.equal(recommendedTier(data,recommend(data)),'quick')
  assert.equal(recommend(options({vulkan:'1.3.0'})).balanced.analysis,'q38-27')
  assert.equal(recommend(options({vulkan:'1.3.0',gpus:[{vramBytes:24*GiB}]})).balanced.analysis,'q38-27')
  assert.deepEqual(recommend(options({d3d12:true})).directml,
    {analysis:'phi-dml',code:'',image:'none',device:'gpu',vision:false})
  assert.equal(recommend(options({d3d12:true,gpus:[{vramBytes:3*GiB}]})).directml,undefined)
  const tight=options({freeDiskBytes:12*GiB})
  assert.equal(recommend(tight).balanced.image,'none')
  assert.equal(recommend(tight).balanced.code,'')
  assert.equal(estimateModels(tight,recommend(tight).balanced).space,false)
  assert.equal(estimateModels(tight,recommend(tight).quick).space,true)
  assert.equal(recommend(tight).max.analysis,'q4-35')
  const maxCost=estimateModels(tight,recommend(tight).max)
  assert.equal(maxCost.missing,Math.ceil(maxCost.total+.55*GiB-tight.hardware.freeDiskBytes))
  const workstation=options({ramBytes:1024*GiB,freeRamBytes:870*GiB,freeDiskBytes:800*GiB})
  assert.equal(recommend(workstation).max.analysis,'ds41-flash')
  assert.equal(recommend(workstation).max.code,'coder-next')
  workstation.hardware.freeDiskBytes=55*GiB
  assert.equal(recommend(workstation).max.analysis,'q4-35')
  const compact=options({threads:2,ramBytes:4*GiB,freeRamBytes:2*GiB,freeDiskBytes:2*GiB,gpus:[]})
  const result=recommend(compact)
  assert.equal(recommendedTier(compact,result),null)
  assert.equal(result.quick.image,'none')
  assert.equal(estimateModels(compact,result.quick).space,false)
  assert.equal(estimateModels(compact,result.quick).memory,false)
  assert.equal(result.quick.analysis,'q35-9')
  const legacy={...result.quick,analysis:'q35-08',code:'coder-05'}
  assert.deepEqual(validateSelection(legacy),legacy)
  assert.throws(()=>validateSelection({...legacy,image:'photo'}))
  for (const host of [options({freeDiskBytes:0}),options({freeRamBytes:0,ramBytes:1*GiB})]) {
    assert.equal(recommendedTier(host,recommend(host)),null)
    assert.equal(recommend(host).max.analysis,'q4-35')
  }
  assert.equal(estimateModels(options({freeDiskBytes:null}),small).space,true)
})

test('the public catalog contains only display metadata and subtracts cached model bytes',async t=>{
  const {home,store}=await fixture(t)
  const target=path.join(home,'runtime','packages')
  await mkdir(target,{recursive:true})
  const entry=models[0]
  await writeFile(path.join(target,entry.filename+'.part'),'123')
  await writeFile(path.join(target,'llama-b13837-bin-win-vulkan-x64.zip.part'),'12345')
  await writeFile(path.join(target,'sdxs-512-17ef024.safetensors.part'),'123456')
  await writeFile(path.join(target,'rv14-434f8f9-unet-model.onnx.part'),'1234567')
  const partial=directMLDownloads.find(item=>item.folder && item.bytes>1e8)
  await mkdir(path.join(target,partial.folder))
  await writeFile(path.join(target,partial.folder,partial.file+'.part'),'hello')
  const data=await modelOptions(home)
  if (process.platform==='win32' && process.arch==='x64') {
    assert.equal(data.models.find(m=>m.id==='phi-dml').download,directMLModel.bytes-5)
  }
  assert.equal(data.models[0].download,entry.bytes-3)
  assert.equal(data.runtimeSizes.auto,runtimeSizes.auto-5)
  assert.equal(data.diffusionSizes.fast.cpu,diffusionSizes.fast.cpu-6)
  assert.equal(data.diffusionSizes.photo.auto,diffusionSizes.photo.auto-7)
  assert.equal(data.diffusionSizes.photo.cpu,diffusionSizes.photo.cpu)
  assert.equal(data.models[0].visionDownload,entry.projector.bytes)
  assert.equal(data.models.some(m=>m.sha || m.url || m.file || m.revision),false)
  for (const profile of models) for (const item of modelFiles(profile,true)) {
    assert.match(item.url,/^https:\/\/huggingface\.co\/.+\/resolve\/[a-f0-9]{40}\//)
    assert.match(item.sha,/^[0-9a-f]{64}$/)
  }
  const api=new API(store)
  assert.equal(api.state().welcome,api.state().starter)
  await api.call({op:'dismissWelcome'})
  assert.equal(api.state().welcome,false)
  assert.equal(store.config().model.model,'')
})

test('download plan rejects arbitrary model sources, role mismatches, flags and invalid devices',()=>{
  for (const change of [{code:'https://example.com'},{analysis:'../../evil'},{analysis:'coder-7'},
    {code:'q35-4'},{vision:'false'},{device:'cuda'},{image:1},{analysis:'phi-dml',vision:true},
    {analysis:'phi-dml',vision:false,device:'cpu'}]) {
    assert.throws(()=>validateSelection({...small,...change}))
  }
  assert.deepEqual(validateSelection({...small,gguf:'extra',url:'https://bad',llamaPath:'bad'}),small)
  assert.throws(()=>settings({model:{device:'all'}}))
  assert.throws(()=>settings({model:{gpuLayers:'1'}}))
  assert.throws(()=>settings({model:{provider:'directml',model:'other'}}))
  assert.throws(()=>settings({routing:{vision:{model:'text-only'}}}))
  assert.throws(()=>settings({routing:{enabled:1}}))
})

test('the picker identifies the configured set by managed files and routing, never by display name',async t=>{
  const {store,install}=await fixture(t)
  const {home}=store
  const preset=recommend(options()).balanced
  const api=new API(store)
  const current=async()=> (await api.call({op:'recommendations'})).configured
  assert.equal(await current(),null)
  await install(preset,{
    runtime:async({device})=>({llamaPath:path.join(home,'runtime','llama-b13837-cpu','llama-server.exe'),device}),
    packages:()=>({obtain:async spec=>path.join(home,'runtime','packages',spec.file)})
  })
  assert.deepEqual(await current(),preset)
  const original=store.config()
  store.configure({paths:{imageQuality:'fast'}})
  assert.deepEqual(await current(),{...preset,image:'none'})
  store.configure(original)
  for(const patch of [
    {routing:{enabled:false}},{routing:{analysis:original.model}},
    {model:{mmproj:''}},{model:{gguf:path.join(home,'custom.gguf')}},
    {model:{llamaPath:'llama-server'}},{model:{gpuLayers:1}},
    {routing:{code:{...original.routing.code,device:'cpu'}}}
  ]) {
    store.configure(patch)
    assert.equal(await current(),null)
    store.configure(original)
  }
  assert.deepEqual(await current(),preset)
})

test('a different download folder keeps the active local kit, including a 0.7 profile without access metadata',async t=>{
  const {home,store,install}=await fixture(t)
  const path2=path.join(home,'Другой диск')
  await mkdir(path2)
  const folderId=await addFolder(store,path2)
  await setDefaultFolder(store,folderId)
  const preset=recommend(options()).quick
  await install(preset,{
    runtime:async({device})=>({llamaPath:path.join(home,'runtime','llama-b13837-cpu','llama-server.exe'),device}),
    packages:({home})=>({obtain:async spec=>path.join(home,'runtime','packages',spec.file)})
  })
  const {model,routing}=store.config()
  for (const profile of [model,routing.code]) {
    assert.ok(profile.gguf.startsWith(path2+path.sep))
    delete profile.accessSource
    delete profile.parameterCount
  }
  store.set('settings',{...store.config(),mode:'agent',responseLanguage:'en',model,routing})
  assert.equal(store.config().model.accessSource,undefined)
  await setDefaultFolder(store,'profile')
  const api=new API(store)
  const current=await api.call({op:'recommendations'})
  assert.equal(current.configured,null)
  assert.equal(current.configuredFolderId,folderId)
  assert.deepEqual((await api.call({op:'recommendations',folderId})).configured,preset)
  const calls=[]
  const agent=new Assistant(store,catalog,async(profile,messages)=>{
    calls.push([profile.gguf,!!messages.at(-1).images])
    return 'done'
  })
  const projectPath=await mkdtemp(path.join(tmpdir(),'Мой новый проект '))
  t.after(()=>rm(projectPath,{recursive:true,force:true}))
  const project=await store.createProject('Проверка',projectPath)
  const chat=store.chats().find(c=>c.project===project.id).id
  await writeFile(path.join(project.root,'shot.png'),'test pixels')
  const run=(text,attachments=[])=>agent.run({chat,text,attachments},()=>{},new AbortController().signal)
  await run('Hello')
  await run('Распиши план реализации приложения')
  await run('Write a Python function')
  await run('Identify this',['shot.png'])
  assert.deepEqual(calls,[[model.gguf,false],[model.gguf,false],[routing.code.gguf,false],[model.gguf,true]])
  assert.deepEqual(store.messages(chat).filter(m=>m.role==='assistant').map(m=>m.detail.route.role),
    ['default','analysis','code','vision'])
})

test('model installation verifies each profile, commits routing and image plugin together and filters secrets',async t=>{
  const {install,store,records}=await fixture(t)
  store.configure({permissions:{mouse:'deny'},responseLanguage:'ru'})
  const result=await install({...small,image:'photo'})
  assert.equal(records.length,3)
  assert.match(records[2],/mmproj/)
  assert.equal(result.analysis.device,'cpu')
  assert.doesNotMatch(JSON.stringify(result),/secret|Authorization|headers/)
  const config=store.config()
  assert.equal(config.permissions.mouse,'deny')
  assert.equal(config.responseLanguage,'ru')
  assert.equal(config.routing.code.vision,false)
  assert.match(config.routing.code.model,/Coder 1.5B/)
  assert.equal(config.model.vision,true)
  assert.ok(config.model.mmproj)
  assert.equal(config.paths.sdEngine,'native')
  assert.equal(config.paths.imageQuality,'photo')
  assert.equal(store.get('components').image.device,'gpu')
  assert.ok(store.get('installed').includes('image'))
  assert.equal(store.get('modelWelcome'),true)
})

test('a failed, cancelled or stale install leaves the current selection and permissions intact',async t=>{
  const {install,store,controller}=await fixture(t)
  const original=store.configure({model:{model:'my-model'}})
  await assert.rejects(install(small,{options:async()=>options({freeDiskBytes:0})}),/места/)
  await assert.rejects(install(small,{test:async()=>{throw Error('load failed')}}),/load failed/)
  await assert.rejects(install(small,{setup:async()=>{throw Error('image failed')}}),/image failed/)
  assert.deepEqual(store.config(),original)
  await assert.rejects(install(small,{setup:async()=>{
    store.configure({model:{model:'keep-this'},permissions:{web:'deny'}})
    return {backend:'native'}
  }}),/Настройки изменились/)
  await assert.rejects(install(small,{setup:async()=>{
    controller.abort()
    return {backend:'native'}
  }}),{name:'AbortError'})
  assert.equal(store.config().model.model,'keep-this')
  assert.equal(store.config().permissions.web,'deny')
  assert.equal(store.get('installed').includes('image'),false)
  assert.equal(store.get('modelWelcome'),undefined)
})

test('a concurrent plugin removal is not reverted by an in-flight model set',async t=>{
  const {store,install}=await fixture(t)
  store.set('installed',['image','files'])
  await assert.rejects(install(small,{setup:async()=>{
    store.set('installed',['files'])
    return {backend:'native'}
  }}),/Настройки изменились/)
  assert.deepEqual(store.get('installed'),['files'])
  assert.equal(store.config().model.model,'')
})

test('DirectML-only profile does not install llama.cpp, change custom WebUI or persist a client path',async t=>{
  const {store,install,records}=await fixture(t)
  store.configure({paths:{sdEngine:'webui',sdUrl:'http://localhost:8211'}})
  const chosen={...small,analysis:'phi-dml',code:'',image:'none',vision:false,device:'gpu'}
  assert.equal(estimateModels(options(),chosen).total,directMLModel.bytes)
  await install(chosen,{runtime:()=>assert.fail('Unexpected GGUF runtime'),directml:async({home,withDevice})=>{
    assert.equal(home,store.home)
    return withDevice(()=>({provider:'directml',model:directMLModel.name,home:'untrusted'}))
  }})
  assert.deepEqual(records,[])
  const config=store.config()
  assert.equal(config.model.home,undefined)
  assert.equal(config.paths.sdEngine,'webui')
  assert.equal(config.model.provider,'directml')
  assert.equal(config.model.device,'gpu')
  assert.equal(config.model.context,4096)
  assert.equal(config.routing.code,null)
  assert.equal(config.paths.sdUrl,'http://localhost:8211')
})
