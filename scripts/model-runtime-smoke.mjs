// Start from the isolated profile used by model-lab-smoke. No downloads or command execution by the model.
import assert from 'node:assert/strict'
import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { openStore } from '../src/store.mjs'
import { chat, stopModels } from '../src/models/index.mjs'
import { registeredModels, verifyRegistered } from '../src/models/local-registry.mjs'
const dir=path.resolve('.local/fc08-experiments/acceptance-ru')
const store=await openStore(path.join(dir,'profile'))
const before=store.config()
const items=registeredModels(store)
const copy=items.findLast(e=>e.original && e.comparison)
const original=items.find(e=>e.id===copy.original)
const signal=AbortSignal.timeout(600000)
const report=[]
const message='What is the capital of Italy? Answer in one word.'
async function ask(item,limit=96,text=message,abort) {
  const events=[]
  const onToken=piece=>{events.push(piece);if(abort)abort.abort()}
  const response=await chat({...item.profile,home:store.home,remoteStore:store,outputLimit:limit},
    [{role:'system',content:'You are a helpful assistant.'},{role:'user',content:text}],onToken,
    abort?AbortSignal.any([signal,abort.signal]):signal)
  assert.equal(response,events.join(''))
  assert.match(response,/Rome/i)
  const metrics=store.get('measured:'+item.id)
  assert.equal(metrics.finishReason,'stop')
  report.push({name:item.name,answer:response,...metrics})
  console.log(item.name,metrics.ttft,metrics.seconds,metrics.reused,response)
  return metrics
}

try {
  await verifyRegistered(store,copy,signal,{full:true})
  const first=await ask(copy)
  const second=await ask(copy)
  assert.equal(first.reused,false)
  assert.equal(second.reused,true)
  await assert.rejects(ask(copy,1),{code:'MODEL_TRUNCATED'})
  assert.equal(store.get('measured:'+copy.id).finishReason,'length')
  const ctrl=new AbortController()
  await assert.rejects(ask(copy,512,'Write a long story about a boat.',ctrl),{name:'AbortError'})
  assert.equal((await ask(copy)).reused,false)
  assert.equal((await ask(original)).reused,false)
  await stopModels()
  assert.deepEqual(store.config(),before)
  await writeFile(path.join(dir,'runtime-report.json'),JSON.stringify({
    results:report,stream:true,truncationDetected:true,canceled:true,recovered:true,switched:true
  },null,2))
} finally { await stopModels();store.close() }
