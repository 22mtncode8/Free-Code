import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { openStore } from '../src/store.mjs'
import { API } from '../src/api.mjs'
import { comparisonChoices, compareModels, assignWinner } from '../src/models/compare.mjs'
import { languageEntry, registerLocal, inspectLocalFile } from '../src/models/local-registry.mjs'
import { directMLModel } from '../src/models/directml-runtime.mjs'
import { estimateTask, taskTimer } from '../src/task-estimate.mjs'
import { pcDiagnostics } from '../src/benchmark.mjs'
import { GiB } from '../public/model-sizes.mjs'

const deadline=()=>AbortSignal.timeout(12000)
const first={provider:'llama',model:'Alpha 9B',gguf:'private-A.gguf',context:8192}
const second={provider:'llama',model:'Beta 14B',gguf:'private-B.gguf',context:4096}

async function setup(t,config={}) {
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-test-compare-'))
  const store=await openStore(home,{model:first,routing:{enabled:true,code:second},...config})
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  const {id:project,root}=store.projects()[0]
  const file='исходник.js'
  await writeFile(path.join(root,file),'const n = 1')
  const options=await comparisonChoices(store,deadline(),async()=>[])
  const [a,b]=options.models
  const input={ticket:options.ticket,project,role:'code',task:'Set n to 2',files:[file],confirmRead:true,output:file,
    left:a?.id,right:b?.id,checks:['n = 2']}
  return {store,home,root,project,input,options,file}
}

test('two isolated runs receive identical selected inputs, check syntax without execution and retain the original',async t=>{
  const {store,root,input,options,file}=await setup(t)
  assert.equal(options.models.length,2)
  assert.doesNotMatch(JSON.stringify(options),/private-|gguf|127\.0\.0\.1/)
  const prompts=[]
  const result=await compareModels(store,input,deadline(),async(model,messages,emit)=>{
    prompts.push(messages)
    assert.equal(model.temperature,0)
    assert.ok(model.outputLimit>0)
    emit('start')
    return prompts.length===1?'const n = 2; throw Error("this is not executed")':'const n = ;'
  })
  assert.deepEqual(prompts[0],prompts[1])
  assert.match(prompts[0][1].content,/const n = 1/)
  const [a,b]=result.results
  assert.ok(a.ok && b.ok && a.peakSystemBytes>0 && a.peakDeltaBytes>=0 && a.elapsedMs>=0)
  assert.equal(a.sourceHash,b.sourceHash)
  assert.equal(a.files[0].kind,'changed')
  assert.deepEqual(a.checks,[true])
  assert.equal(a.report.errors.length,0)
  assert.equal(b.report.errors[0].code,'js-syntax')
  assert.deepEqual(await readdir(root),[file])
  assert.equal(await readFile(path.join(root,file),'utf8'),'const n = 1')
  assert.equal(store.config().routing.code.model,second.model)
  const winner={ticket:input.ticket,id:a.id,confirm:true}
  await assert.rejects(assignWinner(store,{...winner,confirm:false},deadline()),/Подтвердите/)
  await assert.rejects(assignWinner(store,{...winner,id:'forged'},deadline()))
  await assignWinner(store,winner,deadline())
  assert.equal(store.config().routing.code.model,first.model)
  await assert.rejects(assignWinner(store,winner,deadline()))
})

test('comparison only accepts local profiles, even if a browser supplies a URL or forged role',async t=>{
  const external={provider:'openai',model:'gateway',url:'http://127.0.0.1:1234/v1'}
  const {store,options,input}=await setup(t,{routing:{enabled:true,code:external,analysis:{provider:'ollama',model:'alias:cloud'}}})
  assert.equal(options.models.length,1)
  await assert.rejects(compareModels(store,{...input,right:'remote',url:'https://test.invalid'},deadline(),assert.fail),/две разные/)
  await assert.rejects(compareModels(store,{...input,role:'vision'},deadline(),assert.fail))
  const fake={get:()=>[],config:()=>({model:{provider:'remote',model:'cloud'},routing:{code:{provider:'ollama',model:'x',url:'https://test.invalid'}}})}
  assert.deepEqual((await comparisonChoices(fake,deadline(),assert.fail)).models,[])
})

