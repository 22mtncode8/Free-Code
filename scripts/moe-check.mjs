// Run with a separate lab profile and a pinned TinyMoE directory. No downloads.
import assert from 'node:assert/strict'
import { cpus, totalmem } from 'node:os'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { openStore } from '../src/store.mjs'
import { checksum } from '../src/setup/download.mjs'
import { gpuSamples } from './moe-gpu.mjs'
import { runEngine } from '../src/engines/isolate.mjs'
import sources from '../src/engines/sources.json' with {type:'json'}

const [home,root,output]=process.argv.slice(2)
assert.ok(home && root && output,'Передайте тестовый профиль, проверенный каталог TinyMoE и путь для результатов')
const model=path.resolve(root)
const prime=process.argv.includes('--qwen3')
const source=prime?{
  id:'PrimeIntellect/qwen3-moe-tiny',revision:'e0bee434160632f9f12ccff98394aa214b96967e',files:[
    {file:'config.json',sha256:'4e1859b8b6396634140039f9d98f0bcca3d17186c476256d900a005ec5a3f934'},
    {file:'tokenizer.json',sha256:'3fd169731d2cbde95e10bf356d66d5997fd885dd8dbb6fb4684da3f23b2585d8'},
    {file:'model.safetensors',sha256:'dbcfff171128b810ec812faea4a1bf9a11bf275cd97ce23b1da15f547febd786'}
  ]
}:sources['tiny-moe']
const store=await openStore(home)
const signal=AbortSignal.timeout(30*60*1000)
const input={model,ids:prime?[9707,11,1879]:[1,15043,278],maxTokens:prime?6:12,cacheMiB:48,kvMiB:32,prefetch:1,
  context:512,record:true,rounds:2,prefillBatch:1}
const prefill=process.argv.includes('--prefill')
if(prefill) {
  // 35 input tokens cover a partial last chunk at width 16 and exactly
  // five chunks at width 7. All paths use the same full-prompt reference.
  const part=prime?[9707,11,1879,374,279,6864,315,9446,30,198,2267,502,311,432,323,1167]:
    [1,15043,278,3186,338,263,1781,304,756,1105,29889,13,1578,366,451,363]
  input.ids=[...part,...part.slice(2),...part.slice(4,9)]
  input.maxTokens=4
  input.rounds=1
}
function compareLogits(left,right) {
  assert.equal(left.length,right.length)
  const delta=left.map((x,i)=>Math.abs(x-right[i]))
  return {max:delta.reduce((a,b)=>Math.max(a,b),0),mae:delta.reduce((a,b)=>a+b)/delta.length}
}
try {
  for(const item of source.files) assert.equal(await checksum(path.join(model,item.file),signal),item.sha256)
  const reference=await runEngine(store,'heretic','reference',input,{signal})
  const {logits,...stats}=reference
  const report={created:new Date().toISOString(),model:source.id,revision:source.revision,
    hardware:{cpu:cpus()[0].model,threads:cpus().length,ram:totalmem()},ids:input.ids,
    reference:stats,results:[]}
  console.log('Transformers',stats.ids)
  const runs=prefill?[
    ['disk',8,24,'none',0,1],['disk',8,24,'none',0,16],['disk',8,24,'none',1,7]
  ]:[
    ['eager',8,0,'none',0],['disk',8,24,'none',0],['disk',16,64,'none',1],
    ['disk',32,128,'none',1],['disk',8,24,'none',1],['disk',8,24,'q8',0]
  ]
  for(const [mode,gib,cacheMiB,quantize,prefetch,prefillBatch=1] of runs) {
    const start=performance.now()
    let first,gpu
    const result=await runEngine(store,'disk',mode,{...input,cacheMiB,quantize,prefetch,prefillBatch},{
      signal,memoryMiB:gib*1024,timeout:900000,
      onProcess:pid=>{if(process.argv.includes('--gpu-counters'))gpu=gpuSamples(pid)},
      onEvent:m=>{if(!first && m.kind==='token')first=(performance.now()-start)/1000}
    })
    const deltas=compareLogits(logits,result.logits)
    const tokensMatch=result.rounds.every(round=>JSON.stringify(round.ids)===JSON.stringify(stats.ids))
    const {logits:_,...row}=result
    row.prefillBatch=prefillBatch
    row.elapsedSeconds=(performance.now()-start)/1000
    row.firstVisibleSeconds=first??null
    row.gpu=await gpu
    row.cpuShare=row.cpuSeconds/row.wallSeconds/cpus().length*100
    report.results.push({mode,gib,cacheMiB,quantize,prefetch,...row,deltas,tokensMatch})
    await writeFile(output,JSON.stringify(report,null,2)+'\n')
    console.log(mode,gib,quantize,tokensMatch,deltas,result.peakRam,result.rounds[0].tokensSec)
    if(quantize==='none') {
      assert.ok(tokensMatch)
      assert.ok(deltas.max<.01)
    }
    assert.equal(result.layers,prime?24:10)
    if (mode==='disk') {
      assert.ok(result.cacheBytes<=cacheMiB*1024**2)
      assert.ok(result.maxBlock<=2*1024**2)
      assert.ok(result.rounds[0].expertBytes>0)
      assert.equal(result.rounds[0].routed,(input.ids.length+result.rounds[0].tokens-1)*(prime?23*4:10*2))
    } else assert.equal(result.rounds[1].readBytes,0)
  }
  if(prefill) {
    const [one,...together]=report.results
    for(const result of together) {
      assert.equal(result.rounds[0].routed,one.rounds[0].routed)
      assert.ok(result.rounds[0].prefillBytes<one.rounds[0].prefillBytes*.8,'Batched prefill must reduce weight reads')
      assert.equal(result.rounds[0].prefillChunks,Math.ceil(input.ids.length/result.prefillBatch))
      assert.ok(result.rounds[0].expertCalls<one.rounds[0].expertCalls)
    }
  }
} finally { store.close() }
