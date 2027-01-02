import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, mkdir, link, readFile, rename } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pickerScript } from '../src/native.mjs'
import { inspectImport, finishImport } from '../src/models/import-local.mjs'
import { inspectGGUFHeader, ggufInfo, orderedGGUF, originCandidates } from '../src/models/gguf-import.mjs'
import { sourceInfo, sampleModel, sourceForHash } from '../src/models/origins.mjs'
import { mediaSourceFor, originOfSafeFiles } from '../src/models/import-probes.mjs'
import { mediaOptions } from '../src/models/media-options.mjs'
import { languageEntry, registerLocal, registeredModels, assignRegistered } from '../src/models/local-registry.mjs'
import { modelSettings } from '../src/settings.mjs'
import { openStore } from '../src/store.mjs'

const noop=()=>{}
const signal=new AbortController().signal
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b}
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b}
const str=s=>Buffer.concat([u64(Buffer.byteLength(s)),Buffer.from(s)])
function weight(fields={},elements=40) {
  const values=Object.entries({'general.architecture':'llama','general.name':'Демонстрация','llama.context_length':2048,...fields})
  return Buffer.concat([Buffer.from('GGUF'),u32(3),u64(1),u64(values.length),
    ...values.flatMap(([k,v])=>[str(k),u32(typeof v==='number'?4:8),typeof v==='number'?u32(v):str(v)]),
    str('token_embd.weight'),u32(1),u64(elements),u32(0),u64(0),Buffer.alloc(224)])
}
async function fixture(t) {
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-model-import-'))
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}))
  const root=path.join(home,'Модель на диске')
  await mkdir(root)
  const data=new Map()
  const store={home,config:()=>({model:{}}),get:key=>data.get(key),set:(key,x)=>data.set(key,x)}
  const file=name=>path.join(root,name)
  const save=(name,contents)=>writeFile(file(name),contents)
  const preview=(kind,names,extra={})=>inspectImport(store,{kind,paths:names.map(file),confirmRead:true,...extra},noop,signal)
  const finish=(ticket,extra={})=>finishImport(store,{ticket,approved:true,...extra},noop,signal)
  return {root,store,file,save,preview,finish}
}
test('Windows native file picker distinguishes file, parts and folder with a fixed filter',()=>{
  assert.match(pickerScript('modelFile'),/\.Multiselect=\$false/)
  assert.match(pickerScript('modelParts'),/\.Multiselect=\$true/)
  assert.match(pickerScript('modelParts'),/ConvertTo-Json.*@\(\$d\.FileNames\)/)
  assert.match(pickerScript('folder'),/FolderBrowserDialog/)
  assert.throws(()=>pickerScript('modelParts; anything'))
})
test('GGUF preview sorts and expands canonical split sets, inspects headers, and never starts inference',async t=>{
  const {preview,save,store}=await fixture(t)
  const names=['A-00001-of-00002.gguf','A-00002-of-00002.gguf']
  assert.deepEqual(orderedGGUF([...names].reverse()),names)
  assert.deepEqual(orderedGGUF([names[1]],true),names)
  for(const sample of [[names[0]],[names[1],names[1]],['bad-1-of-2.gguf'],['x-00000-of-00001.gguf'],['x-00001-of-09999.gguf'],['x.gguf','y.gguf']]) {
    assert.throws(()=>orderedGGUF(sample))
  }
  const part=n=>weight({'split.count':2,'split.no':n,'split.tensors.count':2})
  await save(names[0],part(0))
  await assert.rejects(preview('file',[names[0]]),/отсутствует/)
  await save(names[1],part(0))
  await assert.rejects(preview('parts',names),/метаданные/)
  await save(names[1],part(1))
  for (const [kind,list] of [['parts',[...names].reverse()],['file',[names[1]]],['folder',['']]]) {
    const plan=await preview(kind,list)
    assert.deepEqual(plan.files.map(f=>f.file),names)
    assert.equal(plan.name,'Демонстрация')
    assert.equal(plan.estimatedParameters,80)
    assert.equal(plan.architecture,'llama')
    assert.equal(plan.context,2048)
    assert.equal(plan.verified,false)
    assert.ok(plan.download>0)
    assert.deepEqual(plan.roles,['default','analysis','code'])
    assert.equal(plan.files[0].sha.length,64)
  }
  assert.equal(registeredModels(store).length,0)
})
test('only exact hash identifies an origin, model family and name alone cannot authorize conversion',()=>{
  const smol=sourceInfo('smol-135')
  assert.equal(sourceForHash(sampleModel.sha).key,'smol-135')
  assert.equal(sourceForHash('a'.repeat(64)),undefined)
  const info={arch:'llama',name:smol.id.split('/').pop(),elements:smol.parameters,meta:{'general.source.repo_url':'https://huggingface.co/'+smol.id}}
  assert.deepEqual(originCandidates(info),['smol-135'])
  for (const change of [{name:info.name+' custom'},{arch:'qwen2'},{meta:{}},{elements:123},
    {meta:{...info.meta,'general.finetune':'Unrelated'}},{meta:{'general.source.repo_url':'https://huggingface.co/other/model'}}]) {
    assert.deepEqual(originCandidates({...info,...change}),[])
  }
})
test('invalid headers, projector alone, fake projector pairs and executable files fail before runtime setup',async t=>{
  const {preview,file,save}=await fixture(t)
  const name='model.gguf'
  for(const data of [Buffer.alloc(5),Buffer.alloc(70),Buffer.concat([Buffer.from('GGUF'),u32(3),u64(1),u64(1),u64(2**50)]),
    weight({'general.type':'adapter'}),weight({'general.architecture':'clip'})]) {
    await save(name,data)
    await assert.rejects(preview('file',[name]),/GGUF/)
  }
  await save(name,weight())
  const header=await inspectGGUFHeader(file(name),signal)
  assert.equal(ggufInfo([header]).elements,40)
  await save('mmproj-f16.gguf',weight())
  await assert.rejects(preview('parts',[name,'mmproj-f16.gguf']),/mmproj/)
  await save('bad.py','print(0)')
  await assert.rejects(preview('file',['bad.py']),/Pickle/)
  await save('sample.onnx','fake')
  await assert.rejects(preview('file',['sample.onnx']),/SHA-256/)
  await save('sample.safetensors','fake')
  await assert.rejects(preview('file',['sample.safetensors']),/config.json/)
  await link(file(name),file('link.gguf'))
  await assert.rejects(preview('file',['link.gguf']),/ссылкой/)
})
test('preview tickets are single-use, explicit, revocable and bound to the exact file',async t=>{
  const {store,save,preview,finish}=await fixture(t)
  const names=['private.gguf']
  await save(names[0],weight())
  await assert.rejects(preview('file',names,{confirmRead:false}),/Подтвердите/)
  await assert.rejects(preview('file',names,{paths:['relative.gguf']}),/абсолютный/)
  await assert.rejects(inspectImport(store,{confirmRead:true},noop,AbortSignal.abort()),{name:'AbortError'})
  const first=await preview('file',names)
  const next=await preview('file',names)
  await assert.rejects(finish(first.ticket),/Повторите/)
  await assert.rejects(finish(next.ticket,{approved:false}),/Подтвердите/)
  await save(names[0],weight({'general.name':'Иная модель'}))
  await assert.rejects(finish(next.ticket),/изменены/)
  await assert.rejects(finish(next.ticket),/Повторите/)
  assert.deepEqual(registeredModels(store),[])
})
test('an existing hash in another folder is not registered twice, and both files remain intact',async t=>{
  const {store,save,preview,file,finish}=await fixture(t)
  const data=weight()
  await save('a.gguf',data)
  const p=await preview('file',['a.gguf'])
  const profile=modelSettings({provider:'llama',gguf:file('a.gguf'),model:'Test'})
  const entry=registerLocal(store,languageEntry({name:p.name,root:p.root,files:p.files,profile,external:true}))
  const sub=file('новая')
  await mkdir(sub)
  const other=path.join(sub,'b.gguf')
  await writeFile(other,data)
  const next=await preview('file',['новая/b.gguf'])
  assert.equal(next.duplicate,entry.id)
  assert.equal((await finish(next.ticket)).id,entry.id)
  assert.equal(registeredModels(store).length,1)
  assert.deepEqual(await readFile(other),data)
  assert.deepEqual(await readFile(file('a.gguf')),data)
})
test('Safetensors and media require all expected hashes and sizes',()=>{
  const files=sourceInfo('smol-135').files.map(f=>({file:f.file,bytes:f.size,sha:f.sha256}))
  assert.equal(originOfSafeFiles(files),'smol-135')
  assert.equal(originOfSafeFiles(files.slice(1)),undefined)
  files[0].bytes++
  assert.equal(originOfSafeFiles(files),undefined)
  const media=mediaOptions.find(model=>model.id==='u2netp')
  assert.equal(mediaSourceFor(media.assets).role,'background')
  assert.equal(mediaSourceFor([{...media.assets[0],sha:'0'.repeat(64)}]),undefined)
})

