import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { paths } from '../src/paths.mjs'
import { API } from '../src/api.mjs'
import { openStore } from '../src/store.mjs'
import { kitKey, testMember } from '../src/setup/kit-trial.mjs'
import { recommend, recommendedTier } from '../src/setup/model-set.mjs'
import { models } from '../src/models/catalog.mjs'
import { pcDiagnostics } from '../src/benchmark.mjs'
import { GiB } from '../public/model-sizes.mjs'

const noop=()=>{}
const signal=new AbortController().signal
const profile={model:'Fixture',provider:'llama',vision:true}
const answers=['Девочка читала книгу.', 'function double(n) { return n * 2; }','function subtract(a, b) { return a - b; }',
  '{"tool":"files.read","args":{"path":"report.txt"}}','Синий круг']
const machine=()=>({
  hardware:{ramBytes:128*GiB,threads:32,avx2:true,freeRamBytes:98*GiB,freeDiskBytes:100*GiB,gpus:[]},
  models:models.map(m=>({...m,download:m.bytes,visionDownload:m.projector?.bytes,projector:m.projector?.bytes||0})),
  runtimeSizes:{auto:0},diffusionSizes:{photo:{auto:3*GiB}}
})
test('real structured action reads a fixed fixture and sees only synthetic prompts and image',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'fc-test-kit-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  await writeFile(path.join(root,'report.txt'),'Local fixture')
  const seen=[],requests=[]
  const generate=async(p,messages,emit,s,info)=>{
    requests.push(p)
    seen.push(messages[0])
    info({device:'cpu'})
    return answers[seen.length-1]
  }
  const checks=await testMember(profile,paths(root),noop,signal,generate)
  assert.deepEqual(checks.map(c=>c.id),['ru','code','fix','tool','vision'])
  assert.ok(checks.every(c=>c.passed && c.device==='cpu'))
  assert.ok(requests.every(p=>p.provider==='llama' && p.temperature===0 && p.outputLimit===96))
  assert.equal(requests[3].structuredReply,'action')
  assert.match(seen[4].images[0],/^iVBOR/)
  assert.equal(seen.filter(m=>m.images).length,1)
  assert.ok(!JSON.stringify(checks).includes('report.txt'))
  assert.ok(!JSON.stringify(checks).includes(root))
})
test('malformed code and unauthorized tool output cannot execute or pass',async()=>{
  let reads=0,i=0
  const responses=['unrelated','functiondouble(n){return n*2;}','function subtract(a,b){return\na-b;}',
    '{"tool":"files.read","args":{"path":"../private"}}','Красный квадрат']
  const result=await testMember(profile,{input(){reads++}},noop,signal,async()=>responses[i++])
  assert.equal(reads,0)
  assert.ok(result.every(c=>!c.passed && c.reason==='answer'))
  await assert.rejects(testMember({...profile,provider:'remote'},null,noop,signal,noop),/локального/)
  await assert.rejects(testMember(profile,null,noop,AbortSignal.abort(),noop),{name:'AbortError'})
})
test('the trial is tied to exact language and projector hashes with no unrelated plugin dependency',()=>{
  const data=machine()
  const p=recommend(data)
  assert.equal(recommendedTier(data,p),'quick')
  assert.notEqual(kitKey(p.quick),kitKey({...p.quick,code:''}))
  assert.notEqual(kitKey(p.quick),kitKey({...p.quick,vision:false}))
  assert.equal(kitKey(p.max),kitKey({...p.max,image:'none'}))
  data.tests={[kitKey(p.max)]:{passed:true}}
  assert.equal(recommendedTier(data,p),'max')
  data.tests[kitKey(p.max)].passed=false
  assert.equal(recommendedTier(data,p),'quick')
  data.tests[kitKey(p.quick)]={passed:false}
  assert.equal(recommendedTier(data,p),null)
  data.hardware.freeDiskBytes=1*GiB
  assert.equal(recommendedTier(data,recommend(data)),null)
  const manual=new Set(['q35-08','q35-2','q35-4','m3-3','coder-15','coder-05'])
  for (const m of data.models) {
    m.manualOnly=manual.has(m.id)
    if (m.manualOnly) m.download=0
  }
  const diagnostic=pcDiagnostics({...data,presets:recommend(data)},0)
  assert.ok(diagnostic.kits.every(k=>!k.alternative || !manual.has(k.alternative.selection.analysis)))
  assert.ok(diagnostic.kits.slice(1).every(k=>k.candidate))
})
test('API validates trial input, releases lock on failure and refuses shadow runtime or profile changes',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'fc-check-kit-'))
  const store=await openStore(root)
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true})})
  const api=new API(store)
  const config=store.config()
  const selection=recommend(machine()).quick
  const op='checkModelKit'
  await assert.rejects(api.stream({op,selection},noop,signal),/подтвердите/)
  await assert.rejects(api.stream({op,selection:{...selection,analysis:'remote'},confirm:true},noop,signal),/списка/)
  await assert.rejects(api.stream({op,selection:{...selection,llamaPath:'malicious.exe'},confirm:true},noop,signal))
  assert.equal(api.maintenance,false)
  assert.equal(api.transferring,false)
  assert.deepEqual(store.config(),config)
  assert.ok(!store.get('testedModelKits'))
})
