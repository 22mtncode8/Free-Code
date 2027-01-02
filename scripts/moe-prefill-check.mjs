// Offline CPU checks with the verified TinyMoE control. The model stays read-only.
import assert from 'node:assert/strict'
import path from 'node:path'
import { openStore } from '../src/store.mjs'
import { runEngine } from '../src/engines/isolate.mjs'
import { checksum } from '../src/setup/download.mjs'
import { sourceAssets } from '../src/models/origins.mjs'

const root=path.resolve('.local/fc08-experiments')
const model=path.resolve(process.argv[3] || path.join(root,'TinyMoE-100m-2x8-chat-stage1'))
const store=await openStore(process.argv[2] || path.join(root,'lab'))
const signal=AbortSignal.timeout(300000)
const ids=[1,15043,278,3186,338,263,1781,304,756,1105,29889,13,1578,366,451,363,15043,278,1105]
const input={model,ids,maxTokens:3,context:128,cacheMiB:24,kvMiB:8,prefetch:1}
const run=(fields={},options={})=>runEngine(store,'disk','disk',{...input,...fields},{signal,...options})

try {
  for(const file of sourceAssets('tiny-moe'))
    assert.equal(await checksum(path.join(model,file.file),signal),file.sha)
  for(const prefillBatch of [0,-1,17,1.5,true])
    await assert.rejects(run({prefillBatch}),/prefillBatch/)
  await assert.rejects(run({ids:[...ids,-1]}),/Токен или позиция/)

  const ctrl=new AbortController()
  const progress=[]
  await assert.rejects(run({},{
    signal:AbortSignal.any([signal,ctrl.signal]),
    onEvent:e=>{
      if(e.kind==='prefill') {
        progress.push(e.current)
        ctrl.abort()
      }
    }
  }),{name:'AbortError'})
  assert.deepEqual(progress,[16])

  // Carry a partial final chunk and repeat the prompt using the previous KV
  // allocation. A missing causal slice would let the prefix see future tokens.
  const steps=[]
  const streaming=await run({rounds:2},{onEvent:e=>{
    if(e.kind==='prefill')steps.push([e.current,e.total,e.percent])
  }})
  assert.deepEqual(steps,[[16,19,84],[19,19,100]])
  const scalar=await run({record:true,prefillBatch:1})
  const batch=await run({record:true,rounds:2})
  assert.equal(streaming.text,scalar.text)
  assert.equal(scalar.rounds[0].prefillChunks,ids.length)
  assert.equal(scalar.rounds[0].expertCalls,scalar.rounds[0].routed)
  assert.ok(batch.logits.every((x,i)=>Math.abs(x-scalar.logits[i])<1e-5))
  assert.equal(batch.logits.length,scalar.logits.length)
  for(const round of batch.rounds) {
    assert.deepEqual(round.ids,scalar.rounds[0].ids)
    assert.equal(round.prefillChunks,2)
    assert.equal(round.routed,scalar.rounds[0].routed)
    assert.ok(round.expertCalls<round.routed)
  }
  assert.ok(batch.cacheBytes<=input.cacheMiB*1024**2)
  assert.equal(batch.kvBytes,scalar.kvBytes)
  console.log({checked:'limits, partial chunk, prefill cancellation, recovery, causal KV reuse',steps,
    ids:batch.rounds[0].ids,maxDelta:batch.logits.reduce((d,x,i)=>Math.max(d,Math.abs(x-scalar.logits[i])),0)})
} finally { store.close() }
