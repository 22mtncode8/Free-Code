import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir, truncate, stat } from 'node:fs/promises'
import { openStore } from '../src/store.mjs'
import { modelSettings } from '../src/settings.mjs'
import { enginePlan } from '../src/engines/isolate.mjs'
import { diskPreview } from '../public/disk-targets.mjs'
import { diskSettings } from '../src/models/python-runtime.mjs'
import { labPlan, runLab, matchingCopy, probeAccess, measureStorage, resources } from '../src/models/lab.mjs'
import { resolveOrigin, sourceChoices, sourceForHash, sourceInfo, sourceAssets, sampleModel } from '../src/models/origins.mjs'
import { registerLocal, languageEntry, inspectLocalFile, registeredModels,
  assignRegistered, forgetRegistered, validateRegistered } from '../src/models/local-registry.mjs'
import { addFolder, modelFolder, modelPath } from '../src/models/storage.mjs'

const MiB=1024**2
const signal=new AbortController().signal
const noop=()=>{}
async function fixture(t) {
  const temp=await mkdtemp(path.join(tmpdir(),'fc-испытания-'))
  const store=await openStore(path.join(temp,'Профиль'))
  t.after(async()=>{store.close();await rm(temp,{recursive:true,force:true,maxRetries:3})})
  return {temp,store}
}

test('pinned code checkpoints are independent of the GGUF filename, unsupported revisions fail closed',async t=>{
  const {store}=await fixture(t)
  const ids=['smol-135','coder-05','coder-15','coder-7','coder-14']
  const all=new Map()
  for(const key of ids) {
    const source=sourceInfo(key)
    assert.match(source.revision,/^[0-9a-f]{40}$/)
    assert.ok(source.ggufs.length)
    for(const repo of source.ggufs)for(const f of repo.files) {
      assert.equal(sourceForHash(f.sha256).key,key)
      // Some quantization labels in the same repository are byte-for-byte identical.
      if(all.has(f.sha256))assert.equal(all.get(f.sha256),key)
      all.set(f.sha256,key)
    }
    const assets=sourceAssets(key)
    assert.ok(assets.every(f=>f.bytes>0 && /^[a-f0-9]{64}$/.test(f.sha) &&
      f.url.startsWith('https://huggingface.co/'+source.id+'/resolve/'+source.revision+'/')))
    assert.ok(assets.some(f=>f.file==='tokenizer.json'))
    assert.ok(assets.some(f=>f.file.endsWith('.safetensors')))
  }
  assert.ok(all.size>=50)
  assert.equal(sourceForHash(sampleModel.sha).key,'smol-135')
  assert.equal(sourceForHash('0'.repeat(64)),undefined)
  await assert.rejects(resolveOrigin(store,{kind:'heretic',id:'q35-9'},signal),/подтверждена|зарегистрирована/)
  assert.throws(()=>sourceInfo('constructor'),/источника/)
  await assert.rejects(resolveOrigin(store,{kind:'remote'},signal),/Неизвестный вид/)
  await assert.rejects(enginePlan(store,'constructor'),/движок/)
})

test('unknown GGUF remains unmodified and ambiguous candidates require user selection before network use',async t=>{
  const {store,temp}=await fixture(t)
  const gguf=path.join(temp,'Модель.gguf')
  await writeFile(gguf,'GGUF fixture — no real weights')
  const files=[await inspectLocalFile(temp,path.basename(gguf),signal)]
  const {id}=registerLocal(store,languageEntry({name:'Ambiguous',root:temp,files,candidates:['coder-05','coder-15'],
    profile:modelSettings({provider:'llama',gguf,model:'fake'})}))
  const request={kind:'heretic',id}
  assert.equal((await labPlan(store,{...request,sourceChoice:'coder-05'},signal)).ambiguous,true)
  const sources=await labPlan(store,request,signal)
  assert.deepEqual(sources.choices.map(x=>x.key),['coder-05','coder-15'])
  const original=store.config()
  let attempted=0
  await assert.rejects(runLab(store,{...request,confirm:true},noop,signal,async()=>{attempted++}),/модификацию/)
  assert.equal(attempted,0)
  const one=await labPlan(store,{...request,confirmSource:true,sourceChoice:'coder-05'},signal)
  assert.equal(one.key,'coder-05')
  assert.ok(one.selectedByUser)
  const raw={originRef:id,folderId:'profile',source:one.key,originalSHA:files[0].sha,sourceRevision:one.revision,id:'old'}
  store.set('registeredModels',[...registeredModels(store),raw])
  const another=await labPlan(store,{...request,confirmSource:true,sourceChoice:'coder-15'},signal)
  assert.equal(another.existing,undefined)
  assert.equal(another.key,'coder-15')
  assert.deepEqual(store.config(),original)
  assert.equal(await readFile(gguf,'utf8'),'GGUF fixture — no real weights')
})

