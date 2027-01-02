import test from 'node:test'
import assert from 'node:assert/strict'
import { benchmark } from '../src/benchmark.mjs'

test('benchmark rejects cloud or missing models before inference', async()=>{
  for (const model of [{provider:'remote',model:'cloud'},{provider:'ollama',model:''}]) {
    await assert.rejects(benchmark({config:()=>({model})},undefined,()=>assert.fail('unexpected request')),/локальную/)
  }
})

test('benchmark uses only its fixed prompt and reports engine timing or character fallback', async()=>{
  const model=Object.freeze({provider:'llama',gguf:'C:/Models/test.gguf'})
  const store={config:()=>({model,project:'private'})}
  for (const timing of [true,false]) {
    const result=await benchmark(store,undefined,(config,messages,emit)=>{
      assert.equal(config.maxTokens,64)
      assert.deepEqual(messages,[{role:'user',content:'List numbers from 1 to 50 separated by spaces.'}])
      emit('1 2')
      if (timing) config.benchmark(20,2)
      return '1 2'
    })
    assert.equal(result.model,'test.gguf')
    assert.equal(result.tokensPerSecond,timing?10:null)
    assert.ok(result.firstMs>=0 && result.charsPerSecond>0 && result.peakBytes>=0)
  }
})
