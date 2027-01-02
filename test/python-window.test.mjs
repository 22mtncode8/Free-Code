import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import child, { execFile, spawn } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { PythonWindows } from '../src/studio/python-window.mjs'
import { paths } from '../src/paths.mjs'

const windows={skip:process.platform!=='win32'}
const request={path:'chess/game.py'}

// Use real project path validation and SHA checks. No process or window is
// launched. The fake interpreter and script contain inert, non-executable data.
async function fixture(t,{hold=false,reply='ready',spawnError=false}={}) {
  const home=await realpath(await mkdtemp(path.join(tmpdir(),'fc-window-')))
  const root=path.join(home,'project')
  const script=path.join(root,request.path),binary=path.join(home,'python.exe')
  await mkdir(path.dirname(script),{recursive:true})
  await writeFile(script,'# initial')
  await writeFile(binary,'fixture')
  const controller=new AbortController()
  const ctx={root,projectId:'one',signal:controller.signal,...paths(root)}
  const app=new PythonWindows()
  const processes=[],kills=[],probes=[]
  const waiter=Promise.withResolvers()
  const original=process.env.PATH
  const simulate=t.mock.method(child,'spawn',(program,args,options)=>{
    const proc=Object.assign(new EventEmitter(),{pid:31010+processes.length,exitCode:null,signalCode:null,
      exit(code){this.exitCode=code;this.emit('exit',code);this.emit('close',code)}})
    processes.push({program,args,options,proc})
    queueMicrotask(()=>spawnError?proc.emit('error',Error('fake spawn failure')):proc.emit('spawn'))
    return proc
  })
  const command=t.mock.method(child,'execFile',(program,args,options,done)=>{
    if(path.basename(program).toLowerCase()==='taskkill.exe') {
      kills.push(args)
      processes.find(p=>p.proc.pid===Number(args[1])).proc.exit(1)
      done(null,'','')
      return
    }
    probes.push({program,args,options})
    waiter.resolve()
    if(hold) options.signal.addEventListener('abort',()=>done(Error('cancelled'),'',''),{once:true})
    else queueMicrotask(()=>done(null,reply,''))
  })
  t.after(async()=>{
    try { await app.close() }
    finally {
      if(original===undefined) delete process.env.PATH
      else process.env.PATH=original
      simulate.mock.restore()
      command.mock.restore()
      syncBuiltinESMExports()
      await rm(home,{recursive:true,force:true})
    }
  })
  syncBuiltinESMExports()
  assert.equal(spawn,simulate)
  assert.equal(execFile,command)
  process.env.PATH=home
  return {app,ctx,script,binary,controller,processes,kills,probes,probing:waiter.promise}
}

test('only an exact project .py path is accepted and changes require a fresh approval',windows,async t=>{
  const {app,ctx,script,binary,processes}=await fixture(t)
  for(const item of [{path:script},{path:'../other.py'},{path:'game.js'},{...request,args:['-c']},
    {...request,command:'alternate'},{...request,cwd:'elsewhere'},{...request,interpreter:binary}]) {
    await assert.rejects(app.plan(ctx,item))
  }
  await assert.rejects(app.plan(ctx,{path:'missing.py'}),{message:'Файл программы или интерпретатор Python недоступен.'})
  const plan=await app.plan(ctx,request)
  assert.equal(plan.binary.file,binary)
  assert.equal(plan.cwd,ctx.root)
  assert.deepEqual(plan.args,['-B','-u','-X','utf8',script])
  await assert.rejects(app.start(ctx,{...plan,args:['-c','bad']},()=>{}),/изменился/)
  await writeFile(script,'# new')
  await assert.rejects(app.start(ctx,plan,()=>{}),/изменился/)
  const newer=await app.plan(ctx,request)
  await writeFile(binary,'modified binary')
  await assert.rejects(app.start(ctx,newer,()=>{}),/изменился/)
  assert.equal(processes.length,0)
  assert.equal(app.active,false)
})

