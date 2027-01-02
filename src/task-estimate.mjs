import { createHash } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import { taskRole, profileFor } from './models/router.mjs'
import { creationRequest } from './shortcuts.mjs'
import { string } from './validate.mjs'
import { profileParameters } from '../public/capabilities.mjs'

const history='taskTimings.v1'
const local=model=>['ollama','llama','directml','disk','transformers'].includes(model?.provider)
const name=model=>model?.model||model?.gguf?.split(/[\\/]/).at(-1)||''
function signature(model,role) {
  return createHash('sha256').update(JSON.stringify([role,model.provider,name(model),model.gguf,model.device,
    model.folderId,model.engineId,model.context,model.url])).digest('hex').slice(0,24)
}
const bucket=size=>size<140?0:size<700?1:size<3000?2:3

// Keep coarse lengths and timings, never filenames, prompts, model replies or credentials.
export function taskTimer(store,model,role,length) {
  if (!local(model) || !name(model)) return
  const key=signature(model,role),start=performance.now()
  return ()=>{
    const elapsed=Math.round(performance.now()-start)
    if (elapsed<100 || elapsed>24*3600000) return
    const entries=store.get(history)||[]
    store.set(history,[...entries.slice(-119),{key,size:bucket(length),elapsed}])
  }
}

function timeRange(store,model,role,length) {
  const size=bucket(length)
  const key=signature(model,role)
  const rows=(store.get(history)||[]).filter(r=>r.key===key && r.elapsed>0)
  const same=rows.filter(r=>r.size===size)
  const sample=(same.length>=3?same:rows).slice(-16).map(r=>r.elapsed/1000).sort((a,b)=>a-b)
  if (sample.length) {
    const quantile=q=>sample[Math.floor(q*(sample.length-1))]
    const margin=sample.length<3?.65:.3
    return {min:Math.max(1,Math.floor(quantile(.15)*(1-margin))),max:Math.ceil(quantile(.9)*(1+margin))+1,samples:sample.length}
  }
  // An explicit planning range, not a measured throughput. Do not equate
  // MoE total parameter count with active parameters or claim a precise ETA.
  const parameters=(profileParameters(model)||8e9)/1e9
  const factor=Math.min(8,Math.max(.5,Math.sqrt(parameters/8)))*(model.device==='cpu'?2:1)
  const seconds=(role==='code'?100:role==='analysis'?45:30)*(1+size*.65)*factor
  return {min:Math.floor(seconds*.25),max:Math.ceil(seconds*4),samples:0}
}

export async function estimateTask(store,input) {
  const project=store.project(input.project)
  const config=store.projectConfig(project.id)
  const text=string(input.text,'Задача',64000)
  const attachments=Array.isArray(input.attachments)?input.attachments.slice(0,6).filter(x=>typeof x==='string'):[]
  const create=input.create===true || creationRequest(text)
  const role=taskRole({text,create,attachments,fixing:config.taskMode==='fix'})
  const model=profileFor(config,role)
  const models=[name(model)]
  if (role==='code' && config.routing.enabled && config.routing.analysis) models.push(name(config.routing.analysis))
  const disk=await statfs(project.root).catch(()=>null)
  const free=disk?Math.max(0,disk.bavail*disk.bsize):null
  const size=role==='code'?256*1024:64*1024
  return {role,models:[...new Set(models.filter(Boolean))],free,
    textBudget:size,range:name(model) && local(model)?timeRange(store,model,role,text.length):null}
}