test('gated source, wrong revision, offline and cancellation stop before bootstrap or large transfers',async()=>{
  const origin={key:'smol-135'}
  const assets=sourceAssets(origin.key)
  const plan={origin,assets,view:{files:assets.map(a=>({...a,remaining:a.bytes}))}}
  let count=0
  const restricted=async(url,opts)=>{
    count++
    assert.ok(url.endsWith('/model.safetensors'))
    assert.equal(opts.headers.Range,'bytes=0-0')
    assert.ok(opts.headers.Authorization?.startsWith('Bearer hf_'))
    return {url,status:403,headers:new Headers()}
  }
  const auth='hf_'+'x'.repeat(16)
  await assert.rejects(probeAccess(plan,signal,restricted,auth),/лицензии/)
  await assert.rejects(probeAccess(plan,signal,restricted,'wrong'),/ключ/)
  assert.equal(count,1)
  await assert.rejects(probeAccess(plan,signal,async()=>{throw TypeError('offline')}),/подключение/)
  await assert.rejects(probeAccess(plan,signal,async url=>({url,status:404})),/404/)
  await assert.rejects(probeAccess(plan,signal,async url=>({url,status:206,
    headers:new Headers({'Content-Range':'bytes 0-0/2'})})),/Размер/)
  const ctrl=new AbortController()
  await assert.rejects(probeAccess(plan,ctrl.signal,async()=>{
    ctrl.abort()
    throw TypeError('cancel')
  }),{name:'AbortError'})
  const cross={...plan,assets:assets.map(x=>({...x,url:'https://example.invalid/'+x.file}))}
  await assert.rejects(probeAccess(cross,signal,restricted,auth),/источник/)
  assert.equal(count,1)
  await probeAccess({...plan,view:{files:[]}},signal,restricted,auth)
  assert.equal(count,1)
})

test('preflight accounts for separate volumes, scratch, RAM and software memory limits',()=>{
  const input={kind:'heretic',sourceBytes:280*MiB,download:230*MiB,engine:{peak:1300*MiB},
    free:1700*MiB,profileFree:2400*MiB,ram:8*1024*MiB,available:4*1024*MiB,sameVolume:false}
  assert.equal(resources(input).blocked,'')
  assert.match(resources({...input,sameVolume:true}).blocked,/места/)
  assert.match(resources({...input,profileFree:300*MiB}).blocked,/места/)
  assert.match(resources({...input,available:200*MiB}).blocked,/памяти/)
  assert.throws(()=>diskSettings({limitGiB:4}),/8, 16 или 32/)
  assert.throws(()=>diskSettings({limitGiB:8,cacheMiB:8000,kvMiB:128}),/помещаются/)
  assert.throws(()=>diskSettings({prefetch:2}),/параметры/)
  const disk=resources({...input,kind:'disk',options:diskSettings()})
  assert.equal(disk.output,0)
  assert.ok(disk.neededRam<512*MiB)
})

