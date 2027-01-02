// Read headers only. Never treat this check as an inference or quality benchmark.
import assert from 'node:assert/strict'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { checksum } from '../src/setup/download.mjs'
import sources from '../src/engines/sources.json' with {type:'json'}

const spec=sources['qwen3-30']
const dir=path.resolve('.local/fc08-meta/qwen3-30-control')
await mkdir(dir,{recursive:true})
const signal=AbortSignal.timeout(600000)

async function header(asset) {
  const part=asset.file.endsWith('.safetensors')
  const target=path.join(dir,asset.file+(part?'.header':''))
  if (process.argv.includes('--read-headers')) {
    const url='https://huggingface.co/'+spec.id+'/resolve/'+spec.revision+'/'+asset.file
    const response=await fetch(url,{headers:part?{Range:'bytes=0-524287'}:{},signal})
    if (part && (response.status!==206 || !response.headers.get('content-range')?.endsWith('/'+asset.size))) {
      await response.body?.cancel()
      throw Error('Refusing to fetch weights without an exact byte range')
    }
    assert.ok(response.ok)
    const bytes=Buffer.from(await response.arrayBuffer())
    assert.equal(bytes.length,part?524288:asset.size)
    const length=part?Number(bytes.readBigUInt64LE(0)):0
    assert.ok(length<=524280)
    await writeFile(target,part?bytes.subarray(8,8+length):bytes)
  }
  if(!part)assert.equal(await checksum(target,signal),asset.sha256)
  return readFile(target)
}

const shapes=new Map()
const files=new Map()
let cfg,index
for(const asset of spec.files) {
  const data=await header(asset)
  if (asset.file.endsWith('.safetensors')) {
    const entries=JSON.parse(data)
    delete entries.__metadata__
    let cursor=0
    for(const [name,item] of Object.entries(entries).sort((a,b)=>a[1].data_offsets[0]-b[1].data_offsets[0])) {
      assert.equal(item.dtype,'BF16')
      assert.equal(shapes.has(name),false,name)
      const size=item.shape.reduce((n,x)=>n*x,2)
      assert.deepEqual(item.data_offsets,[cursor,cursor+size])
      cursor+=size
      shapes.set(name,item.shape)
      files.set(name,asset.file)
    }
    assert.equal(data.length+8+cursor,asset.size)
  } else if(asset.file==='model.safetensors.index.json')index=JSON.parse(data)
  else if(asset.file==='config.json')cfg=JSON.parse(data)
}

assert.equal(index.metadata.total_size,spec.parameters*2)
assert.deepEqual(Object.fromEntries(files),index.weight_map)
assert.equal(cfg.model_type,'qwen3_moe')
assert.equal(cfg.num_hidden_layers,48)
assert.equal(cfg.num_experts,128)
assert.equal(cfg.num_experts_per_tok,8)
const expect=(name,...shape)=>{
  assert.deepEqual(shapes.get(name),shape,name)
  shapes.delete(name)
}
expect('model.embed_tokens.weight',151936,2048)
expect('model.norm.weight',2048)
expect('lm_head.weight',151936,2048)
for(let i=0;i<48;i++) {
  const p='model.layers.'+i+'.'
  for(const name of ['input_layernorm','post_attention_layernorm'])expect(p+name+'.weight',2048)
  for(const name of ['q_norm','k_norm'])expect(p+'self_attn.'+name+'.weight',128)
  expect(p+'self_attn.q_proj.weight',4096,2048)
  expect(p+'self_attn.o_proj.weight',2048,4096)
  for(const name of ['k','v'])expect(p+'self_attn.'+name+'_proj.weight',512,2048)
  expect(p+'mlp.gate.weight',128,2048)
  for(let n=0;n<128;n++) {
    const prefix=p+'mlp.experts.'+n+'.'
    expect(prefix+'gate_proj.weight',768,2048)
    expect(prefix+'up_proj.weight',768,2048)
    expect(prefix+'down_proj.weight',2048,768)
  }
}
assert.equal(shapes.size,0)
const report={model:spec.id,revision:spec.revision,shards:new Set(files.values()).size,
  tensors:files.size,layers:cfg.num_hidden_layers,experts:cfg.num_experts,selected:cfg.num_experts_per_tok,
  fullDownload:spec.files.reduce((n,f)=>n+f.size,0),payload:index.metadata.total_size,inference:false}
await writeFile(path.join(dir,'structure.json'),JSON.stringify(report,null,2))
console.log(report)
