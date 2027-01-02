// Optional, explicitly requested hardware test. Only use existing local weights.
// Preserve every raw reply and the program's unmodified HTML in a separate run folder.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { chat as generate, stopModels } from '../src/models/index.mjs'
import { reactFiles } from '../src/react-project.mjs'
import { creationRequest } from '../src/shortcuts.mjs'

const runtime=process.env.FREE_CODE_RUNTIME||path.join(process.env.LOCALAPPDATA,'Free Code','runtime')
const model={model:'Qwen3.5 9B',provider:'llama',llamaPath:path.join(runtime,'llama-b13837-cpu','llama-server.exe'),
  gguf:path.join(runtime,'packages','Qwen3.5-9B-Q4_K_M.gguf'),device:'auto',context:12288,temperature:0.35,vision:false}
for(const file of [model.llamaPath,model.gguf])assert.ok((await stat(file)).isFile())
const repair=process.argv[2]==='--repair'
const poster=process.argv[2]==='--poster'
const replay=process.argv[2]==='--react-replay'
if(replay)assert.match(process.argv[3]||'',/^live-react-[\w-]{6}$/)
const autoReact=replay || process.argv[2]==='--react-auto'
const react=autoReact || process.argv[2]==='--react'
const instructions=react && !autoReact?'React 19 project. Write src/main.jsx with imports for React, createRoot from react-dom/client and { Input } from ./input.tsx (shadcn). Use createRoot to mount into #root. Put all CSS inside the JSX in a style element. No external resources, libraries, links or fonts. Use accessible controls, semantic article elements and a search input with type="search". Adapt to 320px.':''
if(repair)assert.match(process.argv[3]||'',/^live-workshop-[\w-]+$/)
const text=repair?'Исправь сайт index.html, проверь контраст, клавиатуру и пустые ссылки':
  react?'Сделай на React каталог керамики «Тихая глина» с поиском по названию и фильтрами «Все», «Чашки», «Вазы». Нарисуй каждое изделие в SVG.':
  poster?'Сделай автономный сайт-афишу «Ночь печати» в стиле шелкографии с плавной анимацией. Кнопки «12 июля» и «13 июля» переключают программу. В первый день — «Смешение красок», во второй — «Ручная печать».':
  process.argv[2]||'Создай сайт велосипедной мастерской «Велоформа» в стиле Apple. Один автономный HTML, цены, фильтр услуг по категориям, плавная анимация и иконка Lucide wrench.'
if(!repair && !react)assert.ok(creationRequest(text)?.standalone,'Expected a standalone website request')
const base=path.resolve('.local','fc08-sites')
await mkdir(base,{recursive:true})
const recording=replay?JSON.parse(await readFile(path.join(base,process.argv[3],'run.json'),'utf8')):null
if(recording)assert.ok(recording.source==='live local GGUF' && recording.autoReact && recording.text===text && !recording.instructions)
const dir=await mkdtemp(path.join(base,replay?'replay-react-':repair?'workshop-auto-':react?'live-react-':poster?'live-poster-':'live-workshop-'))
console.log('Run',dir)
// Long runs can outlast the lifetime of an empty directory in %TEMP%.
const home=await mkdtemp(path.join(autoReact?base:tmpdir(),'fc-live-visitor-'))
const store=await openStore(home,{model,instructions,effort:'max',responseLanguage:'ru',quickSites:false,projectContext:false,
  routing:{enabled:false},permissions:autoReact?
    {read:'allow',write:'ask',browser:'deny',launch:'ask',web:'ask',shell:'ask',media:'deny',imageApi:'deny'}:
    {read:'allow',write:'allow',browser:'allow',launch:'allow',web:'allow',shell:'deny',media:'deny',imageApi:'deny'}})
