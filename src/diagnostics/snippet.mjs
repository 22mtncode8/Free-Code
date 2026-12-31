import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { readSmall } from '../paths.mjs'
import { check } from '../validate.mjs'

const file='free-code.tests.json'
const invalid='Проверьте free-code.tests.json'
const worker=fileURLToPath(new URL('./snippet-worker.mjs',import.meta.url))

async function readSuite(ctx) {
  let bytes
  try { bytes=await readSmall(await ctx.input(file),1024*1024) }
  catch(e) { if(e.code==='ENOENT') return null; throw e }
  let suite
  try { suite=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')) }
  catch { throw Error(invalid) }
  const {name,cases}=suite || {}
  check(typeof name==='string' && /^[a-zA-Z_$][a-zA-Z0-9_$]{0,119}$/.test(name) &&
    Array.isArray(cases) && cases.length>0 && cases.length<=500 &&
    cases.every(c=>Array.isArray(c?.args) && Object.hasOwn(c,'expected')!==Object.hasOwn(c,'throws') &&
      (!Object.hasOwn(c,'throws') || /^[A-Za-z]+Error$|^Error$/.test(c.throws) && typeof c.throws==='string')),invalid)
  return {name,cases,hash:createHash('sha256').update(bytes).digest('hex')}
}

export async function inspectSnippet(ctx,question) {
  const suite=await readSuite(ctx)
  if (!suite || !question.split(/[^A-Za-z0-9_$]+/).includes(suite.name)) return null
  return {kind:'test',runner:'javascript',name:suite.name,label:file+' · '+suite.name,
    total:suite.cases.length,hash:suite.hash,permissions:['read','shell']}
}

// Approval is required just as for project tests. The interpreter is a separate
// resource-limited Node process. Never evaluate generated source in the app.
async function evaluate(suite,source,signal) {
  signal.throwIfAborted()
  const child=spawn(process.execPath,['--permission','--no-addons','--disable-proto=throw','--disallow-code-generation-from-strings',
    '--max-old-space-size=256',worker],{
    windowsHide:true,stdio:['pipe','pipe','ignore'],env:{SystemRoot:process.env.SystemRoot},signal,timeout:45000,killSignal:'SIGKILL'
  })
  let output=''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data',data=>{
    if (output.length<1024*1024) output+=data
    else child.kill('SIGKILL')
  })
  child.stdin.on('error',()=>{})
  const done=new Promise((resolve,reject)=>{
    child.once('error',reject)
    child.once('close',resolve)
  })
  child.stdin.end(JSON.stringify({name:suite.name,source,inputs:suite.cases.map(c=>c.args)}))
  const exitCode=await done
  signal.throwIfAborted()
  if(exitCode!==0) throw Error('Не удалось запустить тесты')
  const rows=JSON.parse(output)
  check(Array.isArray(rows) && rows.length===suite.cases.length,'Не удалось запустить тесты')
  return rows
}

const short=(v,n=220)=>JSON.stringify(v).slice(0,n)
export async function runSnippet(plan,source,ctx) {
  const suite=await readSuite(ctx)
  if (!suite || suite.hash!==plan.hash) return {changed:true,ok:null,summary:'Набор проверок изменился или недоступен'}
  check(typeof source==='string' && source.length>0 && source.length<=65536,'Не удалось запустить тесты')
  const rows=await evaluate(suite,source,ctx.signal)
  const after=await readSuite(ctx)
  if (after?.hash!==plan.hash) return {changed:true,ok:null,summary:'Набор проверок изменился или недоступен'}
  const failures=[]
  for(const [i,row] of rows.entries()) {
    const test=suite.cases[i]
    if(row.unchanged && (Object.hasOwn(test,'throws')?row.error===test.throws:
      Object.hasOwn(row,'value') && isDeepStrictEqual(row.value,test.expected))) continue
    const type=row.problem || (row.unchanged===false?'mutated input':test.throws?'exception':row.error?'unexpected exception':'wrong result')
    const expected=test.throws?'throw '+test.throws:short(test.expected)
    const actual=row.problem || (row.error?'threw '+row.error:short(row.value??null))
    failures.push({i,type,line:'#'+(i+1)+' '+type+' args='+short(test.args,300)+' expected='+expected+' got='+actual})
  }
  if (failures.length===rows.length && failures[0]?.type.startsWith('SyntaxError')) {
    return {ok:false,passed:0,total:rows.length,exitCode:1,failedIds:failures.map(f=>f.i),
      summary:'0 / '+rows.length+'\n'+failures[0].type}
  }
  // Prefer one counterexample of each kind over many near-identical failures.
  const examples=[],seen=new Set()
  for (const f of failures) if (!seen.has(f.type)) {examples.push(f);seen.add(f.type)}
  for (const f of failures) if (examples.length<10 && !examples.includes(f)) examples.push(f)
  const total=rows.length,passed=total-failures.length
  return {ok:!failures.length,passed,total,exitCode:failures.length?1:0,
    failedIds:failures.map(f=>f.i),
    summary:[passed+' / '+total,...examples.map(f=>f.line)].join('\n').slice(0,3200)}
}
