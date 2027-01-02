import { spawn } from 'node:child_process'
import { check } from '../validate.mjs'

// Only the application runtime and fixed flags may reach the command line.
// --check parses stdin without executing it or resolving any imports.
export async function checkSyntax(source,type,signal) {
  signal.throwIfAborted()
  check(type==='module' || type==='commonjs','Неизвестный формат JavaScript.')
  check(source.length<=1024*1024,'Слишком большой скрипт для проверки JavaScript.')
  const child=spawn(process.execPath,[
    '--permission','--no-addons','--no-warnings','--disallow-code-generation-from-strings',
    '--max-old-space-size=96','--check','--input-type='+type
  ],{
    windowsHide:true,env:{SystemRoot:process.env.SystemRoot},stdio:['pipe','ignore','pipe'],
    signal,timeout:4000,killSignal:'SIGKILL'
  })
  let diagnostic='',writeFailed=false
  child.stderr.setEncoding('utf8')
  child.stderr.on('data',chunk=>{
    if (diagnostic.length<2048) diagnostic+=chunk.slice(0,2048-diagnostic.length)
  })
  child.stdin.on('error',()=>{ writeFailed=true })
  const closed=new Promise((resolve,reject)=>{
    child.once('error',reject)
    child.once('close',resolve)
  })
  child.stdin.end(source)
  const code=await closed
  signal.throwIfAborted()
  if (code===0 && !writeFailed) return null
  // Never expose the code frame or source-dependent error text to the model.
  const at=/^\[stdin\]:(\d+)/.exec(diagnostic)
  check(code===1 && at && !writeFailed,'Не удалось завершить синтаксическую проверку JavaScript.')
  const caret=/^\[stdin\]:\d+\r?\n[^\n]*\n([ \t]*)\^/.exec(diagnostic)
  return {line:Number(at[1]),column:caret ? caret[1].length+1 : undefined}
}