test('Qwen2.5 Coder preflight includes the transient FP32 load, checks available RAM before any download',()=>{
  const size=sourceAssets('coder-05').reduce((n,f)=>n+f.bytes,0)
  const input={kind:'heretic',sourceBytes:size,download:size,engine:{peak:1300*MiB},
    free:8*1024*MiB,profileFree:8*1024*MiB,ram:8*1024*MiB,available:7*1024*MiB,sameVolume:true}
  const plan=resources(input)
  assert.equal(plan.blocked,'')
  // Windows transient commit was close to the old 4156 MiB job limit even
  // before generating the baseline. Reserve the staging copy plus overhead.
  assert.ok(plan.neededRam>=4*size+1200*MiB)
  assert.match(resources({...input,available:4600*MiB}).blocked,/памяти/)
})

test('32-token I/O estimate groups shared and routed BF16 weights in two chunks, projecting once',async t=>{
  const {store}=await fixture(t)
  // Independent byte sums from the pinned TinyMoE header and all 16 Qwen headers.
  const cases=[
    ['tiny-moe',113230848,325567488],
    ['qwen3-30',11545268224,120261627904]
  ]
  for(const [diskKey,lower,upper] of cases) {
    const request={kind:'disk',diskKey,folderId:'profile'}
    store.set('diskTest:profile',null)
    const plan=await labPlan(store,request,signal)
    const range={tokens:32,batch:16,minMiB:lower/MiB,maxMiB:upper/MiB}
    assert.deepEqual(plan.estimate,range)
    for (const mbps of [1024,0]) {
      store.set('diskTest:profile',{mbps,cached:true})
      const current=await labPlan(store,request,signal)
      assert.deepEqual(current.estimate,mbps?{...range,minSeconds:lower/MiB/mbps,maxSeconds:upper/MiB/mbps}:range)
    }
  }
})

test('the disk test is private, interruptible and never deletes its read-only input',async t=>{
  const {temp}=await fixture(t)
  const names=await readdir(temp)
  const measured=await measureStorage(temp,signal)
  assert.equal(measured.bytes,16*MiB)
  assert.ok(measured.mbps>0)
  assert.equal(measured.cached,true)
  assert.deepEqual(await readdir(temp),names)
  const f=path.join(temp,'readonly')
  await writeFile(f,'original')
  await truncate(f,16*MiB)
  await measureStorage(temp,signal,f)
  assert.equal((await readFile(f)).toString('utf8',0,8),'original')
  await assert.rejects(measureStorage(temp,AbortSignal.abort()),{name:'AbortError'})
  assert.deepEqual((await readdir(temp)).sort(),[...names,'readonly'].sort())
})

test('two pinned disk registrations retain distinct locations and independent cache settings',async t=>{
  const {temp,store}=await fixture(t)
  const other=path.join(temp,'Вторая библиотека')
  await mkdir(other)
  const extra=await addFolder(store,other)
  const data=sourceInfo('tiny-moe')
  const cases=[]
  for(const folderId of ['profile',extra]) {
    const folder=await modelFolder(store,folderId)
    const assets=sourceAssets('tiny-moe')
    const root=path.dirname(modelPath(folder.home,assets[0]))
    await mkdir(root,{recursive:true})
    const files=[]
    for(const asset of assets) {
      const file=modelPath(folder.home,asset)
      await writeFile(file,'fixture')
      await truncate(file,asset.bytes)
      const info=await stat(file)
      files.push({file:asset.file,sha:asset.sha,bytes:asset.bytes,stamp:[info.size,info.mtimeMs,info.ctimeMs,info.ino].join('/')})
    }
    const options=diskSettings({cacheMiB:folderId==='profile'?12:19})
    cases.push(registerLocal(store,languageEntry({name:'Tiny test',provider:'disk',source:'tiny-moe',
      context:data.context,parameters:data.parameters,root,folderId,files,options})))
  }
  for(const item of cases) {
    const preview=await labPlan(store,{kind:'disk',folderId:item.folderId,id:item.id},signal)
    assert.equal(preview.input,item.root)
    assert.equal(preview.existing,item.id)
    assert.equal(preview.options.cacheMiB,item.options.cacheMiB)
    const fresh=await labPlan(store,{kind:'disk',folderId:item.folderId},signal)
    assert.equal(fresh.input,item.root)
    assert.throws(()=>validateRegistered({...item.profile,parameterCount:9e10},store),/Параметры/)
    await assert.rejects(assignRegistered(store,{id:item.id,role:'vision'},signal),/Несовместимая/)
    await assert.rejects(assignRegistered(store,{id:item.id,role:'tts'},signal),/Несовместимая/)
  }
  await assert.rejects(labPlan(store,{kind:'disk',id:cases[0].id,folderId:extra},signal),/другой папки/)
  await assignRegistered(store,{id:cases[0].id},signal)
  assert.throws(()=>forgetRegistered(store,{id:cases[0].id,confirm:true}),/отключите/)
})

