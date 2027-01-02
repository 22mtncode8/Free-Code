// Real, offline opt-in test. Metadata failures must precede any inference.
import { mkdtemp, copyFile, readFile, open, writeFile, rm, stat, truncate } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { openStore } from '../src/store.mjs'
import { runEngine } from '../src/engines/isolate.mjs'
import { checksum } from '../src/setup/download.mjs'
import { sourceAssets } from '../src/models/origins.mjs'

const base=path.resolve('.local/fc08-experiments')
const model=path.join(base,'TinyMoE-100m-2x8-chat-stage1')
const store=await openStore(path.join(base,'lab'))
const dir=await mkdtemp(path.join(base,'повреждённая копия '))
const signal=AbortSignal.timeout(180000)
const input={model:dir,ids:[1,15043,278],maxTokens:3,context:512,cacheMiB:12,kvMiB:8,prefetch:1}
const run=(fields={},options={})=>runEngine(store,'disk','disk',{...input,...fields},{signal,timeout:60000,...options})
const phases=[]
const reject=async(label,check,action)=>{
  await assert.rejects(action,check)
  phases.push(label)
}
try {
  const name='model.safetensors'
  const source=path.join(model,name)
  const expected=sourceAssets('tiny-moe').find(x=>x.file===name)
  assert.equal(await checksum(source,signal),expected.sha)
  for(const file of ['config.json','tokenizer.json'])await copyFile(path.join(model,file),path.join(dir,file))
  const cfg=JSON.parse(await readFile(path.join(dir,'config.json')))
  // Only header bytes are materialized in the test file. No user model is edited.
  const real=await open(source,'r')
  let header
  try {
    const n=Buffer.alloc(8)
    await real.read(n)
    const length=Number(n.readBigUInt64LE(0))
    assert.ok(length>0 && length<1024*1024)
    header=Buffer.alloc(length+8)
    assert.equal((await real.read(header,0,header.length,0)).bytesRead,header.length)
  } finally {await real.close()}
  const damaged=path.join(dir,name)
  await writeFile(damaged,header)
  await truncate(damaged,expected.bytes-1)
  await reject('truncated file',/диапазон|размер части/,()=>run())
  const target='model.layers.9.block_sparse_moe.experts.7.w2.weight'
  const index=header.indexOf(target)
  assert.ok(index>=8)
  const missing=Buffer.from(header)
  missing[index]=0x78
  await writeFile(damaged,missing)
  await truncate(damaged,expected.bytes)
  await reject('missing final expert',/обязательной матрицы .*experts\.7\.w2\.weight/,()=>run())
  const multi=path.join(dir,'model.safetensors.index.json')
  await writeFile(multi,JSON.stringify({weight_map:{x:'../model.safetensors'}}))
  await reject('invalid shard path',/имя файла/,()=>run())
  await rm(multi)
  await writeFile(path.join(dir,'config.json'),JSON.stringify({...cfg,model_type:'qwen3_5_moe_text'}))
  await reject('unsupported model',/проверенные конфигурации/,()=>run())
  assert.equal((await stat(damaged)).size,expected.bytes)
  await reject('KV budget',/бюджет KV/,()=>run({model,kvMiB:4}))
  await reject('timeout',/Время ожидания/,()=>run({model},{timeout:1}))
  const ctrl=new AbortController()
  let tokens=0
  await reject('cancel after one token',{name:'AbortError'},()=>run({model,maxTokens:20},{
    signal:ctrl.signal,onEvent:m=>{if(m.kind==='token'){tokens++;ctrl.abort()}}
  }))
  assert.ok(tokens>0)
  const response=await run({model,record:true})
  const ref=JSON.parse(await readFile('.local/fc08-meta/moe-final.json'))
  assert.deepEqual(ref.ids,input.ids)
  assert.deepEqual(response.rounds[0].ids,ref.reference.ids.slice(0,3))
  assert.equal(response.layers,10)
  assert.equal(response.rounds[0].routed,100)
  assert.equal(await checksum(source,signal),expected.sha)
  const report={phases,timeoutRecovered:true,originalChecksum:expected.sha,tokensAfterCancel:response.rounds[0].ids}
  await writeFile('.local/fc08-meta/moe-negative.json',JSON.stringify(report,null,2))
  console.log(report)
} finally {
  store.close()
  await rm(dir,{recursive:true,force:true,maxRetries:3})
}
