import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { models, modelFiles, modelAssets } from '../src/models/catalog.mjs'
import { inspectWeights, modelTimeout } from '../src/models/llama.mjs'
import { capability, pluginAllowed, continuousAllowed } from '../public/capabilities.mjs'
import { settings } from '../src/settings.mjs'
import { available } from '../src/skills.mjs'
import { catalog } from '../src/catalog.mjs'
import { API } from '../src/api.mjs'
import { openStore } from '../src/store.mjs'

test('all GGUF parts and optional single projectors are pinned with unique cache names',()=>{
  const keys=new Set()
  for (const entry of models) {
    const {weights,projector}=modelAssets(entry,true)
    assert.equal(weights.reduce((n,f)=>n+f.bytes,0),entry.bytes)
    assert.equal(projector?.bytes,entry.projector?.bytes)
    for (const asset of modelFiles(entry,true)) {
      assert.match(asset.url,/^https:\/\/huggingface\.co\/.+\/resolve\/[a-f0-9]{40}\//)
      assert.match(asset.sha,/^[0-9a-f]{64}$/)
      assert.match(asset.file,/^[\w.\-+]+\.gguf$/)
      assert.ok(!keys.has(asset.file))
      keys.add(asset.file)
    }
  }
  for(const [id,count,bytes] of [['q4-35',3,32897838496],['ds41-flash',9,506851760870],['q38-27',1,16564259744]]){
    const files=modelFiles(models.find(m=>m.id===id))
    assert.equal(files.length,count)
    assert.equal(files.reduce((s,f)=>s+f.bytes,0),bytes)
    if(count>1) files.forEach((f,i)=>assert.ok(f.file.endsWith('-0000'+(i+1)+'-of-0000'+count+'.gguf')))
  }
})

test('tiny first shard does not make a split model eligible for the small GPU backend',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'fc-parts-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=i=>path.join(dir,'Test-0000'+i+'-of-00002.gguf')
  await writeFile(file(1),'GGUF'+'a'.repeat(60))
  await assert.rejects(inspectWeights(file(1)))
  await writeFile(file(2),'GGUF'+'a'.repeat(96))
  assert.equal((await inspectWeights(file(1))).size,164)
  await assert.rejects(inspectWeights(file(2)))
})

test('local model aliases keep the parameter count supplied by the engine without leaking it to other models',()=>{
  const model={provider:'ollama',model:'small:latest',parameterCount:850000000}
  const current=settings({model})
  assert.equal(capability(current.model),'basic')
  assert.equal(pluginAllowed(current.model,'video'),false)
  assert.equal(capability(settings({model:{temperature:0.1}},current).model),'basic')
  const other=settings({model:{model:'other:32b'}},current)
  assert.equal(other.model.parameterCount,undefined)
  assert.equal(capability(other.model),'top')
  assert.equal(settings({model:{provider:'openai'}},current).model.parameterCount,undefined)
  assert.equal(capability({provider:'llama',gguf:'C:/Models/alias.gguf',model:'Variant 2B'}),'basic')
  assert.equal(capability({model:'small-350M-it'}),'basic')
  assert.equal(capability({model:'large-1.6T'}),'top')
  assert.equal(capability({model:'false-70B',parameterCount:2400000000}),'basic')
})

test('local timeouts scale with all GGUF shards and remain bounded',()=>{
  assert.equal(modelTimeout(5680522464),300000)
  assert.equal(modelTimeout(undefined),300000)
  assert.ok(modelTimeout(506851760870)>=1800000)
  assert.equal(modelTimeout(Number.MAX_SAFE_INTEGER),3600000)
})

test('small models can navigate and check code and layouts without erasing other installs',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'fc-tiers-'))
  const store=await openStore(home)
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true})})
  const api=new API(store,async()=>assert.fail('no model should be called'),async()=>assert.fail('no download'))
  store.set('installed',catalog.map(p=>p.id))
  for (const name of ['qwen2.5-coder-0.5b-instruct','Qwen3.5 4B','Tiny:1.5b']){
    const c=store.configure({model:{model:name}})
    assert.equal(capability(c.model),'basic')
    const allowed=['code','desktop','files','layout','navigator','quality','telegram','terminal','web']
    assert.deepEqual(api.agent.installed().map(p=>p.id).sort(),allowed)
    assert.ok(available(c,catalog).every(tool=>allowed.includes(tool.name.split('.')[0])))
    const inspect=available({...c,mode:'readonly'},catalog).map(tool=>tool.name)
    assert.ok(inspect.includes('navigator.find') && inspect.includes('navigator.outline') && inspect.includes('quality.check'))
    assert.ok(!inspect.includes('layout.check'))
    assert.equal(pluginAllowed(c.model,'video'),false)
    await assert.rejects(api.call({op:'toggle',id:'image',enabled:true}),/среднюю/)
    assert.throws(()=>store.configure({taskMode:'continuous'}),/Непрерывный/)
  }
  const row=store.chats()[0]
  for(const text of ['Создай фотографию рыжей лисы','Смонтируй видео из clip.mp4','/run image.draw {}']){
    await api.agent.run({chat:row.id,text},()=>{},new AbortController().signal)
    assert.ok(store.messages(row.id).at(-1).role==='error'||store.messages(row.id).at(-1).detail.failed)
  }
  const current=store.configure({model:{model:'Qwen3.5 9B'},taskMode:'continuous',continuousMinutes:120})
  assert.equal(continuousAllowed(current),true)
  assert.equal(api.agent.installed().length,catalog.length)
  assert.equal(store.configure({model:{model:'Tiny 2B'}}).taskMode,'normal')
  assert.throws(()=>settings({continuousMinutes:0}))
  assert.throws(()=>settings({videoAds:{interval:1.5}}))
})