test('confirmed reconnect from a missing drive restores one registered entry with original roles and project pin',async t=>{
  const tmp=await mkdtemp(path.join(os.tmpdir(),'fc-relink-'))
  const store=await openStore(path.join(tmp,'profile'))
  t.after(async()=>{store.close();await rm(tmp,{recursive:true,force:true,maxRetries:3})})
  const root=path.join(tmp,'old')
  await mkdir(root)
  const gguf=path.join(root,'model.gguf')
  await writeFile(gguf,weight())
  const inspect=file=>inspectImport(store,{kind:'file',paths:[file],confirmRead:true},noop,signal)
  const first=await inspect(gguf)
  const profile=modelSettings({provider:'llama',gguf,model:'fixture',parameterCount:7e9,accessSource:'registry'})
  const entry=registerLocal(store,languageEntry({name:'fixture',root,profile,files:first.files,external:true}))
  await assignRegistered(store,{id:entry.id},signal)
  await assignRegistered(store,{id:entry.id,role:'analysis'},signal)
  const project=store.projects()[0]
  store.set('pin:'+project.id,store.config().model)
  store.set('beforeApi',store.config())
  const newPath=path.join(tmp,'renamed.gguf')
  await rename(gguf,newPath)
  const next=await inspect(newPath)
  assert.equal(next.duplicate,undefined)
  assert.equal(next.reconnect,root)
  const confirm=(p,approved)=>finishImport(store,{ticket:p.ticket,approved:true,reconnect:approved},noop,signal)
  await assert.rejects(confirm(next,false),/Подтвердите смену/)
  assert.equal(store.config().model.gguf,gguf)
  const again=await inspect(newPath)
  await writeFile(newPath,weight({'general.name':'Changed'}))
  await assert.rejects(confirm(again,true),/изменены/)
  assert.equal(store.config().model.gguf,gguf)
  await writeFile(newPath,weight())
  const result=await confirm(await inspect(newPath),true)
  assert.ok(result.reconnected)
  assert.equal(result.id,entry.id)
  assert.equal(registeredModels(store).length,1)
  const active=store.config()
  assert.equal(active.model.gguf,newPath)
  assert.equal(active.model.parameterCount,7e9)
  assert.equal(active.model.accessSource,'registry')
  assert.equal(active.routing.analysis.gguf,newPath)
  assert.equal(store.get('beforeApi').model.gguf,newPath)
  assert.equal(store.projectConfig(project.id).model.gguf,newPath)
  assert.equal((await inspect(newPath)).duplicate,entry.id)
})
