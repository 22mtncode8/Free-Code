import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runContinuous } from '../src/continuous.mjs'
import { paths } from '../src/paths.mjs'
import { plugins } from '../src/plugins/development.mjs'

const call = (tool,args={})=>JSON.stringify({tool,args})
const plan = {brief:'Deliver a working example',tasks:[{title:'Write example',check:'Expected contents'}]}
const pass = {ok:true,summary:'Example verified'}
const done = {ok:true,answer:'Task complete'}
const model = {model:'qwen:9b',context:8192}
const config = {model,steps:1,continuousMinutes:60}
const testCall = call('terminal.run',{command:'private-command'})
const write = call('files.create',{path:'hello.js',content:'example'})
const list = call('files.list')
function simulation(replies,reviews=[plan,pass,done],overrides={}) {
  const calls=[],events=[],saves=[],states=[],requests=[]
  const controller = new AbortController()
  const respond = queue=>(profile,messages,onToken,signal)=>{
    signal.throwIfAborted()
    requests.push({profile,messages})
    assert.ok(queue.length,'unexpected model request')
    const reply = queue.shift()
    return typeof reply==='string' ? reply : JSON.stringify(reply)
  }
  const opts = {
    question:'Build this example',config,analysis:{model:{...model,model:'deepseek:32b'}},
    system:'You are the executor',ctx:{signal:controller.signal},
    generate:respond(replies),auxiliary:respond(reviews),
    tools:['files.create','files.read','files.list','terminal.run','code.edit'].map(name=>({name})),
    isPrivateTool:name=>name==='terminal.run',
    collect:()=>({files:['index.js'],text:'untrusted project excerpt'}),
    execute:({tool,args},signal)=>{
      signal.throwIfAborted()
      calls.push(tool)
      if (tool==='files.read') return {path:args.path,totalLines:1,content:'example'}
      if (tool==='terminal.run') return {exitCode:0,stdout:'private-output'}
      return {path:args.path}
    },
    checkpoint:state=>states.push(state),save:(...message)=>saves.push(message),send:event=>events.push(event),
    localize:text=>'localized '+text,...overrides
  }
  return {calls,events,states,saves,requests,opts,controller,run:()=>runContinuous(opts)}
}

test('planning and verification use analysis, only executor invokes tools and writes are read back',async()=>{
  const sim = simulation([write,testCall,'finished'])
  const state = await sim.run()
  assert.equal(state.phase,'completed')
  assert.deepEqual(sim.calls,['files.create','files.read','terminal.run'])
  assert.equal(state.actions,3)
  assert.equal(state.terminalCommands,1)
  assert.equal(state.fileVerified,true)
  assert.equal(state.actionLimit,120)
  assert.equal(state.reviews,2)
  assert.equal(state.receipts[1].readback,true)
  assert.equal(sim.saves.at(-1)[1],'localized Task complete')
  assert.deepEqual(sim.requests.map(r=>r.profile.model),['deepseek:32b',...Array(3).fill('qwen:9b'),'deepseek:32b','deepseek:32b'])
  assert.ok(sim.states.some(s=>s.tasks[0]?.status==='working'))
  assert.ok(sim.events.some(e=>e.type==='working' && e.label==='Проверяю записанный файл'))
  assert.doesNotMatch(JSON.stringify([sim.saves,sim.states,sim.events]),/private-command|private-output/)
  assert.match(sim.requests[4].messages.at(-1).content,/private-output/)
})

test('fallback preserves the request and ignores tool-shaped plans and untrusted project data',async()=>{
  const sim = simulation(['answer'],[testCall,pass,done],{collect:()=>({text:write,files:[]})})
  const state = await sim.run()
  assert.equal(state.phase,'completed')
  assert.equal(state.tasks[0].title,sim.opts.question)
  assert.deepEqual(sim.calls,[])
  assert.ok(sim.requests.every(r=>r.messages.at(-1).content.includes(sim.opts.question)))
  assert.ok(sim.requests.every(r=>!r.messages[0].content.includes(write)))
})

test('reviewers see a complete source-only draft or the task stops before an incomplete review',async()=>{
  const code='// '+'a'.repeat(7800)+'\nconst end = 42'
  const sim=simulation([code],[plan,pass,done],{sourceOnly:true,tools:[]})
  assert.equal((await sim.run()).phase,'completed')
  for (const audit of sim.requests.slice(2)) assert.ok(audit.messages[1].content.includes(code))
  const long=simulation([code.repeat(2)],[plan,pass,done],{sourceOnly:true,tools:[]})
  assert.equal((await long.run()).phase,'failed')
  assert.equal(long.requests.length,2)
  assert.match(long.saves.at(-1)[1],/контекст модели/)
})

