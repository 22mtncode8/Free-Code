import test from 'node:test'
import assert from 'node:assert/strict'
import {searchModels} from '../src/hf-search.mjs'

test('censorship filters use explicit author claims and preserve unknown status',async()=>{
  const request=async()=>Response.json([
    {id:'demo/chat-uncensored-GGUF'},
    {id:'demo/chat-instruct'},
    {id:'demo/chat',tags:['moderated']},
    {id:'demo/chat-abliterated',tags:['censored']}
  ])
  const all=await searchModels({},undefined,request)
  assert.deepEqual(all.models.map(m=>m.censorship.value),['uncensored','unknown','moderated','unknown'])
  const filtered=await searchModels({censorship:'uncensored'},undefined,request)
  assert.equal(filtered.models.length,1)
  assert.match(filtered.models[0].censorship.label,/заявление автора/)
  await assert.rejects(searchModels({censorship:'safe'},undefined,request),/фильтр/)
})

test('model search uses an encoded query and one GGUF variant',async()=>{
  const {models}=await searchModels({query:'a&b'},undefined,async url=>{
    if (typeof url==='string') return Response.json([{path:'q-Q4_K_M.gguf',size:4e9},{path:'q-Q8_0.gguf',size:8e9}])
    assert.equal(url.searchParams.get('search'),'a&b')
    return Response.json([{id:'demo/coder',gguf:{total:7e9}},{id:'../bad'}])
  })
  assert.equal(models.length,1)
  assert.match(models[0].size,/4 ГБ/)
  assert.match(models[0].hardware,/ОЗУ/)
  assert.equal(models[0].filesUrl,'https://huggingface.co/demo/coder/tree/main')
})

test('gated models retain published metrics and storage without fetching files',async()=>{
  const {models}=await searchModels({query:''},undefined,async()=>Response.json([
    {id:'demo/model',gated:'manual',safetensors:{totalFileSize:2e9},evalResults:[{data:{dataset:{id:'test'},value:32}}]}
  ]))
  assert.equal(models[0].gated,true)
  assert.match(models[0].size,/2 ГБ/)
  assert.match(models[0].efficiency,/test · 32/)
})

test('auxiliary and implausibly small GGUF files cannot understate full model requirements',async()=>{
  const {models}=await searchModels({query:'35B'},undefined,async url=>typeof url==='string'?
    Response.json([
      {path:'vision-Q4_K_M.gguf',size:4e9},
      {path:'model-F16.gguf',size:69e6},
      {path:'model-Q4_K_M-00001-of-00003.gguf',size:8e9}
    ]):Response.json([{id:'demo/model-35B-GGUF',gguf:{total:1e8}}]))
  assert.match(models[0].size,/22,8 ГБ/)
  assert.match(models[0].size,/расчётная оценка/)
  assert.match(models[0].hardware,/33 ГиБ ОЗУ/)
  assert.equal(models[0].efficiency,'Нет результатов тестов в каталоге')
})
