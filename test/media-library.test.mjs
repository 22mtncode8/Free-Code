import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, writeFile, readdir, rm } from 'node:fs/promises'
import { openStore } from '../src/store.mjs'
import { mediaOptions, mediaSourceFor } from '../src/models/media-options.mjs'
import { testImageCli, visualTrial } from '../src/models/visual-runtime.mjs'
import { activeMedia, mediaSpec } from '../src/models/media-inference.mjs'
import { mediaLimits, pickForHardware, downloadMedia, mediaCatalog, probeMediaImport } from '../src/models/media-library.mjs'
import { registerLocal, inspectLocalFile, assignRegistered, registeredView } from '../src/models/local-registry.mjs'
import { mediaRoles, languageRoles, requireRole } from '../public/model-roles.mjs'
import { library } from '../src/models/library.mjs'

const MiB=2**20
const signal=new AbortController().signal
const noop=()=>{}
async function fixture(t) {
  const temp=await mkdtemp(path.join(tmpdir(),'fc-назначения-'))
  const store=await openStore(path.join(temp,'Профиль'))
  t.after(async()=>{store.close();await rm(temp,{recursive:true,force:true,maxRetries:3})})
  const root=path.join(temp,'веса')
  await mkdir(root)
  await writeFile(path.join(root,'model.onnx'),'fixture')
  const files=[await inspectLocalFile(root,'model.onnx',signal)]
  return {temp,store,root,files}
}

test('every media role is reachable without an account and uses a pinned, complete file set',()=>{
  const keys=new Set()
  for(const role of mediaRoles) {
    const choices=mediaOptions.filter(s=>s.role===role)
    assert.ok(choices.length>=2)
    for(const spec of choices) {
      const {id,assets,name}=spec
      assert.ok(!keys.has(id))
      keys.add(id)
      assert.ok(spec.license && spec.url.startsWith('https://') && name)
      assert.ok(spec.ram>0 && spec.vram===0)
      assert.ok(assets.every(a=>a.file && a.bytes>0 && a.url.startsWith('https://') && /^[0-9a-f]{64}$/.test(a.sha)))
      assert.equal(mediaSourceFor(assets.slice().reverse()),spec)
      assert.equal(mediaSourceFor([...assets,assets[0]]),undefined)
      assert.equal(mediaSourceFor(assets.slice(1)),undefined)
      const entry={kind:'media',provider:id,roles:[role],name,files:assets}
      assert.equal(mediaSpec(entry,role),spec)
      assert.throws(()=>mediaSpec({...entry,files:assets.map(a=>({...a,sha:'a'.repeat(64)}))},role),/Набор/)
      for (const other of [...languageRoles,...mediaRoles]) if(other!==role) {
        assert.throws(()=>requireRole(entry,other),/Несовместимая/)
        assert.throws(()=>mediaSpec({...entry,roles:[other]},other))
      }
    }
  }
})

test('incompatible roles fail before touching a missing voice, requests cannot supply download URLs',async t=>{
  const {store,root,files}=await fixture(t)
  const item=registerLocal(store,{kind:'media',provider:'piper-ru-denis',id:'voice',name:'test',roles:['tts'],root,files})
  await rm(path.join(root,files[0].file))
  const before=store.config()
  await assert.rejects(assignRegistered(store,{role:'generateImage',id:item.id},signal),/Несовместимая/)
  await assert.rejects(assignRegistered(store,{role:'videoAnalysis',id:'windows-sapi'},signal),/только для озвучки/)
  await assert.rejects(downloadMedia(store,{id:'https://example.invalid/',role:'tts',confirm:true},noop,signal),/Несовместимая/)
  await assert.rejects(downloadMedia(store,{id:'piper-ru-denis',role:'generateImage',confirm:true},noop,signal),/Несовместимая/)
  await assert.rejects(downloadMedia(store,{id:'u2netp',role:'background',folderId:'profile'},noop,signal),/Подтвердите/)
  assert.deepEqual(store.config(),before)
  assert.equal(registeredView(store)[0].active.length,0)
  assert.equal((await mediaCatalog(store,undefined,signal)).entries[0].online,false)
  store.set('mediaModels',{generateImage:item.id})
  await assert.rejects(activeMedia(store,'generateImage',signal),/Несовместимая/)
  assert.equal(store.get('mediaModels').generateImage,item.id)
})