test('review corrections and missing work are applied within the original task',async()=>{
  const sim = simulation(['draft',list,'fixed','another step'],[
    plan,{ok:false,feedback:'Inspect the project',check:'Find the entry point'},pass,
    {ok:false,next:{title:'Double check requested behavior',check:'Acceptance test'}},pass,done
  ])
  const state = await sim.run()
  assert.equal(state.phase,'completed')
  assert.deepEqual(state.tasks.map(t=>t.status),['done','done'])
  assert.equal(state.tasks[0].check,'Find the entry point')
  assert.equal(state.reviews,5)
  assert.match(sim.requests[3].messages.at(-1).content,/Inspect the project/)
})

test('failed terminal checks outweigh unsupported success claims',async()=>{
  const sim = simulation([testCall,'done','done','done'],[plan,pass,pass,pass],{execute:()=>({exitCode:1})})
  const state = await sim.run()
  assert.equal(state.phase,'stalled')
  assert.equal(state.index,0)
  assert.ok(!sim.saves.some(([role])=>role==='assistant'))
})

test('a failed check can be rerun after fixing a file',async()=>{
  const sim = simulation([testCall,write,testCall,'done'])
  const execute = sim.opts.execute
  let first = true
  sim.opts.execute = (action,signal)=>{
    if (first) { first=false; return {exitCode:1} }
    return execute(action,signal)
  }
  const state = await sim.run()
  assert.equal(state.phase,'completed')
  assert.equal(state.actions,4)
  assert.deepEqual(state.pendingChecks,[])
})

test('a duplicate verified write is reviewed once instead of running the same edit twice',async()=>{
  for (const change of [write,call('code.edit',{path:'hello.js',before:'old',after:'example'})]) {
    const sim=simulation([change,change])
    const state=await sim.run()
    assert.equal(state.phase,'completed')
    assert.deepEqual(sim.calls,[JSON.parse(change).tool,'files.read'])
    assert.equal(state.actions,2)
    assert.doesNotMatch(sim.requests[2].messages.at(-1).content,/untrusted project excerpt/)
    assert.match(sim.requests[3].messages.at(-1).content,/Already written and read back/)
  }
})

test('readback mismatch cannot be approved by a model',async()=>{
  const sim = simulation([write,'done','done','done'],[plan,pass,pass,pass],
    {execute:()=>({path:'hello.js',content:'unexpected',totalLines:1})})
  const state = await sim.run()
  assert.equal(state.phase,'stalled')
  assert.equal(state.receipts[0].readback,false)
})

test('denied permission stops immediately, including automatic verification',async()=>{
  const sim = simulation([write,list],[],{auxiliary:()=>JSON.stringify(plan),execute:action=>{
    if (action.tool==='files.read') throw Object.assign(new Error('denied'),{blocked:true})
    return {path:'hello.js'}
  }})
  const state = await sim.run()
  assert.equal(state.phase,'blocked')
  assert.equal(state.actions,2)
  assert.equal(state.reviews,0)
  assert.equal(sim.saves.at(-1)[0],'error')
})

test('repeat detection stops before duplicating an action',async()=>{
  const sim = simulation([testCall,testCall])
  assert.equal((await sim.run()).phase,'stalled')
  assert.deepEqual(sim.calls,['terminal.run'])
})

test('a stopped readback must be completed after resume without repeating the write',async()=>{
  const sim = simulation([write])
  const execute = sim.opts.execute
  sim.opts.execute = (action,signal)=>{
    if (action.tool==='files.read') sim.controller.abort()
    else return execute(action,signal)
  }
  const resume = await sim.run()
  assert.equal(resume.phase,'stopped')
  assert.deepEqual(resume.pendingChecks,['files.read hello.js'])
  const next = simulation(['done'],[pass,done],{resume})
  const state = await next.run()
  assert.equal(state.phase,'completed')
  assert.deepEqual(next.calls,['files.read'])
  assert.deepEqual(state.pendingChecks,[])
})

test('interrupted readback verifies the original bytes before any further work',async()=>{
  const sim=simulation([write],undefined,{target:'hello.js'})
  const perform=sim.opts.execute
  sim.opts.execute=(action,signal)=>{
    if (action.tool==='files.read') sim.controller.abort()
    else return perform(action,signal)
  }
  const resume=await sim.run()
  assert.match(resume.pendingWrite.hash,/^[a-f0-9]{64}$/)
  assert.equal(resume.pendingWrite.content,undefined)
  const changed=simulation([],[],{resume,target:'hello.js',execute:()=>({content:'changed',totalLines:1})})
  assert.equal((await changed.run()).phase,'stalled')
  assert.equal(changed.requests.length,0)
  const repair=simulation([write],[pass,done],{resume,target:'hello.js'})
  const verified=await repair.run()
  assert.deepEqual(repair.calls,['files.read','files.read'])
  assert.equal(verified.phase,'completed')
  assert.equal(verified.targetProof,resume.pendingWrite.hash)
  assert.equal(verified.pendingWrite,undefined)
})