test('Qwen3 30B plans all 16 shards without downloading, protects architecture and context boundaries',async t=>{
  const {store}=await fixture(t)
  const request={kind:'disk',diskKey:'qwen3-30'}
  const plan=await labPlan(store,request,signal)
  assert.equal(plan.source,'Qwen/Qwen3-30B-A3B-Instruct-2507')
  assert.equal(plan.files.filter(x=>x.file.endsWith('.safetensors')).length,16)
  assert.equal(plan.sourceBytes,61079708647)
  assert.equal(plan.download,plan.sourceBytes)
  assert.equal(plan.options.kvMiB,768)
  assert.equal(plan.neededRam,1792*MiB)
  assert.equal(sourceChoices.some(choice=>choice.key==='qwen3-30'),false)
  const fake={...plan,ram:8*1024*MiB,available:4*1024*MiB,diskBlocked:false}
  assert.deepEqual(diskPreview(fake,plan.options),{neededRam:plan.neededRam,blocked:''})
  assert.equal(diskPreview(fake,{...plan.options,cacheMiB:64}).neededRam,1088*MiB)
  assert.match(diskPreview(fake,{...plan.options,cacheMiB:8192}).blocked,/помещаются/)
  assert.match(diskPreview({...fake,diskBlocked:true},plan.options).blocked,/места/)
  assert.match(diskPreview({...fake,available:900*MiB},plan.options).blocked,/памяти/)
  await assert.rejects(labPlan(store,{kind:'disk',diskKey:'kimi-k3'},signal),/архитектуры/)
  const invalid={...request,confirm:true,options:{kvMiB:767}}
  assert.match((await labPlan(store,invalid,signal)).blocked,/KV/)
  let fetches=0
  await assert.rejects(runLab(store,invalid,noop,signal,async()=>{fetches++}),/KV/)
  assert.equal(fetches,0)
  assert.deepEqual(registeredModels(store),[])
})

test('repeat processing reuses only a verified, byte-identical result of the same origin in the selected folder',async t=>{
  const {store,temp}=await fixture(t)
  const root=path.join(temp,'copy')
  await mkdir(root)
  const files=[]
  for(const name of ['model.safetensors','config.json']) {
    await writeFile(path.join(root,name),name)
    files.push(await inspectLocalFile(root,name,signal))
  }
  const input={id:'raw'}
  const source='smol-135',originalSHA='a'.repeat(64)
  const entry=registerLocal(store,languageEntry({source,root,files,folderId:'profile',
    name:'copy',provider:'transformers',parameters:135e6,context:4096,
    original:'raw',originalSHA,originRef:'gguf-1'}))
  const plan={existing:entry,folder:{id:'profile'},origin:{key:source,ref:'gguf-1',sha:originalSHA}}
  const same=(override={},items=files)=>matchingCopy(store,{...plan,...override},input,items,signal)
  assert.equal((await same({},[...files].reverse())).id,entry.id)
  assert.equal(await same({},files.slice(1)),undefined)
  assert.equal(await same({existing:{...entry,original:'other'}}),undefined)
  assert.equal(await same({folder:{id:'elsewhere'}}),undefined)
  assert.equal(await same({origin:{...plan.origin,ref:'gguf-2'}}),undefined)
  assert.equal(await same({origin:{...plan.origin,sha:'b'.repeat(64)}}),undefined)
  await writeFile(path.join(root,'config.json'),'config.Json')
  assert.equal(await same(),undefined)
  assert.equal(await readFile(path.join(root,'config.json'),'utf8'),'config.Json')
  assert.equal(registeredModels(store).length,1)
})
