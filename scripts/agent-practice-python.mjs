// Explicit local-model experiment. Never uses the user's profile or edits generated code.
import { mkdir, mkdtemp, writeFile, readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { openStore } from '../src/store.mjs'
import { paths } from '../src/paths.mjs'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { chat as generate, stopModels } from '../src/models/index.mjs'

const base=path.resolve(process.argv.includes('--release-check')?'.local/fc08-experiments/python':'.local/agent-practice-python')
await mkdir(base,{recursive:true})
const dir=await mkdtemp(path.join(base,'run-'))
const runtime=path.join(process.env.LOCALAPPDATA,'Free Code','runtime')
const python=path.join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe')
const hasPython=await stat(python).then(s=>s.isFile()).catch(()=>false)
if(hasPython)process.env.PATH=path.dirname(python)+path.delimiter+process.env.PATH
const model={provider:'llama',model:'Qwen3.5 9B',gguf:path.join(runtime,'packages/Qwen3.5-9B-Q4_K_M.gguf'),
  llamaPath:path.join(runtime,'llama-b13837-cpu/llama-server.exe'),device:process.env.FREE_CODE_PRACTICE_DEVICE||'cpu',context:8192,temperature:0.3,vision:false}
if(process.argv.includes('--coder7'))Object.assign(model,{model:'Qwen2.5 Coder 7B',gguf:path.join(runtime,'packages/qwen2.5-coder-7b-instruct-q4_k_m.gguf')})
const effort=process.argv.includes('--maximum')?'max':process.argv.includes('--high')?'high':'medium'
const store=await openStore(path.join(dir,'profile'),{model,mode:'agent',effort,steps:20,
  routing:{enabled:false},responseLanguage:'ru',permissions:{read:'allow',write:'allow',shell:'ask',
    media:'allow',launch:'ask',screen:'deny',mouse:'deny',keyboard:'deny',web:'deny',browser:'deny',imageApi:'deny'}})
store.set('installed',['files','code','terminal','image','animation'])
const root=store.projects()[0].root,chat=store.chats()[0].id
function chunk(type,data){
  const b=Buffer.alloc(data.length+12); b.writeUInt32BE(data.length); b.write(type,4); data.copy(b,8)
  b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4); return b
}
function tile(w,h,color){
  const header=Buffer.alloc(13);header.writeUInt32BE(w);header.writeUInt32BE(h,4);header[8]=8;header[9]=2
  const raw=Buffer.alloc((w*3+1)*h)
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)for(let c=0;c<3;c++)raw[y*(w*3+1)+1+x*3+c]=Math.max(0,color[c]-((x+y)%23<3?30:0))
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))])
}
await writeFile(path.join(root,'photo-1.png'),tile(173,111,[220,190,130]))
await writeFile(path.join(root,'photo-2.png'),tile(109,187,[60,100,150]))
const animation=process.argv.includes('--animation')
const text=animation?'Сделай на Python анимацию прыгающего мяча с тенью на 3 секунды. Сохрани готовую анимацию и Python-исходник в папку ball-animation, проверь результат и открой его.':
  'Сделай мне игру шахматы на Python для двух игроков. Вместо чёрных и белых полей используй мои картинки photo-1.png и photo-2.png в папке проекта. Хочу готовую игру в отдельной папке chess с подходящими по размеру картинками, чтобы можно было сразу играть. Проверь и открой игру.'
const timeout=process.argv.includes('--extended')?1_200_000:600_000
const contextPath=paths(root).input
const originalImages=async()=>Promise.all(['photo-1.png','photo-2.png'].map(async name=>
  createHash('sha256').update(await readFile(await contextPath(name))).digest('hex')))
const report={dir,root,text,model,effort,python:hasPython?python:null,pythonBundledWithProduct:false,startedAt:new Date().toISOString(),
  calls:[],approvals:[],events:[],manualCodeEdits:false,timeout,originalImages:await originalImages()}
report.sourceHashes={}
for(const name of ['src/assistant.mjs','src/completion-policy.mjs','src/diagnostics/python-draft.mjs','src/python-repair.mjs','src/skills.mjs','src/reasoning.mjs','src/models/structured.mjs','src/plugins/media/graphics.mjs','src/studio/python-window.mjs','src/diagnostics/animation-output.mjs'])
  report.sourceHashes[name]=createHash('sha256').update(await readFile(name)).digest('hex')
