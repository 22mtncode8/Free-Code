import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dualCandidate, GiB } from '../public/model-sizes.mjs'
import { dualStatus, verifyDual, dualBinary, dualArgs, selectDual } from '../src/setup/dual-gpu.mjs'
import { llamaEnv } from '../src/setup/llama-runtime.mjs'

const card={name:'AMD FirePro D700 (FireGL V)',vramBytes:6*GiB}
const pair={platform:'win32',arch:'x64',gpus:[card,{...card}],threads:24,vulkan:'1.1.0'}

test('the legacy OpenCL path is scoped to a verified D700 pair and a supported model size',()=>{
  assert.equal(dualCandidate(pair),true)
  for(const hardware of [{...pair,platform:'linux'},{...pair,arch:'arm64'},{...pair,gpus:[card]},
    {...pair,gpus:[card,{...card,name:'Intel UHD'}]},{...pair,gpus:[card,{...card,vramBytes:2*GiB}]}]) {
    assert.equal(dualCandidate(hardware),false)
  }
  assert.equal(dualCandidate(pair,5680522464),true)
  assert.equal(dualCandidate(pair,14*GiB),false)
  assert.deepEqual(dualArgs(pair).slice(0,2),['--no-repack','--ubatch-size'])
  assert.ok(Number(dualArgs(pair)[2])<=128)
})

test('dual acceleration requires a successful calculation on distinct PCI addresses and can be revoked',()=>{
  const output=dualStatus()
  output.read('FreeCodeD700: 2 x AMD FirePro D700\nFC_DUAL active 06:00.0 06:00.0 rows=512+512\n')
  output.read('FC_DUAL active 06:00.0 02:00.0 rows=0+0\nFC_DUAL active 06:00.0 02:00.0 rows=512+5120\n')
  assert.equal(output.active,false)
  output.read('FC_DUAL ac')
  output.read('tive 06:00.0 02:00.0 rows=512+512\r\n')
  assert.equal(output.active,true)
  assert.equal(output.info().gpuCount,2)
  assert.equal(output.info().device,'gpu')
  assert.equal(output.info().offloadedLayers,0)
  assert.equal(output.info().acceleration,'opencl')
  output.read('FC_DUAL fall')
  output.read('back budget\n')
  assert.equal(output.active,false)
  assert.equal(output.info().device,'cpu')
  assert.equal(output.info().gpuCount,0)
  assert.equal(output.info().fallbackReason,'LOW_VRAM')
  output.read('FC_DUAL active 06:00.0 02:00.0 rows=512+512\n')
  assert.equal(output.active,false)
})

test('unverified backends and inherited GGML settings never reach a managed server',async t=>{
  const opts={hardware:pair,size:4*GiB,device:'auto',build:'cpu',gpuLayers:'auto'}
  for(const override of [{build:'custom'},{build:null},{device:'cpu'},{size:10*GiB},{gpuLayers:5}])
    assert.equal(await selectDual({...opts,...override}),undefined)
  const dir=await mkdtemp(path.join(os.tmpdir(),'fc-d700-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const copy=path.join(dir,path.basename(dualBinary))
  await writeFile(copy,'MZ changed')
  await assert.rejects(verifyDual(copy),/контрольная сумма/)
  assert.equal(await verifyDual(),dualBinary)
  const keys=['GGML_BACKEND_PATH','LLAMA_ARG_DEVICE','FREE_CODE_REQUIRE_DUAL']
  const before=keys.map(key=>process.env[key])
  try {
    for(const key of keys)process.env[key]='override'
    const env=llamaEnv()
    for(const key of keys)assert.equal(env[key],undefined)
  } finally {
    keys.forEach((key,i)=>{if(before[i]==null)delete process.env[key];else process.env[key]=before[i]})
  }
})

// Opt in with an existing recommended installation. Do not write to the user's
// database, open a project, download weights or query a configured HTTP server.
const home=process.env.FREE_CODE_DUAL_TEST_HOME
test('installed D700 profiles run vision and code on both cards and honour CPU overrides',
  {skip:!home || process.platform!=='win32' || process.arch!=='x64'},async t=>{
    const { DatabaseSync }=await import('node:sqlite')
    const { readFile, realpath }=await import('node:fs/promises')
    const { listModels, chat, stopModels }=await import('../src/models/index.mjs')
    const { profileFor, taskRole }=await import('../src/models/router.mjs')
    const { modelFiles, models }=await import('../src/models/catalog.mjs')
    const { paths }=await import('../src/paths.mjs')
    const { imagePlugin }=await import('../src/plugins/media/graphics.mjs')
    const profile=await realpath(home)
    const db=new DatabaseSync(path.join(profile,'free-code.sqlite'),{readOnly:true})
    let settings
    try {
      settings=JSON.parse(db.prepare("SELECT value FROM prefs WHERE key='settings'").get().value)
    } finally { db.close() }
    const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'fc-pair-')))
    t.after(async()=>{await stopModels();await rm(root,{recursive:true,force:true})})
    const signal=AbortSignal.timeout(600000)
    const code=profileFor(settings,taskRole({text:'Write a Python function to multiply two numbers.'}))
    const vision=profileFor(settings,taskRole({text:'Identify the color',attachments:['sample.png']}))
    const expected=(config,id,visual)=>{
      const [model,projector]=modelFiles(models.find(entry=>entry.id===id),visual)
      assert.equal(config.provider,'llama')
      assert.equal(config.llamaPath,path.join(profile,'runtime','llama-b13837-cpu','llama-server.exe'))
      assert.equal(config.gguf,path.join(profile,'runtime','packages',model.file))
      assert.equal(config.vision,visual)
      if (visual) assert.equal(config.mmproj,path.join(profile,'runtime','packages',projector.file))
    }
    expected(vision,'q35-9',true)
    expected(code,'coder-7',false)
    const draw=imagePlugin.tools.find(tool=>tool.name==='image.draw')
    await draw.run({width:224,height:224,top:'#ff0000',bottom:'#ff0000',layers:[],output:'sample.png'},
      {root,...paths(root),signal})
    const png=await readFile(path.join(root,'sample.png'),'base64')
    async function run(config,question,images) {
      let actual
      const result=await chat({...config,temperature:0},[{role:'user',content:question,images}],undefined,signal,
        info=>{actual=info})
      assert.equal(actual.device,'gpu')
      assert.equal(actual.acceleration,'opencl')
      assert.equal(actual.gpuCount,2)
      return result
    }
    assert.match(await run(vision,'What color fills this picture? Say only the English name of the color.',[png]),/red/i)
    assert.match(await run(code,'Output only a Python function named square(n) returning n times n.'),/def\s+square\s*\(/)
    const [cpu]=await listModels({...code,device:'cpu'},signal)
    assert.equal(cpu.device,'cpu')
    assert.ok(!cpu.gpuCount)
  })
