// Started only by the approved snippet runner. No modules, expected answers,
// callbacks, or host objects are passed to the per-case JavaScript context.
import vm from 'node:vm'
import { isMainThread } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

async function run(){
  process.stdin.setEncoding('utf8')
  let input=''
  for await (const chunk of process.stdin) input+=chunk
  const {name,source,inputs}=JSON.parse(input)
  let program
  try {
    program=new vm.Script("'use strict';\n"+
      '((fn,raw)=>{if(typeof fn!=="function")return JSON.stringify({problem:"missing function"});'+
      'const args=JSON.parse(raw), prior=JSON.stringify(args); let outcome;'+
      'try { const value=fn(...args); outcome={value} }'+
      'catch(error) { outcome={error:String(error?.name || "Error")} }'+
      'const json=(_,value)=>{ if(typeof value==="number"&&!Number.isFinite(value)||value instanceof Promise||'+
      '["function","bigint","undefined","symbol"].includes(typeof value)) throw Error();return value };'+
      'try { outcome.unchanged=JSON.stringify(args,json)===prior; return JSON.stringify(outcome,json) }'+
      'catch { return JSON.stringify({problem:"not a JSON result"}) }'+
      '})((()=>{\n'+source+'\n;return typeof '+name+'==="function"?'+name+':null})(),input)',
      {filename:'answer.js'})
  } catch (error) {
    // The strict-mode directive and wrapper precede the submitted source.
    const line=Number(/^answer\.js:(\d+)/.exec(error.stack)?.[1])-2
    const location=line>0?' at line '+Math.min(line,source.split('\n').length):''
    const problem='SyntaxError'+location+': '+String(error.message).slice(0,160)
    return inputs.map(()=>({problem}))
  }
  const rows=[]
  let bytes=0
  for(const args of inputs) {
    const realm=vm.createContext(vm.constants.DONT_CONTEXTIFY,{codeGeneration:{strings:false,wasm:false},microtaskMode:'afterEvaluate'})
    Object.defineProperty(realm,'input',{value:JSON.stringify(args)})
    try {
      const result=program.runInContext(realm,{timeout:55})
      if(typeof result!=='string' || (bytes+=Buffer.byteLength(result))>900000) rows.push({problem:'result too large'})
      else rows.push(JSON.parse(result))
    } catch { rows.push({problem:'timeout or runtime error'}) }
  }
  return rows
}
if(isMainThread && process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.stdout.write(JSON.stringify(await run()))
}