await mkdir(path.join(dir,'decisions'))
await writeFile(path.join(dir,'run.json'),JSON.stringify(report,null,2))
console.log(JSON.stringify({dir,root,prepareOnly:process.argv.includes('--prepare')}))
if(process.argv.includes('--prepare')){store.close();process.exit(0)}
const start=Date.now(),pending=new Set()
const agent=new Assistant(store,catalog,async(config,messages,onToken,signal,info)=>{
  if(config.provider!=='llama'||config.gguf!==model.gguf)throw Error('Unexpected model')
  const n=report.calls.length+1,record={n,startMs:Date.now()-start,format:config.structuredReply||'raw',chars:0};report.calls.push(record)
  console.log('GENERATION',n)
  let partial='',lastProgress=0
  try{
    const answer=await generate(config,messages,t=>{
      partial+=t;record.chars+=t.length;record.firstTokenMs??=Date.now()-start-record.startMs
      if(record.chars-lastProgress>=500){lastProgress=record.chars;console.log('PROGRESS',n,record.chars,Date.now()-start)}
      return onToken(t)
    },signal,r=>{record.runtime=r;info?.(r)})
    await writeFile(path.join(dir,`reply-${n}.txt`),answer);return answer
  }finally{record.endMs=Date.now()-start;await writeFile(path.join(dir,`stream-${n}.txt`),partial)}
})
// Link the actual command to its response instead of counting an unrelated
// successful interpreter probe or a denied approval as a game check.
const execute=agent.execute.bind(agent)
const tested=new Map()
agent.execute=async(call,...args)=>{
  const result=await execute(call,...args)
  if(call.tool==='terminal.run' && result?.exitCode===0 && /^python3?(?:\.exe)?$/i.test(call.args.command) &&
    Array.isArray(call.args.args) && call.args.args.length===2 && call.args.args[1]==='--self-test') {
    const name=call.args.args[0]
    if(typeof name==='string' && /\.py$/i.test(name)) {
      const file=await contextPath(name)
      tested.set(file,createHash('sha256').update(await readFile(file)).digest('hex'))
    }
  }
  return result
}
const poll=setInterval(async()=>{
  for(const id of pending)try{
    const decision=JSON.parse(await readFile(path.join(dir,'decisions',id+'.json'),'utf8'))
    if(typeof decision.allow==='boolean'){pending.delete(id);agent.approvals.decide(id,decision.allow)}
  }catch{}
},500)
try{
  await agent.run({chat,text,plain:true},event=>{
    if(event.type==='token')return
    report.events.push(event)
    if(event.type==='approval'){
      report.approvals.push(event);pending.add(event.id)
      console.log('APPROVAL_REVIEW_REQUIRED',JSON.stringify(event))
      writeFile(path.join(dir,'pending-'+event.id+'.json'),JSON.stringify(event,null,2)).catch(console.error)
    }
    if(['working','message','error'].includes(event.type))console.log(JSON.stringify(event).slice(0,2000))
  },AbortSignal.timeout(timeout))
}catch(error){report.error=String(error);console.error(report.error)}
finally{
  clearInterval(poll);report.elapsedMs=Date.now()-start;report.messages=store.messages(chat)
  async function files(folder,prefix=''){
    const out=[];for(const entry of await readdir(folder,{withFileTypes:true})){
      const rel=path.join(prefix,entry.name),full=path.join(folder,entry.name)
      if(entry.isDirectory()&&!entry.isSymbolicLink())out.push(...await files(full,rel))
      else if(entry.isFile())out.push({path:rel,bytes:(await stat(await contextPath(rel))).size})
    }return out
  }
  report.files=await files(root)
  report.generatedPython=report.files.filter(f=>f.path.endsWith('.py')).map(f=>f.path)
  report.errors=report.messages.filter(m=>m.role==='error').map(m=>m.content)
  report.sourceImagesPreserved=JSON.stringify(report.originalImages)===JSON.stringify(await originalImages().catch(()=>null))
  report.gui=agent.pythonWindows.status(store.projects()[0].id)
  report.animation=report.messages.findLast(m=>m.detail?.animationOutput)?.detail.animationOutput
  report.selfTest=false
  if(report.gui?.windowVerified) {
    const entry=await contextPath(report.gui.path)
    report.selfTest=tested.get(entry)===createHash('sha256').update(await readFile(entry)).digest('hex')
  }
  report.executionIncomplete=report.messages.some(m=>m.detail?.executionIncomplete || m.detail?.blocked) ||
    !report.sourceImagesPreserved || !report.generatedPython.length || (animation?
      !report.animation || !/^ball-animation\//.test(report.animation.path) :
      !report.gui?.windowVerified || !/^chess[\\/]/i.test(report.gui.path) || !report.selfTest)
  if(report.error||report.errors.length||report.executionIncomplete)process.exitCode=1
  await agent.pythonWindows.close()
  await writeFile(path.join(dir,'run.json'),JSON.stringify(report,null,2));await stopModels();store.close()
  console.log('RESULT',JSON.stringify({dir,error:report.error,elapsedMs:report.elapsedMs,files:report.files}))
}
