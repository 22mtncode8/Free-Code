import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { qualityBenchmark } from '../src/benchmark.mjs'
import { startServer } from '../src/server.mjs'

const local={provider:'ollama',model:'local-coder'}
const cloud={provider:'remote',model:'remote-model'}
const profile=(model,routing)=>({config:()=>({model,routing,instructions:'PRIVATE_INSTRUCTION'})})
const answers=[
  {tool:'files.read',args:{path:'src/price.js',start:31,lines:10}},
  {before:'const ready = count > min;',after:'const ready = count >= min;'},
  [0,0,false,9],
  {files:['b.js','a.js'],count:3}
]

test('quality checks use the local coding role in isolation and accept exact JSON regardless of key order',async()=>{
  const prompts=[]
  const store=profile(cloud,{enabled:true,code:local})
  const report=await qualityBenchmark(store,undefined,(config,messages,emit,signal)=>{
    assert.equal(config.model,local.model)
    assert.equal(config.temperature,0)
    assert.equal(config.outputLimit,96)
    assert.equal(config.maxTokens,96)
    assert.equal(config.benchmark,undefined)
    assert.equal(signal.aborted,false)
    assert.doesNotMatch(JSON.stringify([config,messages]),/PRIVATE_INSTRUCTION|remote-model/)
    assert.ok(JSON.stringify(messages).length<700)
    const answer=JSON.stringify(answers[prompts.length])
    prompts.push(JSON.stringify(messages))
    emit(answer)
    return prompts.length===4?' { "count":3, "files":["b.js","a.js"] } ':answer
  })
  assert.equal(new Set(prompts).size,4)
  assert.equal(report.model,local.model)
  assert.equal(report.role,'code')
  assert.equal(report.stopped,null)
  assert.deepEqual(report.checks.map(item=>item.id),['tool','patch','logic','json'])
  assert.ok(report.checks.every(item=>item.ok && item.elapsedMs>=0))
  assert.equal(report.passed,4)
  assert.equal(report.total,4)
  assert.ok(report.elapsedMs>=0)
  assert.doesNotMatch(JSON.stringify(report),/files\.read|src\/price|const ready/)
})

test('wrong arguments, extra edits and output limits fail without performing model actions',async()=>{
  let calls=0
  const report=await qualityBenchmark(profile(local,{enabled:false,code:cloud}),undefined,(_model,_messages,emit)=>{
    switch (++calls) {
      case 1:return JSON.stringify({...answers[0],args:{...answers[0].args,lines:9}})
      case 2:return JSON.stringify({...answers[1],tool:'terminal.run',command:'UNTRUSTED_OUTPUT'})
      case 3:throw Object.assign(Error('limit'),{code:'MODEL_TRUNCATED'})
      case 4:emit('x'.repeat(5000));return JSON.stringify(answers[3])
    }
  })
  assert.equal(report.role,'default')
  assert.equal(report.passed,0)
  assert.equal(report.stopped,null)
  assert.equal(calls,4)
  assert.ok(report.checks.every(item=>item.ok===false))
  assert.doesNotMatch(JSON.stringify(report),/UNTRUSTED_OUTPUT/)
})

test('the same tasks can be run on the local primary without changing the configured code role',async()=>{
  const primary={...local,model:'other-local'}
  const routing={enabled:true,code:local}
  const store=profile(primary,routing)
  let index=0
  const report=await qualityBenchmark(store,undefined,(config)=>{
    assert.equal(config.model,primary.model)
    return JSON.stringify(answers[index++])
  },'default')
  assert.equal(report.role,'default')
  assert.equal(report.passed,4)
  assert.equal(store.config().routing.code,local)
  await assert.rejects(qualityBenchmark(profile(cloud,routing),undefined,()=>assert.fail('remote request'),'default'),/локальн/iu)
})

test('deadline interrupts the sample and keeps only finished checks',async t=>{
  const deadline=new AbortController()
  t.mock.method(AbortSignal,'timeout',ms=>{
    assert.equal(ms,240000)
    return deadline.signal
  })
  let requests=0
  const report=await qualityBenchmark(profile(local),undefined,()=>{
    if (++requests===2) deadline.abort()
    return JSON.stringify(answers[requests-1])
  })
  assert.equal(requests,2)
  assert.equal(report.stopped,'timeout')
  assert.equal(report.total,4)
  assert.equal(report.passed,1)
  assert.equal(report.checks.length,1)
})

test('missing, remote and non-loopback coding profiles cannot send an evaluation',async()=>{
  let requests=0
  for (const store of [profile(cloud),profile(local,{enabled:true,code:cloud}),profile({...local,model:''}),
    profile({...local,model:'coder:cloud'}),profile({...local,provider:'openai',url:'https://example.org/v1'})]) {
    await assert.rejects(qualityBenchmark(store,undefined,()=>requests++),/локальн/iu)
  }
  assert.equal(requests,0)
})

test('quality checks propagate cancellation, separate service failures and never reveal provider output',async()=>{
  const store=profile({provider:'llama',gguf:'C:/Models/coder.gguf'})
  let count=0
  const ctrl=new AbortController()
  await assert.rejects(qualityBenchmark(store,ctrl.signal,()=>{count++;ctrl.abort();return '[]'}),{name:'AbortError'})
  await assert.rejects(qualityBenchmark(store,ctrl.signal,()=>count++),{name:'AbortError'})
  assert.equal(count,1)
  const report=await qualityBenchmark(store,undefined,()=>{
    if (++count===2) return 'comment '+JSON.stringify(answers[0])
    throw Error('UNTRUSTED_OUTPUT')
  })
  assert.equal(report.model,'coder.gguf')
  assert.equal(report.stopped,'error')
  assert.equal(report.checks.length,1)
  assert.equal(report.checks[0].ok,false)
  assert.doesNotMatch(JSON.stringify(report),/UNTRUSTED_OUTPUT|C:\/Models/)
})

test('benchmark endpoint requires authorization and only accepts a fixed test selection',async t=>{
  const home=await mkdtemp(join(tmpdir(),'fc-quality-test-'))
  let requests=0
  const app=await startServer({home,seed:{model:local},generate:(config,_messages,emit)=>{
    requests++
    if (config.benchmark) {emit('1');return '1'}
    return '{}'
  }})
  t.after(async()=>{await app.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  const post=(input,token=app.token)=>fetch(app.origin+'/benchmark',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(input)})
  assert.equal((await post({kind:'quality'},'invalid')).status,403)
  for (const input of [null,[],{kind:'unknown'},{kind:'quality',prompt:'custom'},{model:cloud}])
    assert.equal((await post(input)).status,400)
  assert.equal(requests,0)
  assert.equal((await (await post({})).json()).model,local.model)
  assert.equal(requests,1)
  assert.equal((await (await post({kind:'quality'})).json()).checks.length,4)
  assert.equal(requests,5)
  const primary=await (await post({kind:'quality-primary'})).json()
  assert.equal(primary.role,'default')
  assert.equal(primary.checks.length,4)
  assert.equal(requests,9)
  assert.deepEqual(app.api.store.messages(app.api.store.chats()[0].id),[])
})
