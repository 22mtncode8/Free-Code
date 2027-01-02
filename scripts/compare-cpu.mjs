// Optional live, offline comparison. Only the managed CPU build is accepted.
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { managedBuild } from '../src/setup/llama-runtime.mjs'
import { stopModels } from '../src/models/index.mjs'
import { comparisonChoices, compareModels, assignWinner } from '../src/models/compare.mjs'
import { openStore } from '../src/store.mjs'

const [runtime,a,b]=process.argv.slice(2)
assert.ok(runtime && a && b,'node scripts/compare-cpu.mjs <CPU llama-server.exe> <a.gguf> <b.gguf>')
const signal=AbortSignal.timeout(8*60000)
const llamaPath=await realpath(runtime)
assert.equal(await managedBuild(llamaPath,signal),'cpu')
const profile=async file=>({provider:'llama',llamaPath,model:path.basename(file),gguf:await realpath(file),context:2048,device:'cpu',temperature:0})
const home=await mkdtemp(path.join(os.tmpdir(),'fc-pair-'))
let store
try {
  store=await openStore(home,{model:await profile(a),routing:{enabled:true,code:await profile(b)},projectContext:false})
  const {root,id:project}=store.projects()[0]
  const source='function add(a, b) { return a - b; }\n'
  const output='math.js'
  await writeFile(path.join(root,output),source)
  const {models,ticket}=await comparisonChoices(store,signal)
  assert.equal(models.length,2)
  const task='Fix the subtraction bug in the JavaScript add function. Return the entire one-line file exactly as supplied except change minus to plus.'
  const input={ticket,project,role:'code',task,output,files:[output],confirmRead:true,limit:256,
    checks:['function add(a, b)','a + b'],left:models[0].id,right:models[1].id}
  const {results}=await compareModels(store,input,signal)
  console.log(JSON.stringify({task,results},null,2))
  assert.equal(results[0].sourceHash,results[1].sourceHash)
  for (const result of results) {
    assert.equal(result.device,'cpu')
    assert.equal(result.offloadedLayers,0)
    assert.ok(result.ok || result.error==='truncated','No valid runtime response')
  }
  assert.equal(await readFile(path.join(root,output),'utf8'),source)
  // Exercise explicit role assignment in the disposable profile when exact.
  const winner=results.find(row=>row.ok && row.answer.trim()===source.replace('-','+').trim())
  assert.ok(winner,'Neither model produced the exact one-character fix.')
  if (winner) {
    await assignWinner(store,{ticket,id:winner.id,confirm:true},signal)
    assert.equal(store.config().routing.code.model,winner.name)
  }
  console.log('PASS CPU · source unchanged · exact answer assigned in temporary profile:',winner?.name||'none')
} finally {
  await stopModels()
  store?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
