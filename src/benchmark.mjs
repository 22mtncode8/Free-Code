import { freemem } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { chat } from './models/index.mjs'
import { localBase } from './models/http.mjs'
import { profileFor } from './models/router.mjs'
import { estimateModels } from '../public/model-sizes.mjs'

function localName(model) {
  const name=model.model || (model.provider==='llama' && model.gguf?.split(/[\\/]/).pop())
  if (!name || !['ollama','llama','directml','openai','disk','transformers'].includes(model.provider) ||
      (model.provider==='ollama' && /:(?:[^:]+-)?cloud$/i.test(name)))
    throw Error('Выберите локальную модель')
  if (model.provider==='openai' || model.provider==='ollama') localBase(model)
  return name
}

function runtime(store,model) {
  return {home:store.home,...(['llama','directml','disk','transformers'].includes(model.provider)?{remoteStore:store}:{})}
}

export function pcDiagnostics(data,elapsedMs) {
  const {hardware:h,models}=data
  const vram=Math.max(0,...h.gpus.map(g=>g.vramBytes||0))
  const identity=p=>JSON.stringify([p.analysis,p.code||'',p.image,p.vision,p.device])
  const used=new Set(Object.values(data.presets).filter(Boolean).map(identity))
  // Keep the configured tiers intact. When one cannot fit, show a distinct
  // alternative using only models and switches already in the local picker.
  const alternatives=[]
  const add=selection=>{
    const key=identity(selection)
    if (used.has(key)) return
    used.add(key)
    const cost=estimateModels(data,selection)
    if (cost.space && cost.memory) alternatives.push({selection,cost})
  }
  for (const key of ['quick','balanced','max']) {
    const p=data.presets[key]
    if (!p || (key==='quick'?data.trials?.quick?.passed===false:!data.trials?.[key]?.passed)) continue
    add({...p,image:'none'})
    if (key==='quick') {
      if (p.vision) add({...p,vision:false,image:'none'})
      if (p.code) {
        add({...p,code:'',image:'none'})
        add({...p,code:'',vision:false,image:'none'})
      }
    }
  }
  alternatives.sort((a,b)=>b.cost.needed-a.cost.needed || b.cost.total-a.cost.total)
  const kits=['quick','balanced','max'].map(key=>{
    const selection=data.presets[key]
    const main=models.find(m=>m.id===selection.analysis)
    const code=models.find(m=>m.id===selection.code)
    const cost=estimateModels(data,selection)
    const weights=Math.max(main.bytes+(selection.vision?main.projector||0:0),code?.bytes||0)
    const constraints=[]
    if (!cost.space) constraints.push('disk')
    if (!cost.memory) constraints.push('ram')
    if (vram<weights || selection.device==='cpu' || /^1\.[01](?:\.|$)/.test(h.vulkan)) constraints.push('gpu')
    if (h.threads<8 || h.avx2===false) constraints.push('cpu')
    const alternative=cost.space && cost.memory?null:alternatives.shift()
    if (alternative) alternative.models=[alternative.selection.analysis,alternative.selection.code]
      .filter(Boolean).map(id=>models.find(m=>m.id===id).name)
    return {key,models:[main.name,code?.name].filter(Boolean),image:selection.image,vision:selection.vision,alternative,
      candidate:key!=='quick' && !data.trials?.[key]?.passed,
      fits:cost.space && cost.memory,missingDisk:cost.missing,missingRam:Math.max(0,cost.needed-cost.available),
      download:cost.total,needed:cost.needed,constraints}
  })
  return {hardware:h,kits,recommended:data.recommended,elapsedMs:Math.round(elapsedMs)}
}