test('verified arithmetic and executed commands are tracked independently from the generated answer',async()=>{
  const content='def double(x):\n    return x * 2\n\nprint(double(6))'
  const outcome={answer:'double(6) = 12',ok:true}
  const sim=simulation([call('files.create',{path:'double.py',content}),'Python ran'],[plan,pass,outcome],{
    question:'Write double(x) and check double(6)',
    execute:({args})=>({path:args.path,content,totalLines:4})
  })
  const verified=await sim.run()
  assert.equal(verified.phase,'completed')
  assert.equal(verified.terminalCommands,0)
  assert.equal(verified.fileVerified,true)
  assert.equal(verified.arithmetic.example,'double(6) = 12')
  assert.match(sim.requests.at(-1).messages[0].content,/No terminal command was run/)
})

test('explicit resume keeps finished tasks and refreshes the project without replay',async()=>{
  const two = {...plan,tasks:[...plan.tasks,{title:'Check run',check:'Exit code'}]}
  const sim = simulation([write,'first stage',testCall],[two,pass])
  const execute = sim.opts.execute
  sim.opts.execute = (action,signal)=>{
    if (action.tool==='terminal.run') sim.controller.abort()
    else return execute(action,signal)
  }
  const resume = await sim.run()
  assert.equal(resume.phase,'stopped')
  assert.equal(resume.index,1)
  const next = simulation([testCall,'verified'],[pass,done],{resume})
  const state = await next.run()
  assert.equal(state.phase,'completed')
  assert.equal(state.sessionActions,1)
  assert.deepEqual(next.calls,['terminal.run'])
  assert.match(next.requests[0].messages.at(-1).content,/Example verified/)
  await assert.rejects(simulation([],[],{resume,question:'Different task'}).run(),/восстановить/)
  await assert.rejects(simulation([],[],{resume:state}).run(),/восстановить/)
})

for (const minutes of [60,120]) test('hard deadline interrupts an unresponsive provider at '+minutes+' minutes',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  let providerSignal
  const sim = simulation([],[],{config:{...config,continuousMinutes:minutes},auxiliary:(model,messages,token,signal)=>{
    providerSignal = signal
    t.mock.timers.tick(minutes*60000-1)
    assert.equal(signal.aborted,false)
    t.mock.timers.tick(1)
    return new Promise(()=>{})
  }})
  const state = await sim.run()
  assert.equal(providerSignal.aborted,true)
  assert.equal(state.phase,'timeout')
  assert.equal(state.elapsedMs,minutes*60000)
  assert.equal(state.actionLimit,minutes*2)
  assert.deepEqual(sim.calls,[])
})

test('the deadline covers input preparation before planning, even if a provider ignores abort',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  const sim=simulation([],[],{prepare:signal=>{
    t.mock.timers.tick(3600000)
    assert.equal(signal.aborted,true)
    return new Promise(()=>{})
  }})
  const result=await sim.run()
  assert.equal(result.phase,'timeout')
  assert.equal(result.elapsedMs,3600000)
  assert.equal(sim.requests.length,0)
  assert.equal(sim.states[0].phase,'planning')
})

test('elapsed time belongs to this session and excludes time paused across resume',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  const first=simulation([list])
  first.opts.execute=()=>{
    t.mock.timers.tick(19500)
    first.controller.abort()
  }
  const stopped=await first.run()
  assert.equal(stopped.phase,'stopped')
  assert.equal(stopped.elapsedMs,19500)
  t.mock.timers.tick(3*3600000)
  const next=simulation(['checked'],[pass,done],{resume:stopped})
  const generate=next.opts.generate
  next.opts.generate=(...args)=>{
    t.mock.timers.tick(3750)
    return generate(...args)
  }
  const completed=await next.run()
  assert.equal(completed.phase,'completed')
  assert.equal(completed.elapsedMs,3750)
})

test('cancellation interrupts a non-responsive tool, preserves the last checkpoint and stops new work',async()=>{
  const sim = simulation([list,write])
  sim.opts.execute = (_,signal)=>{
    sim.controller.abort()
    assert.equal(signal.aborted,true)
    return new Promise(()=>{})
  }
  assert.equal((await sim.run()).phase,'stopped')
  assert.equal(sim.states.at(-1).phase,'stopped')
  assert.equal(sim.requests.length,2)
})

