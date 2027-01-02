import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { mkdir, mkdtemp, readFile, rm, statfs, unlink } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { packageTools } from '../src/setup/download.mjs'
import { speechOptions, speechProviders, prepareSpeech } from '../src/models/speech-models.mjs'
import { inspectLocalFile, assignRegistered, registerLocal } from '../src/models/local-registry.mjs'
import { speechPlugin } from '../src/plugins/media/audio.mjs'
import { paths } from '../src/paths.mjs'

if (!process.argv.includes('--download')) throw Error('Use --download to test CPU inference with temporary verified Piper and Whisper packages.')
const home=await mkdtemp(join(tmpdir(),'fc-речь-'))
const root=join(home,'Проект')
const compare=process.argv.includes('--compare')
const signal=AbortSignal.timeout((compare?25:10)*60*1000)
const state=new Map()
const store={home,get:k=>state.get(k),set:(k,v)=>state.set(k,v),
  config:()=>({permissions:{read:'allow',write:'allow',media:'allow'}})}
const progress=event=>{
  if (event.phase!=='download' || event.loaded===0) console.log(event.phase,event.component)
}

const reference='Добрый день! Сегодня хорошая погода. Мы проверяем, как работает программа.'
const words=text=>text.toLowerCase().match(/[а-яёa-z0-9]+/gu)||[]
function edits(reference,transcript) {
  const left=words(reference),right=words(transcript)
  let previous=Array.from({length:right.length+1},(_,i)=>i)
  for(const a of left) {
    const row=[previous[0]+1]
    for(let i=0;i<right.length;i++) row.push(Math.min(row[i]+1,previous[i+1]+1,previous[i]+Number(a!==right[i])))
    previous=row
  }
  return previous.at(-1)
}

async function reserve(bytes) {
  const {bavail,bsize}=await statfs(home)
  assert.ok(bavail*bsize>=Math.ceil(1.8*1024**3)+bytes,'Insufficient space to keep 1.8 GiB free')
}

try {
  await mkdir(root)
  await reserve(compare?450e6:235e6)
  const {obtain}=packageTools({home,signal,progress})
  async function install(option) {
    await reserve(option.assets.reduce((n,a)=>n+a.bytes,0)+70e6)
    const files=[]
    let dir
    for(const asset of option.assets) {
      dir=dirname(await obtain(asset))
      files.push(await inspectLocalFile(dir,asset.file,signal))
    }
    const item={id:crypto.randomUUID(),kind:'media',provider:option.id,root:dir,files,roles:[option.role],name:option.name}
    await prepareSpeech(store,item,progress,signal)
    registerLocal(store,item)
    await assignRegistered(store,{id:item.id,role:option.role},signal)
    return async()=>{
      await assignRegistered(store,{role:option.role},signal)
      for(const entry of files) {
        assert.equal(dir,join(home,'runtime','packages',option.id))
        assert.equal(dirname(join(dir,entry.file)),dir)
        await unlink(join(dir,entry.file))
      }
    }
  }
  const ctx={...paths(root),home,signal,language:'ru',settings:{},speechModels:speechProviders(store)}
  const run=(name,args)=>speechPlugin.tools.find(t=>t.name===name).run(args,ctx)
  const recordings=[]
  const measurements=[]
  function record(row) {
    measurements.push(row)
    console.log(JSON.stringify(row))
  }
  const measured=async(name,args)=>{
    const start=performance.now()
    const result=await run(name,args)
    return {...result,ms:Math.round(performance.now()-start)}
  }
  const options=role=>speechOptions.filter(o=>o.role===role && (compare || o.tier==='fit'))
  console.log('CPU',cpus()[0]?.model,'Reference',reference,'Words',words(reference).length)
  for(const option of options('tts')) {
    const release=await install(option)
    const voice=await measured('speech.say',{text:reference,output:option.name+'.wav'})
    assert.ok(voice.bytes>1024)
    recordings.push(voice.output)
    record(voice)
    await release()
  }
  if(compare) {
    try {
      const voice=await measured('speech.say',{text:reference,output:'Windows.wav',engine:'sapi'})
      assert.ok(voice.bytes>1024)
      recordings.push(voice.output)
      record(voice)
    } catch (error) {
      if(!/Нет голоса Windows/.test(error.message)) throw error
      console.log('No Russian SAPI voice')
    }
  }
  for(const option of options('asr')) {
    const release=await install(option)
    // Same Denis recording for each ASR, same base ASR for each voice.
    for(const input of option.tier==='fit'?recordings:recordings.slice(0,1)) {
      const result=await measured('speech.transcribe',{input,output:option.id+'-'+input+'.txt',language:'ru'})
      const text=(await readFile(join(root,result.output),'utf8')).trim()
      assert.equal(Object.hasOwn(result,'text'),false)
      record({...result,text,exact:text===reference,wordEdits:edits(reference,text)})
      if(input===recordings[0] && option.tier==='fit') assert.ok(edits(reference,text)<=3)
    }
    await release()
  }
  await reserve(0)
  if(compare) console.table(measurements.map(({output,ms,wordEdits,exact})=>({output,ms,wordEdits,exact})))
  console.log('Piper and Whisper CPU round trip passed.')
} finally {
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