store.set('installed',['files','code','layout','quality','lucide','awesome','motion','reactbits',...(react && !autoReact?['shadcn']:[])])
const calls=[],startedAt=new Date().toISOString(),start=performance.now()
const elapsed=()=>Math.round(performance.now()-start)
const agent=new Assistant(store,catalog,async(configuration,messages,onToken,signal,info)=>{
  assert.equal(configuration.provider,'llama')
  assert.equal(configuration.gguf,model.gguf)
  // Old recordings predate the optional concept stage. Decline that stage
  // explicitly without treating invented output as an original response.
  if(replay && configuration.structuredReply==='siteConcept' && recording.calls[0]?.kind!=='siteConcept') {
    run.conceptUnavailable=true
    return ''
  }
  const n=calls.length+1,record={model:configuration.model,kind:configuration.structuredReply||'raw',
    inputChars:messages.reduce((n,m)=>n+m.content.length,0),chars:0,startMs:elapsed()}
  calls.push(record)
  console.log('Generation',n,record.kind,record.inputChars)
  if(replay) {
    assert.equal(recording.calls[n-1]?.kind,record.kind)
    const answer=await readFile(path.join(base,process.argv[3],'reply-'+n+'.txt'),'utf8')
    record.chars=answer.length
    record.replay=true
    record.endMs=elapsed()
    await writeFile(path.join(dir,'reply-'+n+'.txt'),answer,{flag:'wx'})
    onToken(answer)
    return answer
  }
  let last=0
  // The benchmark flag caps replies at 64 tokens. Measure wall time only.
  let partial=''
  const answer=await generate(configuration,messages,value=>{
    partial+=value
    record.firstTokenMs??=elapsed()-record.startMs
    record.chars+=value.length
    if(record.chars-last>=500){
      console.log('Generated',n,record.chars,elapsed()+' ms')
      last=record.chars
    }
    return onToken(value)
  },signal,runtime=>{
    console.log('Device',runtime.device,runtime.acceleration||'',runtime.gpuCount||0)
    record.runtime=runtime
    info?.(runtime)
  }).catch(async error=>{
    record.endMs=elapsed()
    record.error=error.code||'generation failed'
    if(partial)await writeFile(path.join(dir,'partial-'+n+'.txt'),partial,{flag:'wx'})
    throw error
  })
  record.endMs=elapsed()
  await writeFile(path.join(dir,'reply-'+n+'.txt'),answer,{flag:'wx'})
  return answer
})
// Avoid launching a visible preview in a user's browser. Actual inspection
// uses the real private draft browser and the dedicated visitor checks.
agent.previews={prepare:async({entry})=>({entry}),remember:()=>{}}
if(autoReact) {
  // Only the app's internal, fixed build step. No model-selected terminal
  // commands, tools or execution of the generated page in this process.
  const execute=agent.execute.bind(agent)
  agent.execute=(call,ctx,send,internal,...rest)=>{
    assert.ok(internal && call.tool==='site.react' && /^react-[1-9]\d*\/main\.jsx$/.test(call.args.path),
      'unexpected action in the isolated React test')
    return execute(call,ctx,send,internal,...rest)
  }
}
const run={source:replay?'recorded responses':'live local GGUF',recording:replay?process.argv[3]:undefined,text,instructions,autoReact,startedAt,model:model.model,device:model.device,context:model.context,
  effort:'max',quickSites:false,calls,manualEdits:false,visiblePreviewSuppressed:true}
try {
  const chat=store.chats()[0].id
  if(repair){
    run.original=process.argv[3]
    const source=await readFile(path.join(base,run.original,'index.html'))
    await writeFile(path.join(store.projects()[0].root,'index.html'),source,{flag:'wx'})
  }
  await agent.run({chat,text,plain:true,...(react && !autoReact?{create:{path:'src/main.jsx'}}:{})},event=>{
    if(event.type==='approval')agent.approvals.decide(event.id,autoReact && event.call.tool==='site.react')
    if(event.type==='working')console.log(elapsed(),event.label)
    if(event.type==='message')console.log(event.message.role,event.message.content.slice(0,200))
  },AbortSignal.timeout(3_500_000))
  run.elapsedMs=elapsed()
  const saved=store.messages(chat).find(m=>m.detail?.tool===(autoReact?'site.react':repair?'code.edit':'files.create')&&!m.detail.failed)
  assert.ok(calls.length>0 && saved,'No site saved. See recorded responses.')
  if(autoReact) {
    const folder='react-'+store.messages(chat)[0].seq
    assert.equal(saved.detail.path,folder+'/preview.html')
    const project=path.join(store.projects()[0].root,folder)
    await mkdir(path.join(dir,'source'))
    for(const file of reactFiles) {
      const bytes=await readFile(path.join(project,file))
      await writeFile(path.join(dir,'source',file),bytes,{flag:'wx'})
      if(['main.jsx','THIRD_PARTY_NOTICES'].includes(file))await writeFile(path.join(dir,file),bytes,{flag:'wx'})
      if(file==='main.jsx')run.jsxBytes=bytes.length
    }
  }
  const source=await readFile(path.join(store.projects()[0].root,saved.detail.path))
  if(repair){
    assert.notDeepEqual(source,await readFile(path.join(base,run.original,'index.html')))
    run.revision=saved.detail.revision
    run.summary=store.messages(chat).findLast(m=>m.role==='assistant')?.content
  }
  await writeFile(path.join(dir,react && !autoReact?'main.jsx':'index.html'),source,{flag:'wx'})
  Object.assign(run,{bytes:source.length,verification:saved.detail.verification,skipped:saved.detail.skippedStages,
    notices:source.includes('THIRD_PARTY_NOTICES')})
  console.log('Saved',run.bytes,'bytes in',run.elapsedMs,'ms')
} finally {
  if(!replay)await stopModels()
  await writeFile(path.join(dir,'run.json'),JSON.stringify(run,null,2))
  store.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
