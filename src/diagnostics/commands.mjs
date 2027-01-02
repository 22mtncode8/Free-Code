import { execFile, spawn } from 'node:child_process'
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { contains, paths, readSmall } from '../paths.mjs'
import { pythonExecutable } from './python.mjs'
import { unityEditor } from '../plugins/workbench/discovery.mjs'

const windows=process.platform==='win32'
const clean=s=>String(s).replace(/\u001b\[[\d;]*m/g,'').replace(/\r/g,'').trim()
const excerpt=s=>s.length>1500 ? s.slice(0,630)+'\n…\n'+s.slice(-860) : s

export async function npmCli(root) {
  // A bundled Node runtime may not ship npm. Never search the project for npm.cmd.
  const dirs=[path.dirname(process.execPath),...(process.env.PATH||'').split(path.delimiter)]
  if (windows && process.env.ProgramFiles) dirs.push(path.join(process.env.ProgramFiles,'nodejs'))
  for (const dir of new Set(dirs)) {
    if (!path.isAbsolute(dir) || contains(root,dir)) continue
    for (const name of ['node_modules/npm/bin/npm-cli.js',...(!windows?['npm']:[])]) {
      const file=await realpath(path.join(dir,name)).catch(()=>null)
      if (file && !contains(root,file) && path.basename(file)==='npm-cli.js' && (await stat(file)).isFile()) return file
    }
  }
  throw Error('Для npm-скриптов нужен Node.js с npm в PATH. Встроенный Node.js поддерживает node --test.')
}

export function stop(child) {
  if (!child.pid || child.exitCode!==null || child.signalCode) return
  if (windows) {
    const taskkill=path.join(process.env.SystemRoot,'System32','taskkill.exe')
    return new Promise(resolve=>execFile(taskkill,['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:5000},()=>{
      if (child.exitCode===null && !child.signalCode) child.kill()
      resolve()
    }))
  } else {
    try { process.kill(-child.pid,'SIGKILL') } catch { child.kill('SIGKILL') }
  }
}

export function processEnvironment() {
  const env={CI:'true',NO_COLOR:'1',npm_config_audit:'false',npm_config_fund:'false',npm_config_update_notifier:'false'}
  for (const [k,v] of Object.entries(process.env)) {
    if (/^(pathext|systemroot|windir|comspec|temp|tmp|tmpdir|home|userprofile|appdata|localappdata|lang|programfiles(\(x86\))?|programdata|systemdrive|username|user)$/i.test(k)) env[k]=v
  }
  env.PATH=[path.dirname(process.execPath),process.env.PATH].join(path.delimiter)
  return env
}

async function execute(command,args,ctx,timeout,python=false) {
  ctx.signal.throwIfAborted()
  const env=processEnvironment()
  if (python) {
    env.PYTHONUTF8='1'
    env.PYTHONPATH=ctx.root
  }
  const child=spawn(command,args,{cwd:ctx.root,env,windowsHide:true,detached:!windows,stdio:['ignore','pipe','pipe']})
  let output='',firstFailure='',carry=''
  for (const stream of [child.stdout,child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data',chunk=>{
      // Keep the first failure even when many successful cases follow it.
      if (!firstFailure) {
        const sample=carry+chunk
        const at=sample.search(/^(?:[ \t]*not ok \d+|✖ |FAIL[: ]|ERROR[: ]|Traceback \(|AssertionError\b)/m)
        if (at>=0) firstFailure=sample.slice(at,at+1300)
        carry=sample.slice(-150)
      } else if (firstFailure.length<1300) firstFailure+=chunk.slice(0,1300-firstFailure.length)
      output+=chunk
      if (output.length>32000) output=output.slice(0,12000)+'\n…\n'+output.slice(-19990)
    })
  }
  const time=AbortSignal.timeout(timeout)
  const signal=AbortSignal.any([ctx.signal,time])
  let drain
  const abort=()=>stop(child)
  signal.addEventListener('abort',abort,{once:true})
  try {
    const exitCode=await new Promise((resolve,reject)=>{
      child.once('error',reject)
      // Some test runners leave a helper with inherited pipes alive after their own exit.
      child.once('exit',()=>{
        drain=setTimeout(()=>{
          child.stdout.destroy()
          child.stderr.destroy()
        },1000)
      })
      child.once('close',resolve)
    })
    ctx.signal.throwIfAborted()
    return {exitCode,output:clean(output.replaceAll(ctx.root,'.')),timeout:time.aborted,
      firstFailure:clean(firstFailure.replaceAll(ctx.root,'.'))}
  } finally {
    clearTimeout(drain)
    signal.removeEventListener('abort',abort)
  }
}

function counts(output,plan) {
  // Count completed assertions reported by the framework, excluding skipped,
  // cancelled and todo cases. Do not invent counts for custom scripts.
  if (plan.runner==='python') {
    if (plan.args[2]==='pytest') {
      const row=output.split('\n').reverse().find(line=>/\d+ (?:failed|passed|skipped|errors?|xfailed|xpassed|deselected|warnings?).* in \d/i.test(line))
      if (!row) return
      const passed=Number(/(\d+) passed\b/.exec(row)?.[1]||0)
      const failed=Number(/(\d+) failed\b/.exec(row)?.[1]||0)+Number(/(\d+) errors?\b/.exec(row)?.[1]||0)
      return {passed,total:passed+failed}
    }
    if (!plan.args.includes('unittest')) return
    const ran=/^Ran (\d+) tests? in /m.exec(output)
    const result=/^(?:OK|FAILED|NO TESTS RAN)(?: \((.*)\))?$/m.exec(output)
    if (!ran || !result) return
    const summary=result[1]||''
    const total=Number(ran[1])-Number(/skipped=(\d+)/.exec(summary)?.[1]||0)
    const passed=total-Number(/failures=(\d+)/.exec(summary)?.[1]||0)-Number(/errors=(\d+)/.exec(summary)?.[1]||0)
    if (passed<0 || /expected failures|unexpected successes/.test(summary)) return
    return {passed,total}
  }
  const stat=name=>Number([...output.matchAll(new RegExp('^(?:#|ℹ) +'+name+' +(\\d+) *$','gm'))].at(-1)?.[1])
  const passed=stat('pass'),failed=stat('fail'),tests=stat('tests')
  if (Number.isSafeInteger(tests) && passed+failed<=tests) return {passed,total:passed+failed}
}

export function scriptResult(plan,{exitCode,output,timeout,firstFailure}) {
  if (plan.kind==='build') {
    const status=timeout ? 'Превышено время ожидания (90 с)' : 'Код выхода '+(exitCode??'не получен')
    return {ok:!timeout && exitCode===0,exitCode,summary:plan.label+'. '+status+'\n'+excerpt(output)}
  }
  const values=counts(output,plan)
  const noTests=values ? values.total===0 :
    /^(?:#|ℹ)?[ \t]*(?:(?:pass|tests)\s+0\b|no tests (?:found|collected|ran)|0 passing\b)/im.test(output)
  const pytest=plan.runner==='python' && plan.args[2]==='pytest'
  const missing=pytest && /No module named ['"]?pytest\b/.test(output)
  const failed=values && values.passed<values.total
  let ok=true
  if (timeout || failed) ok=false
  else if (missing || (plan.runner==='python' && exitCode===5 && (pytest || noTests)) || exitCode===null) ok=null
  else if (exitCode!==0) ok=false
  else if (noTests || (plan.runner==='node' && !values)) ok=null
  else if (plan.runner==='npm' && plan.kind==='test' && !values &&
    /^\s*(?:echo\b[^&|;]*$|true\s*$|node\s+--test\s*$)/i.test(plan.commands?.test||'')) ok=null
  else if (plan.runner==='python' && plan.args.includes('-m') && !values && !/^OK\b/m.test(output)) ok=null
  const status=timeout ? 'Превышено время ожидания (90 с)' :
    missing ? 'Не найден pytest.' : ok===null ? 'Выполнение тестов не подтверждено.' : ''
  const code='Код выхода '+(exitCode??'не получен')
  const diagnostic=ok===false && firstFailure && output.length>1500
    ? firstFailure+'\n…\n'+output.slice(-430) : excerpt(output)
  return {ok,exitCode,...values,summary:plan.label+'. '+code+(status?' · '+status:'')+'\n'+diagnostic}
}

export async function runScript(plan,ctx) {
  const python=plan.runner==='python'
  const command=python ? await pythonExecutable(ctx.root) : process.execPath
  if (!command) return {ok:null,summary:'Не найден Python в PATH. Проверка не запускалась.'}
  const args=python ? plan.args : plan.runner==='node' ? ['--test','--test-reporter=tap'] :
    [await npmCli(ctx.root),...(plan.kind==='test'?['test']:['run',plan.kind])]
  return scriptResult(plan,await execute(command,args,ctx,90000,python))
}

function attr(tag,name) {
  return new RegExp('\\b'+name+'=["\\x27]([^"\\x27]*)["\\x27]','i').exec(tag)?.[1]
}

export function unityReport(xml,exitCode,log='') {
  const tag=/<test-run\b[^>]*>/i.exec(xml)?.[0]
  if (!tag || !/<\/test-run>/i.test(xml)) {
    const compile=/error CS\d+|compilation failed|scripts have compiler errors/i.test(log)
    return {ok:compile?false:null,summary:'Unity не вернула полный отчёт PlayMode. Код выхода '+exitCode+'. '+excerpt(log)}
  }
  const passed=Number(attr(tag,'passed')), failed=Number(attr(tag,'failed'))
  const status=attr(tag,'result')
  const ok=failed>0 || status==='Failed' ? false : passed>0 && failed===0 && status==='Passed' && exitCode===0 ? true : null
  const failedTest=/<test-case\b[^>]*\bresult=["']Failed["'][^>]*>/i.exec(xml)
  const detail=failedTest?xml.slice(failedTest.index,failedTest.index+12000):''
  const message=(/<message>([\s\S]*?)<\/message>/.exec(detail)?.[1]||'').replace(/<!\[CDATA\[|\]\]>/g,'')
  const counts='Пройдено '+(passed||0)+', ошибок '+(failed||0)+'.'
  const context=failedTest ? (attr(failedTest[0],'fullname')||attr(failedTest[0],'name')||'')+' '+message : ''
  return {ok,summary:'Unity PlayMode. '+counts+(ok===null?' Успешный запуск не подтверждён.':'')+' '+excerpt(clean(context))}
}

export async function runUnity(plan,ctx) {
  const editor=await unityEditor(ctx.settings.unityPath,plan.version)
  if (!editor) return {ok:null,summary:'Не найден Unity Editor '+plan.version+'. Установите эту версию через Unity Hub. Плейтест не запускался.'}
  const dir=await mkdtemp(path.join(os.tmpdir(),'free-code-playmode-'))
  try {
    const args=['-batchmode','-forgetProjectPath','-projectPath',ctx.root,'-runTests','-testPlatform','PlayMode',
      '-testResults',path.join(dir,'playmode.xml'),'-logFile','-']
    const result=await execute(editor,args,ctx,180000)
    if (result.timeout) return {ok:null,summary:'Unity PlayMode не завершился за 180 с. '+excerpt(result.output)}
    const report=await paths(dir).input('playmode.xml').then(p=>readSmall(p,4*1024**2)).catch(()=>null)
    return unityReport(report?.toString('utf8')||'',result.exitCode,result.output)
  } finally { await rm(dir,{recursive:true,force:true,maxRetries:3}) }
}