test('a similarly named file or foreign graph cannot be probed as a model',async t=>{
  const {store,root,files}=await fixture(t)
  await assert.rejects(probeMediaImport(store,{root,files},noop,signal),/проверенный комплект/)
  const entry={kind:'media',provider:'modnet',id:'portrait',name:'fake',roles:['background'],root,files}
  registerLocal(store,entry)
  store.set('mediaModels',{background:entry.id})
  await assert.rejects(activeMedia(store,'background',signal),/Набор файлов/)
})

test('native image package and explicit media override cannot both be active',async t=>{
  const {store}=await fixture(t)
  const component={backend:'native',quality:'fast',engine:'cpu',folderId:'profile'}
  store.installPlugin('image',{},component)
  const roles=async()=> (await library(store)).models.find(e=>e.id==='image-fast').roles
  assert.deepEqual(await roles(),['image'])
  store.set('mediaModels',{generateImage:'override',tts:'voice'})
  assert.deepEqual(await roles(),[])
  store.installModels({},component)
  assert.deepEqual(await roles(),['image'])
  assert.deepEqual(store.get('mediaModels'),{tts:'voice'})
  store.set('mediaModels',{generateImage:'override',tts:'voice'})
  store.installPlugin('image',{},component)
  assert.deepEqual(store.get('mediaModels'),{tts:'voice'})
})

test('only SDXS generates an image during a diffusion import and a failed probe leaves no files',async t=>{
  const {temp,root}=await fixture(t)
  const before=await readdir(temp)
  const entry=spec=>({kind:'media',provider:spec.id,name:spec.name,roles:[spec.role],root,files:spec.assets})
  for(const spec of mediaOptions.filter(s=>s.engine==='diffusion' && s.id!=='sdxs')) {
    assert.deepEqual(visualTrial(spec),{configurationOnly:true})
    if(spec.role==='generateImage') {
      const probe=await testImageCli(temp,entry(spec),signal,args=>{
        assert.ok(args.includes('--dry-run'))
        assert.ok(!args.includes('-o'))
      })
      assert.deepEqual(probe,visualTrial(spec))
    }
  }
  const spec=mediaOptions.find(s=>s.id==='sdxs')
  const item=entry(spec)
  assert.deepEqual(visualTrial(spec),{trialImageSize:256})
  // Solid black 256 x 256 PNG. The production smoke uses the actual pinned CLI.
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAAAAAB5Gfe6AAAAVElEQVR4nO3BAQEAAACAkP6v7ggKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGAEPAAFN9soGAAAAAElFTkSuQmCC','base64')
  const render=data=>async(args,cwd)=>{
    assert.equal(path.dirname(cwd),temp)
    assert.notEqual(cwd,root)
    assert.ok(!args.includes('--dry-run'))
    const arg=key=>args[args.indexOf(key)+1]
    assert.deepEqual(['--backend','--steps','-W','-H','-o'].map(arg),['cpu','1','256','256','trial.png'])
    await writeFile(path.join(cwd,arg('-o')),data)
  }
  assert.deepEqual(await testImageCli(temp,item,signal,render(png)),{trialImageSize:256,bytes:png.length})
  const wrongSize=Buffer.from(png)
  wrongSize.writeUInt32BE(512,16)
  for(const bad of [png.subarray(0,-5),wrongSize,Buffer.alloc(500)]) {
    await assert.rejects(testImageCli(temp,item,signal,render(bad)),/контрольное изображение/)
  }
  const ctrl=new AbortController()
  await assert.rejects(testImageCli(temp,item,ctrl.signal,async(...args)=>{
    await render(png)(...args)
    ctrl.abort()
  }),{name:'AbortError'})
  assert.deepEqual(await readdir(temp),before)
})

test('hardware recommendations cover the actual volume, runtime and RAM costs',()=>{
  const base={ram:800*MiB,available:2048*MiB,free:2*1024*MiB,profileFree:900*MiB,
    remaining:1600*MiB,runtime:{peak:400*MiB},sameVolume:false}
  assert.equal(mediaLimits(base).blocked,null)
  assert.ok(mediaLimits({...base,sameVolume:true}).short>0)
  assert.ok(mediaLimits({...base,profileFree:300*MiB}).short>0)
  assert.match(mediaLimits({...base,available:600*MiB}).blocked,/памяти/)
  const options=mediaOptions.map(x=>({...x,blocked:x.ram>MiB*800 || x.role==='tts'}))
  const candidates=pickForHardware(options)
  assert.ok(candidates.includes('u2netp'))
  assert.ok(candidates.includes('espcn'))
  assert.ok(!candidates.some(x=>x.startsWith('piper') || x.startsWith('wan')))
})