export async function benchmark(store, signal, generate=chat) {
  const model=store.config().model
  const name=localName(model)
  const start=performance.now()
  const free=freemem()
  let first, peak=0, tokensPerSecond=null
  const measure=()=>{ peak=Math.max(peak,free-freemem()) }
  const config={...model,...runtime(store,model),temperature:0,maxTokens:64,
    benchmark(count,seconds) {
      if (count>0 && seconds>0 && Number.isFinite(count/seconds)) tokensPerSecond=count/seconds
    }}
  const timer=setInterval(measure,200)
  try {
    const answer=await generate(config,[{role:'user',content:'List numbers from 1 to 50 separated by spaces.'}],chunk=>{
      if (chunk && first===undefined) first=performance.now()
    },signal)
    if (first===undefined) throw Error('Модель не вернула текст')
    measure()
    const elapsed=performance.now()-start
    return {model:name,firstMs:first-start,peakBytes:peak,tokensPerSecond,
      charsPerSecond:Array.from(answer).length*1000/Math.max(1,elapsed)}
  } finally { clearInterval(timer) }
}

// Each check is a fresh, fixed conversation. Never dispatch tools, run code,
// load project context, or return model text (including provider errors).
const cases=[
  {id:'tool',
    prompt:'Choose one tool: files.list(path), files.read(path,start,lines), files.search(path,query). Read lines 31 through 40 inclusive of src/price.js. The first line is 1. Return {"tool":"name","args":{...}} with numeric start and line count.',
    expected:{tool:'files.read',args:{path:'src/price.js',start:31,lines:10}}},
  {id:'patch',
    prompt:'Change only the ready comparison to include equality, keeping all spaces. Return {"before":"original full line","after":"new full line"} for the changed line only.\nconst overflow = count > max;\nconst ready = count > min;',
    expected:{before:'const ready = count > min;',after:'const ready = count >= min;'}},
  {id:'logic',
    prompt:'What array does this JavaScript produce? Return the array only.\nconst choose = (v, f = 9) => v ?? f;\n[choose(0), choose(null, 0), choose(false), choose(undefined)]',
    expected:[0,0,false,9]},
  {id:'json',
    prompt:'Filter these logs to ERROR only. Return an object with exactly two fields: files (distinct file names in first ERROR order) and count (number of ERROR lines).\nINFO a.js\nERROR b.js\nERROR a.js\nWARN c.js\nERROR b.js',
    expected:{files:['b.js','a.js'],count:3}}
]

function matches(reply,expected) {
  if (typeof reply!=='string' || reply.length>1500) return false
  try { return isDeepStrictEqual(JSON.parse(reply),expected) } catch { return false }
}

export async function qualityBenchmark(store,signal,generate=chat,requested='code') {
  signal?.throwIfAborted()
  const settings=store.config()
  const model=requested==='default'?settings.model:profileFor(settings,'code')
  const name=localName(model)
  const role=requested==='code' && settings.routing?.enabled && settings.routing.code?'code':'default'
  const config={...model,...runtime(store,model),temperature:0,outputLimit:96,maxTokens:96}
  const deadline=AbortSignal.timeout(240000)
  const stop=signal?AbortSignal.any([signal,deadline]):deadline
  const start=performance.now()
  const checks=[]
  let stopped=null
  for (const {id,prompt,expected} of cases) {
    const since=performance.now()
    let length=0,ok=false
    const messages=[{role:'system',content:'Return only valid JSON. No explanation, Markdown fences, or extra keys.'},
      {role:'user',content:prompt}]
    try {
      stop.throwIfAborted()
      const reply=await generate(config,messages,part=>{
        stop.throwIfAborted()
        length+=part.length
        if (length>1500) throw Error('Ответ слишком длинный')
      },stop)
      stop.throwIfAborted()
      ok=matches(reply,expected)
    } catch (error) {
      signal?.throwIfAborted()
      if (deadline.aborted) { stopped='timeout';break }
      if (length<=1500 && error.code!=='MODEL_TRUNCATED') { stopped='error';break }
    }
    checks.push({id,ok,elapsedMs:Math.round(performance.now()-since)})
  }
  return {model:name,role,checks,passed:checks.filter(c=>c.ok).length,total:cases.length,
    elapsedMs:Math.round(performance.now()-start),stopped}
}
