import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { plugins } from '../src/plugins/media/index.mjs'
import { execute, ffmpeg } from '../src/plugins/media/common.mjs'
import { inspect } from '../src/plugins/media/video.mjs'
import { videoProviders, wanArguments } from '../src/models/video-models.mjs'
import { mediaOptions } from '../src/models/media-options.mjs'
import { mediaRequest } from '../src/routing/media.mjs'
import { paths } from '../src/paths.mjs'
import { inspectLocalFile } from '../src/models/local-registry.mjs'
import { visualCli } from '../src/models/visual-runtime.mjs'
import { DatabaseSync } from 'node:sqlite'

const run=(name,args,ctx)=>plugins.find(p=>p.id==='video').tools.find(tool=>tool.name===name).run(args,ctx)
const native={skip:process.env.FREE_CODE_MEDIA_TEST!=='1'}
async function context(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'fc-video-model-')))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}))
  return {root,...paths(root),settings:{ffmpeg:process.env.FFMPEG,ffprobe:process.env.FFPROBE},signal:AbortSignal.timeout(60000)}
}

test('direct video requests do not steal editing requests or attach a different type of model',async()=>{
  assert.deepEqual(mediaRequest('Проанализируй видео "День 1.mp4"'),{tool:'video.analyze',args:{input:'День 1.mp4'}})
  assert.deepEqual(mediaRequest('Сгенерируй видео: A sailboat at dawn в море.mp4'),
    {tool:'video.generate',args:{prompt:'A sailboat at dawn',output:'море.mp4'}})
  assert.equal(mediaRequest('Analyze video https://example.com/film.mp4'),null)
  assert.equal(mediaRequest('Analyze video readme.md'),null)
  assert.equal(mediaRequest('Generate video: A cat and send it'),null)
  const videoModels=videoProviders({get:()=>({tts:'voice'})})
  assert.equal(videoModels.analyze,undefined)
  assert.equal(videoModels.generate,undefined)
  await assert.rejects(run('video.analyze',{input:'x.mp4'},{videoModels}),/анализ/i)
  await assert.rejects(run('video.generate',{prompt:'A cat',output:'out.mp4'},{videoModels}),/генерац/i)
})

test('Wan CLI only takes a complete T2V set, a bounded prompt and numbered PNG output',()=>{
  const models=mediaOptions.filter(o=>o.role==='generateVideo')
  assert.equal(models.length,2)
  for(const model of models){
    const item={provider:model.id,root:tmpdir(),kind:'media',roles:[model.role],files:model.assets}
    const args=wanArguments(item,{prompt:'A red sailboat in the sea',seed:42,frames:33},tmpdir())
    const value=k=>args[args.indexOf(k)+1]
    assert.equal(value('-M'),'vid_gen')
    assert.equal(value('-o'),'frame-%03d.png')
    assert.equal(value('--fps'),'16')
    assert.equal(value('--video-frames'),'33')
    assert.equal(value('--prompt-file'),'prompt.txt')
    assert.equal(args.includes('A red sailboat in the sea'),false)
    for(const [i,name] of ['--diffusion-model','--t5xxl','--vae'].entries())assert.equal(value(name),model.assets[i].file)
    for(const bad of [{frames:32},{frames:999},{prompt:'--script job.dgl'},{prompt:'Text <lora:other:1>'},{seed:-1}]){
      assert.throws(()=>wanArguments(item,{prompt:'A boat',seed:42,frames:33,...bad},tmpdir()))
    }
    assert.throws(()=>wanArguments({...item,files:item.files.slice().reverse()},{prompt:'A boat',seed:42,frames:33},tmpdir()))
  }
})

test('analysis samples the requested interval, validates model output and removes frames',native,async t=>{
  const ctx=await context(t)
  await ffmpeg(ctx,['-f','lavfi','-i','testsrc2=s=160x96:r=12:d=4',join(ctx.root,'source.mp4')])
  let first
  ctx.videoModels={analyze:async frames=>{
    first=frames[0]
    assert.equal(frames.length,6)
    assert.ok((await stat(first)).size>50)
    return {model:'test',scores:[0,0,.7,.15,.35,.1]}
  }}
  const args={input:'source.mp4',start:1,duration:3,count:2}
  const out=await run('video.analyze',args,ctx)
  assert.deepEqual(out.changes.map(c=>c.time),[2,3])
  assert.equal(out.model,'test')
  await assert.rejects(stat(first),{code:'ENOENT'})
  ctx.videoModels.analyze=async()=>({model:'test',scores:[NaN]})
  await assert.rejects(run('video.analyze',args,ctx),/результат/i)
  assert.deepEqual(await readdir(ctx.root),['source.mp4'])
})