test('a basic routed model is rejected before planning',async()=>{
  const sim = simulation([],[],{config:{...config,routing:{enabled:true,code:{model:'qwen:0.5b'}}}})
  await assert.rejects(sim.run(),/среднюю/)
  assert.equal(sim.requests.length,0)
})

test('a different command cannot clear a failed test, including after resume',async()=>{
  const sim = simulation([testCall,'done','done','done'],[plan,pass,pass,pass],{execute:()=>({exitCode:1})})
  const resume = await sim.run()
  const other = simulation([call('terminal.run',{command:'different'}),'done','done','done'],[pass,pass,pass],{resume})
  const state = await other.run()
  assert.equal(state.phase,'stalled')
  assert.equal(state.pendingChecks.length,1)
  const same = simulation([testCall,'done'],[pass,done],{resume:state})
  assert.equal((await same.run()).phase,'completed')
})

test('a command that throws must be rechecked by identity, not cleared by an unrelated success',async()=>{
  const sim=simulation([testCall,call('terminal.run',{command:'different'}),'done','done','done'],[plan,pass,pass,pass],{
    execute:({args})=>{
      if (args.command==='private-command') throw Error('timeout')
      return {exitCode:0}
    }
  })
  const state=await sim.run()
  assert.equal(state.phase,'stalled')
  assert.equal(state.pendingChecks.length,1)
  assert.doesNotMatch(JSON.stringify(state),/private-command/)
})

test('a direct node --test call with no executed tests cannot pass on exit code alone',async()=>{
  const command=call('terminal.run',{command:'node',args:['--test']})
  const report=passed=>({exitCode:0,stdout:'# tests 1\n# pass '+passed+'\n# fail 0\n# skipped '+(1-passed)+'\n'})
  const skipped=simulation([command,'done','done','done'],[plan,pass,pass,pass],{execute:()=>report(0)})
  const resume=await skipped.run()
  assert.equal(resume.phase,'stalled')
  assert.ok(resume.receipts[0].failed)
  const rerun=simulation([command,'done'],[pass,done],{resume,execute:()=>report(1)})
  assert.equal((await rerun.run()).phase,'completed')
})

const checkTools=['quality.check','layout.check'].map(name=>({name}))
const inspect=(tool,path='src/home.html')=>call(tool,{path})
for(const [tool,result] of [
  ['quality.check',{kind:'html',errors:[{line:2,message:'Broken script'}],warnings:[]}],
  ['layout.check',{ok:false,errors:['HTTP 404'],blocked:0}],
  ['layout.check',{ok:true,exitCode:0,errors:['HTTP 500'],blocked:0}],
  ['layout.check',{ok:null,errors:[],blocked:1}]
]) test(tool+' cannot count '+JSON.stringify(result)+' as proof of completion',async()=>{
  const sim=simulation([inspect(tool),'done','done','done'],[plan,pass,pass,pass],{
    tools:checkTools,execute:({args})=>({path:args.path,...result})
  })
  const state=await sim.run()
  assert.equal(state.phase,'stalled')
  assert.equal(state.receipts[0].failed,true)
  assert.ok(!state.tasks[0].hasEvidence)
  assert.equal(state.pendingChecks.length,1)
  assert.ok(!sim.saves.some(([role])=>role==='assistant'))
})

test('checks stay bound to the file and verifier across restarts, then clear on a successful rerun',async()=>{
  for (const [tool,other] of [['quality.check','layout.check'],['layout.check','quality.check']]) {
    const failed=simulation([inspect(tool),'done','done','done'],[plan,pass,pass,pass],{
      tools:checkTools,execute:({args})=>({path:args.path,ok:false,errors:['broken']})
    })
    const resume=await failed.run()
    const execute=({tool,args})=>({path:args.path,errors:[],...(tool==='layout.check'?
      {ok:true,blocked:0}:{kind:'html',warnings:[{message:'Review this title'}]})})
    const otherChecks=simulation([inspect(tool,'src/other.html'),inspect(other),'done','done','done'],[pass,pass,pass],{
      resume,tools:checkTools,execute
    })
    const pending=await otherChecks.run()
    assert.equal(pending.phase,'stalled')
    assert.equal(pending.pendingChecks.length,1)
    assert.ok(pending.pendingChecks[0].includes('src/home.html'))
    const retried=simulation([inspect(tool,'src\\home.html'),'done'],[pass,done],{resume:pending,tools:checkTools,execute})
    const state=await retried.run()
    assert.equal(state.phase,'completed')
    assert.deepEqual(state.pendingChecks,[])
  }
})