test('the verified window belongs to the project beyond the assistant turn and is never replaced',windows,async t=>{
  const {app,ctx,binary,processes,probes,kills,controller}=await fixture(t)
  const plan=await app.plan(ctx,request)
  const started=app.start(ctx,plan,()=>{})
  await assert.rejects(app.start(ctx,plan,()=>{}),/уже запущено/)
  const result=await started
  assert.deepEqual(result,{...request,started:true,windowVerified:true})
  controller.abort()
  assert.deepEqual(app.status('one'),result)
  assert.equal(app.active,true)
  assert.equal(kills.length,0)
  assert.equal(processes.length,1)
  const [{program,args,options,proc}]=processes
  assert.equal(program,binary)
  assert.deepEqual(args,plan.args)
  assert.equal(options.shell,false)
  assert.equal(options.detached,false)
  assert.equal(options.signal,undefined)
  assert.equal(options.cwd,ctx.root)
  assert.equal(probes.length,1)
  const [probe]=probes
  assert.equal(probe.options.env.FREE_CODE_WINDOW_PID,String(proc.pid))
  assert.equal(probe.options.shell,false)
  assert.match(probe.args.at(-1),/GetProcessById/)
  assert.match(probe.args.at(-1),/\$previous -eq \$handle/)
  assert.match(probe.args.at(-1),/\.Responding/)
  assert.doesNotMatch(probe.args.at(-1),/Get-Process|MainWindowTitle|game\.py/i)
  assert.equal(await app.stop('other'),false)
  assert.equal(await app.stop('one'),true)
  assert.deepEqual(kills,[['/PID',String(proc.pid),'/T','/F']])
  assert.equal(await app.stop('one'),false)
  assert.equal(app.status('one'),null)
  assert.equal(app.active,false)
})

test('startup cancellation stops only the pending process and clears the project slot',windows,async t=>{
  const {app,ctx,controller,kills,probing}=await fixture(t,{hold:true})
  const result=app.start(ctx,await app.plan(ctx,request),()=>{})
  await probing
  assert.deepEqual(app.status('one'),{...request,started:true,windowVerified:false})
  controller.abort()
  await assert.rejects(result,{name:'AbortError'})
  assert.equal(kills.length,1)
  assert.equal(app.active,false)
})

test('early clean exit never verifies a window',windows,async t=>{
  const {app,ctx,processes,probing,kills}=await fixture(t,{hold:true})
  const result=app.start(ctx,await app.plan(ctx,request),()=>{})
  await probing
  processes[0].proc.exit(0)
  await assert.rejects(result,/завершился/)
  assert.equal(app.active,false)
  assert.equal(kills.length,0)
})

test('a project stop during verification cannot return a late success or kill the process twice',windows,async t=>{
  const {app,ctx,kills,probing}=await fixture(t,{hold:true})
  const result=app.start(ctx,await app.plan(ctx,request),()=>{})
  await probing
  await Promise.all([assert.rejects(result,{name:'AbortError'}),app.stop('one'),app.close()])
  assert.equal(kills.length,1)
  assert.equal(app.active,false)
})

test('a process without a verified window is stopped and reported as incomplete',windows,async t=>{
  const {app,ctx,kills}=await fixture(t,{reply:'unverified'})
  await assert.rejects(app.start(ctx,await app.plan(ctx,request),()=>{}),/подтвердить/)
  assert.equal(kills.length,1)
  assert.equal(app.active,false)
})

test('a spawn error cannot leave a phantom window or leak the executable path',windows,async t=>{
  const {app,ctx,probes}=await fixture(t,{spawnError:true})
  await assert.rejects(app.start(ctx,await app.plan(ctx,request),()=>{}),/Не удалось запустить Python/)
  assert.equal(probes.length,0)
  assert.equal(app.active,false)
})

test('permissions are rechecked before launch and after readiness',windows,async t=>{
  const {app,ctx,processes,kills}=await fixture(t)
  const plan=await app.plan(ctx,request)
  let allowed=false
  const access=()=>{if(!allowed)throw Error('denied')}
  await assert.rejects(app.start(ctx,plan,access),/denied/)
  assert.equal(processes.length,0)
  allowed=true
  await app.start(ctx,plan,access)
  allowed=false
  for(let i=0;i<30 && app.active;i++) await delay(100)
  assert.equal(kills.length,1)
  assert.equal(app.active,false)
})

test('closing the app reaps all remaining jobs and refuses future starts',windows,async t=>{
  const {app,ctx,processes,kills}=await fixture(t)
  const plan=await app.plan(ctx,request)
  for(const projectId of ['one','two','three']) await app.start({...ctx,projectId},plan,()=>{})
  processes[0].proc.exit(0)
  assert.equal(app.status('one'),null)
  await app.close()
  assert.equal(kills.length,2)
  assert.equal(app.active,false)
  await assert.rejects(app.start(ctx,plan,()=>{}),/закрывается/)
  assert.equal(processes.length,3)
})

test('window startup is unavailable outside Windows',{skip:process.platform==='win32'},async()=>{
  await assert.rejects(new PythonWindows().plan({},request),/Windows/)
})