test('numbered synthetic frames encode a silent MP4, incomplete or cancelled renders publish nothing',native,async t=>{
  const ctx=await context(t)
  const args={output:'new.mp4',prompt:'An orange sunrise',frames:17}
  let folder
  ctx.videoModels={generate:async({dir,frames})=>{
    folder=dir
    await ffmpeg(ctx,['-f','lavfi','-i','testsrc2=s=832x480:r=16','-frames:v',String(frames),'-start_number','0',join(dir,'frame-%03d.png')])
    return {model:'synthetic'}
  }}
  const out=await run('video.generate',args,ctx)
  assert.equal(out.model,'synthetic')
  assert.equal(out.frames,17)
  const result=await inspect(ctx,args.output)
  assert.equal(result.audio,false)
  assert.ok(Math.abs(result.duration-17/16)<.01)
  await assert.rejects(stat(folder),{code:'ENOENT'})
  await assert.rejects(run('video.generate',args,ctx))
  ctx.videoModels.generate=async()=>({model:'synthetic'})
  await assert.rejects(run('video.generate',{...args,output:'missing.mp4'},ctx),/кадр/i)
  const controller=new AbortController()
  ctx.signal=controller.signal
  ctx.videoModels.generate=async()=>{controller.abort();return {model:'aborted'}}
  await assert.rejects(run('video.generate',{...args,output:'stop.mp4'},ctx),{name:'AbortError'})
  assert.deepEqual(await readdir(ctx.root),['new.mp4'])
})

test('pinned local CPU CLI advertises Wan arguments and rejects a dry run with missing weights',
  {skip:!process.env.FREE_CODE_VIDEO_CLI_HOME},async t=>{
  const ctx=await context(t)
  const cli=await visualCli({home:process.env.FREE_CODE_VIDEO_CLI_HOME},ctx.signal)
  const help=await execute(ctx,cli,['--help'],{cwd:ctx.root})
  const spec=mediaOptions.find(o=>o.id==='wan13')
  const item={provider:spec.id,root:ctx.root,kind:'media',roles:[spec.role],files:spec.assets}
  const args=wanArguments(item,{prompt:'A boat',seed:42,frames:33},ctx.root)
  for(const arg of [...args,'--dry-run'].filter(arg=>arg.startsWith('--')))assert.ok(help.includes(arg),arg)
  await writeFile(join(ctx.root,'prompt.txt'),'A boat',{flag:'wx'})
  let logs=''
  await assert.rejects(execute(ctx,cli,[...args,'--dry-run'],{cwd:ctx.root,onData:buf=>{logs+=buf.toString().slice(-800)}}),e=>{
    const message=logs+' '+e.message
    assert.doesNotMatch(message,/unknown (?:argument|option)|invalid option|unrecognized argument/i)
    assert.match(message,/model|diffusion|wan2\.1|safetensors/i)
    return true
  })
  assert.deepEqual(await readdir(ctx.root),['prompt.txt'])
})

test('read-only prepared lab uses genuine local ONNX models on synthetic scene cuts',
  {skip:!process.env.FREE_CODE_VIDEO_LAB},async t=>{
  const ctx=await context(t)
  const home=process.env.FREE_CODE_VIDEO_LAB
  const db=new DatabaseSync(join(home,'free-code.sqlite'),{readOnly:true})
  t.after(()=>db.close())
  const query=db.prepare('SELECT value FROM prefs WHERE key=?')
  await ffmpeg(ctx,['-f','lavfi','-i','color=blue:s=320x240:r=8:d=2',
    '-f','lavfi','-i','testsrc2=s=320x240:r=8:d=2','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map','[v]',join(ctx.root,'source.mp4')])
  for(const spec of mediaOptions.filter(o=>o.role==='videoAnalysis')){
    const asset=spec.assets[0]
    const root=join(home,'runtime','packages',asset.folder)
    const file=await inspectLocalFile(root,asset.file,ctx.signal)
    assert.equal(file.sha,asset.sha)
    const item={id:'local-test',name:spec.name,kind:'media',roles:[spec.role],provider:spec.id,root,files:[file]}
    const store={home,get:key=>{
      if(key==='registeredModels')return [item]
      if(key==='mediaModels')return {videoAnalysis:item.id}
      if(key.startsWith('python:'))return JSON.parse(query.get(key)?.value||'null')
    }}
    const result=await run('video.analyze',{input:'source.mp4',count:1},{...ctx,videoModels:videoProviders(store)})
    assert.equal(result.frames,8)
    assert.equal(result.model,spec.name)
    t.diagnostic(spec.name+' '+JSON.stringify(result.changes))
    assert.equal(result.changes[0]?.time,2)
  }
})