test('verify every page, not only the first 500 lines',async()=>{
  const lines = Array.from({length:501},(_,i)=>'line '+i)
  const create = call('files.create',{path:'long.js',content:lines.join('\n')})
  const sim = simulation([create,'done'],[plan,pass,done],{
    execute:({tool,args})=>tool==='files.create' ? {path:args.path} :
      {path:args.path,totalLines:501,content:lines.slice(args.start-1,args.start-1+args.lines).join('\n')}
  })
  const state = await sim.run()
  assert.equal(state.phase,'completed')
  assert.equal(state.actions,3)
  assert.equal(state.receipts[0].readback,true)
  assert.equal(state.receipts[1].readback,undefined)
})

test('a malformed required tool call is corrected before review, never executed or counted as evidence',async()=>{
  const bad={tool:'files.read',path:'target.py'}
  const ok=call('files.read',{path:'target.py'})
  const steps={tasks:[{title:'Verify the file',requiresAction:true}]}
  const sim=simulation([bad,ok,'read'],[steps,pass,done])
  const state=await sim.run()
  assert.equal(state.phase,'completed')
  assert.deepEqual(sim.calls,['files.read'])
  assert.match(sim.requests[2].messages.at(-1).content,/inside "args"/)
  assert.equal(state.reviews,2)
  const repeated=simulation([bad,bad,bad],[steps])
  assert.equal((await repeated.run()).phase,'stalled')
  assert.deepEqual(repeated.calls,[])
})

test('changing arguments cannot loop a disabled operation or poison later valid checks',async()=>{
  const unavailable=i=>call('unavailable.write',{content:String(i)})
  const attempts=simulation([unavailable(1),unavailable(2),unavailable(3)],[plan])
  assert.equal((await attempts.run()).phase,'stalled')
  assert.deepEqual(attempts.calls,[])
  assert.match(attempts.saves.at(-1)[1],/неизвестный инструмент/)
  const repair=simulation([unavailable(1),list,'checked'])
  assert.equal((await repair.run()).phase,'completed')
  assert.deepEqual(repair.calls,['files.list'])
  assert.ok(repair.requests[2].messages[1].content.includes('files.list'))
})

test('a blocked action cannot turn into a successful plan even if the reviewer would accept it',async()=>{
  const sim=simulation([{blocked:'Missing a required tool'}],[{tasks:[{title:'Write',requiresAction:true}]},pass,done])
  const result=await sim.run()
  assert.equal(result.phase,'stalled')
  assert.equal(result.reviews,0)
  assert.equal(result.actions,0)
  assert.match(sim.saves.at(-1)[1],/Missing a required tool/)
})

test('a task requiring real actions cannot pass on assertions alone',async()=>{
  const sim = simulation(['done','done','done'],[{tasks:[{title:'Write',requiresAction:true}]},pass,pass,pass])
  assert.equal((await sim.run()).phase,'stalled')
})

test('the session action limit is global and separate from ordinary steps',async()=>{
  const sim = simulation(Array.from({length:121},(_,i)=>call('files.list',{path:String(i)})))
  const state = await sim.run()
  assert.equal(state.phase,'stalled')
  assert.equal(state.actions,120)
  assert.equal(sim.calls.length,120)
  assert.match(sim.saves.at(-1)[1],/лимит действий/)
})

test('real project plugins create, edit and reread the same temporary file across two stages',async t=>{
  const home = await realpath(await mkdtemp(path.join(tmpdir(),'free-code-continuous-')))
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}))
  const root = await paths(home).folder('projects/sample',true)
  const tools = plugins.filter(p=>['files','code'].includes(p.id)).flatMap(p=>p.tools)
  const edit = call('code.edit',{path:'hello.js',before:'example',after:'export default 42'})
  const sim = simulation([write,'created',edit,'edited'],[
    {tasks:[{title:'Create file',requiresAction:true},{title:'Edit file',requiresAction:true}]},pass,pass,done
  ],{
    tools,execute:({tool,args},signal)=>tools.find(t=>t.name===tool).run(args,{
      ...paths(root),home,root,signal,projectId:'sample',chatId:'example'
    })
  })
  const state = await sim.run()
  assert.equal(state.phase,'completed')
  assert.equal(state.actions,4)
  assert.equal(state.receipts.filter(r=>r.readback).length,2)
  assert.equal(await readFile(path.join(root,'hello.js'),'utf8'),'export default 42')
})