test('reading sources requires opt-in and blocks secrets, external links and traversal',async t=>{
  const {store,home,root,input}=await setup(t)
  await writeFile(path.join(root,'hidden.txt'),'password=MY_PRIVATE_VALUE')
  await mkdir(path.join(home,'other'))
  await writeFile(path.join(home,'other','x.js'),'do not read')
  await symlink(path.join(home,'other'),path.join(root,'linked'),process.platform==='win32'?'junction':'dir')
  for (const patch of [{confirmRead:false},{files:['../x.js']},{files:['.env']},{files:['hidden.txt']},{files:['linked/x.js']},{output:'../any.js'}]) {
    const {ticket}=await comparisonChoices(store,deadline())
    await assert.rejects(compareModels(store,{...input,...patch,ticket},deadline(),assert.fail))
  }
  store.configure({permissions:{read:'deny'}})
  const {ticket}=await comparisonChoices(store,deadline())
  await assert.rejects(compareModels(store,{...input,ticket},deadline(),assert.fail),/чтение/)
})

test('model failures do not expose private runtime messages, failed models cannot win, changed settings invalidate a run',async t=>{
  const {store,input}=await setup(t)
  const run=await compareModels(store,{...input,role:'analysis'},deadline(),async model=>{
    if (model.model===first.model) throw Error('PRIVATE SERVER DETAILS')
    return 'Good'
  })
  assert.doesNotMatch(JSON.stringify(run),/PRIVATE SERVER DETAILS/)
  assert.equal(run.results[0].ok,false)
  assert.equal(run.results[1].ok,true)
  await assert.rejects(assignWinner(store,{ticket:input.ticket,id:input.left,confirm:true}))
  store.configure({instructions:'new'})
  await assert.rejects(assignWinner(store,{ticket:input.ticket,id:input.right,confirm:true}),/изменились/)
})

test('API cancels comparison without touching project files and releases the maintenance lock',async t=>{
  const {store,root,input,file}=await setup(t)
  const ctrl=new AbortController()
  const api=new API(store,async()=>{
    assert.ok(api.maintenance && api.transferring)
    ctrl.abort()
    return 'ignored'
  })
  await assert.rejects(api.stream({op:'compareModels',...input},()=>{},ctrl.signal),{name:'AbortError'})
  assert.equal(api.maintenance,false)
  assert.equal(api.transferring,false)
  assert.equal(await readFile(path.join(root,file),'utf8'),'const n = 1')
})

test('registered private engines and DirectML receive runtime context only at inference',async t=>{
  const {store,home,input}=await setup(t,{routing:{enabled:true,code:{provider:'directml',model:directMLModel.name}}})
  for (const provider of ['disk','transformers']) {
    const root=path.join(home,provider)
    await mkdir(root)
    await writeFile(path.join(root,'config.json'),'{}')
    const entry=languageEntry({root,source:'test',provider,name:provider+' 9B',parameters:9e9,context:4096,
      files:[await inspectLocalFile(root,'config.json',deadline())]})
    registerLocal(store,entry)
    const {models,ticket}=await comparisonChoices(store,deadline())
    const left=models.find(m=>m.provider===provider).id,right=models.find(m=>m.provider==='directml').id
    const result=await compareModels(store,{...input,ticket,left,right},deadline(),async model=>{
      assert.equal(model.remoteStore,store)
      assert.equal(model.home,home)
      return 'const n = 2'
    })
    assert.deepEqual(result.results.map(r=>r.ok),[true,true])
  }
})

test('task estimates use bounded local history without storing prompts, filenames or model paths',async t=>{
  const {store,project}=await setup(t)
  const input={project,text:'Исправь код confidential.js'}
  const before=await estimateTask(store,input)
  assert.equal(before.role,'code')
  assert.equal(before.range.samples,0)
  assert.ok(before.range.min<before.range.max && before.free>0)
  const stop=taskTimer(store,store.config().routing.code,'code',input.text.length)
  await delay(110)
  stop()
  const after=await estimateTask(store,input)
  assert.equal(after.range.samples,1)
  assert.ok(after.range.max<before.range.max)
  assert.doesNotMatch(JSON.stringify(store.get('taskTimings.v1')),/confidential|private-|Beta/)
})

test('PC diagnostics distinguish memory and disk limits from performance constraints',()=>{
  const models=[1,8,90].map(n=>({id:'m'+n,name:n+'B',bytes:n*GiB,download:n*GiB}))
  const presets=Object.fromEntries(['quick','balanced','max'].map((key,i)=>[key,{analysis:models[i].id,device:'auto',image:'none'}]))
  const data={models,presets,recommended:'quick',runtimeSizes:{auto:0},hardware:{
    ramBytes:16*GiB,freeRamBytes:12*GiB,freeDiskBytes:4*GiB,gpus:[],threads:4,avx2:false}}
  const report=pcDiagnostics(data,500)
  assert.equal(report.kits.length,3)
  assert.equal(report.kits[0].fits,true)
  assert.ok(report.kits[0].constraints.includes('cpu'))
  assert.ok(report.kits[1].constraints.includes('disk'))
  assert.ok(report.kits[2].constraints.includes('ram'))
})
