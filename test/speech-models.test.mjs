import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { speechOptions, speechProviders, prepareSpeech } from '../src/models/speech-models.mjs'
import { runSpeech } from '../src/plugins/media/speech-inference.mjs'
import { speechPlugin } from '../src/plugins/media/audio.mjs'
import { paths } from '../src/paths.mjs'
import { mediaRequest } from '../src/routing/media.mjs'

const run=(name,args,ctx)=>speechPlugin.tools.find(tool=>tool.name===name).run(args,ctx)
async function fixture(t,role='asr') {
  const home=await mkdtemp(join(tmpdir(),'fc-speech-'))
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}))
  const option=speechOptions.find(o=>o.role===role && o.tier==='fit')
  const item={id:crypto.randomUUID(),kind:'media',provider:option.id,root:home,roles:[role],name:option.name,
    files:option.assets.map(({file,bytes,sha})=>({file,bytes,sha}))}
  const permissions={read:'allow',write:'allow',media:'allow'}
  const state={mediaModels:{[role]:item.id},registeredModels:[item]}
  const store={home,get:k=>state[k],config:()=>({permissions})}
  const ctx={...paths(home),speechModels:speechProviders(store),signal:AbortSignal.timeout(10000)}
  return {home,option,item,permissions,state,store,ctx}
}

test('speech packages use pinned multilingual CPU weights and paired ONNX configs',()=>{
  assert.equal(new Set(speechOptions.map(o=>o.id)).size,speechOptions.length)
  for(const option of speechOptions) {
    assert.equal(option.vram,0)
    assert.ok(option.ram>0 && option.runtimeBytes>0)
    for(const asset of option.assets) {
      assert.match(asset.sha,/^[0-9a-f]{64}$/)
      assert.ok(asset.bytes>0)
      assert.match(asset.url,/^https:\/\/huggingface\.co\/(rhasspy\/piper-voices|ggerganov\/whisper\.cpp)\/resolve\/[a-f0-9]{40}\//)
      assert.equal(asset.folder,option.id)
    }
    const [main,json]=option.assets
    if (option.role==='tts') assert.equal(json.file,main.file+'.json')
    else assert.match(main.file,/^ggml-[a-z]+-q5_1\.bin$/)
  }
})

test('speech roles refuse unknown engine, missing config and wrong type before installation',async t=>{
  const {store,item}=await fixture(t,'tts')
  await assert.rejects(prepareSpeech(store,{...item,provider:'not-installed'}),/совместимую/)
  await assert.rejects(prepareSpeech(store,{...item,roles:['asr']}),/совместимую/)
  await assert.rejects(prepareSpeech(store,{...item,kind:'language'}),/Несовместимая/)
  await assert.rejects(prepareSpeech(store,{...item,files:item.files.slice(0,1)}),/Состав/)
  await assert.rejects(prepareSpeech(store,{...item,files:item.files.map(f=>({...f,sha:'a'.repeat(64)}))}),/Состав/)
  const renamed=item.files.map((f,i)=>({...f,file:i?'мой голос.json':'мой голос.onnx'}))
  // Matching bytes are recognized under another basename, but a missing
  // actual file must still fail before downloading or launching anything.
  await assert.rejects(prepareSpeech(store,{...item,files:renamed}),/Файлы модели изменены/)
  renamed[0].file='../model.onnx'
  await assert.rejects(prepareSpeech(store,{...item,files:renamed}),/Состав/)
})

test('execution rechecks assigned model, permissions and files without downloading a repair',async t=>{
  const {ctx,state,item,permissions,home}=await fixture(t)
  const assigned=ctx.speechModels.asr
  const args={input:'voice.wav',output:'test.txt'}
  permissions.read='deny'
  await assert.rejects(assigned(args,ctx),/доступ/)
  permissions.read='allow'
  state.mediaModels={}
  await assert.rejects(assigned(args,ctx),/назначение/)
  await assert.rejects(run('speech.transcribe',args,ctx),/Назначьте Whisper/)
  state.mediaModels={tts:item.id}
  assert.throws(()=>ctx.speechModels.tts,/Несовместимая/)
  state.mediaModels={asr:item.id}
  await writeFile(join(home,item.files[0].file),'wrong')
  await assert.rejects(assigned(args,ctx),/Файлы модели изменены/)
  const aborted=AbortSignal.abort()
  await assert.rejects(assigned(args,{...ctx,signal:aborted}),{name:'AbortError'})
})

test('voice and transcription route independently and only use project paths',async t=>{
  const {home,ctx,option}=await fixture(t)
  const assigned={tts:async()=>1,asr:async()=>2}
  const actual={...ctx,speechModels:assigned}
  assert.equal(await run('speech.say',{text:'Привет!',output:'sample.wav'},actual),1)
  assert.equal(await run('speech.transcribe',{input:'voice.wav',output:'result.txt'},actual),2)
  const job={home,option,assertAccess(){throw Error('must not launch')}}
  await writeFile(join(home,'voice.wav'),'wrong format for this extension')
  const args={input:'voice.wav',output:'words.txt'}
  await assert.rejects(runSpeech(job,args,ctx),/WAV, MP3/)
  await assert.rejects(runSpeech(job,{...args,output:'out.wav'},ctx),/txt/)
  await assert.rejects(runSpeech(job,{...args,input:'../voice.wav'},ctx))
  await assert.rejects(runSpeech(job,{...args,output:'../words.txt'},ctx))
})

test('speech intent parser does not accept paths outside project or composed actions',()=>{
  assert.deepEqual(mediaRequest('Расшифруй запись «Мой голос.wav» и сохрани в текст.txt'),
    {tool:'speech.transcribe',args:{input:'Мой голос.wav',output:'текст.txt',language:'ru'}})
  assert.deepEqual(mediaRequest('Transcribe sample.mp3 as notes.txt'),
    {tool:'speech.transcribe',args:{input:'sample.mp3',output:'notes.txt',language:'auto'}})
  for(const query of ['Расшифруй ../secret.wav','Расшифруй текст.txt','Расшифруй test.wav и удали test.wav',
    'Transcribe https://example.com/audio.wav','Расшифруй исходник.wav в ../test.txt']) assert.equal(mediaRequest(query),null,query)
})
