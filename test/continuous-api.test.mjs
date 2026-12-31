import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { API } from '../src/api.mjs'
import { openStore } from '../src/store.mjs'

const task = 'Подготовь пример и проверь результат'
const plan = {brief:'Подготовить пример',tasks:[{title:'Записать пример',check:'Файл содержит ответ',requiresAction:true}]}
const write = {tool:'files.create',args:{path:'result.txt',content:'Ответ'}}
const answer = 'Файл записан и проверен.'
const review = {ok:true,summary:'Файл проверен'}
const audit = {ok:true,answer}
const script = [plan,write,answer,review,audit]

async function fixture(t,patch={}) {
  const home = await mkdtemp(join(tmpdir(),'free-code-continuous-api-'))
  let store,api
  t.after(async()=>{
    store?.close()
    await rm(home,{recursive:true,force:true,maxRetries:3})
  })
  const requests = []
  let queue
  async function restart() {
    store?.close()
    store = await openStore(home,{
      model:{model:'fixture:9b',context:8192},mode:'agent',taskMode:'continuous',continuousMinutes:120,
      permissions:{write:'ask',read:'allow'},responseLanguage:'ru',...patch
    })
    api = new API(store,async (model,messages,token,signal)=>{
      signal.throwIfAborted()
      requests.push({model:model.model,messages})
      assert.ok(queue.length,'unexpected model request')
      const next = queue.shift()
      if (typeof next==='function') return next(signal)
      return typeof next==='string' ? next : JSON.stringify(next)
    })
  }
  await restart()
  const chat = store.chats()[0].id
  const root = store.projects()[0].root
  const call = (op,extra={})=>api.call({op,chat,...extra},AbortSignal.timeout(10000))
  async function run(replies,{input={},onApproval}={}) {
    queue = [...replies]
    const events = [],decisions = []
    await api.stream({op:'run',chat,text:task,...input},event=>{
      events.push(event)
      if (event.type==='approval') {
        decisions.push(onApproval ? onApproval(event) : call('decide',{id:event.id,allow:true}))
      }
    },AbortSignal.timeout(60000))
    await Promise.all(decisions)
    assert.equal(queue.length,0,JSON.stringify(events.at(-1)))
    assert.equal(api.agent.active.size,0)
    assert.equal(api.agent.approvals.pending.size,0)
    return {
      events,messages:events.filter(e=>e.type==='message').map(e=>e.message),
      approvals:events.filter(e=>e.type==='approval').map(e=>e.call.tool)
    }
  }
  return {run,call,chat,restart,requests,root,configure:patch=>store.configure(patch)}
}

test('a code-only request returns the checked source without changing the project or executing a file-shaped reply',async t=>{
  const f=await fixture(t,{permissions:{read:'allow',write:'allow'}})
  const code='function inc(n) { return n + 1 }'
  const text='Напиши функцию inc на JavaScript. Верни только исходный код без пояснений.'
  const wrongPlan={brief:'Function inc',tasks:[{title:'Write inc',check:'inc(0) is 1',requiresAction:true}]}
  const mistakenlyWrapped={tool:'files.create',args:{path:'result.txt',content:code}}
  const {events,messages}=await f.run([wrongPlan,mistakenlyWrapped,review,{ok:true,answer:'All checked.'}],{input:{text,plain:true}})
  assert.equal(messages.at(-1).role,'assistant')
  assert.equal(messages.at(-1).content,code)
  assert.equal(messages.at(-1).detail.continuous.actions,0)
  assert.equal(messages.at(-1).detail.continuous.reviews,2)
  assert.ok(!events.some(e=>e.type==='approval'||e.type==='message' && e.message.role==='tool'))
  assert.ok(f.requests.every(r=>!r.messages[0].content.includes('files.create')))
  await assert.rejects(readFile(join(f.root,'result.txt')),{code:'ENOENT'})
})

test('source-only review keeps corrections and the final code in the reply',async t=>{
  const f=await fixture(t)
  const text='Write a Python function inc. Return only the code.'
  const before='def inc(n): return n - 1', after='def inc(n): return n + 1'
  const plan={tasks:[{title:'Implement inc',requiresAction:false}]}
  const feedback={ok:false,feedback:'Add one, do not subtract',check:'inc(2)==3'}
  const {messages}=await f.run([plan,before,feedback,after,review,{ok:true,answer:''}],{input:{text}})
  assert.ok(f.requests[3].messages[1].content.includes(before))
  assert.ok(f.requests[3].messages[1].content.includes(feedback.feedback))
  assert.equal(messages.at(-1).content,after)
  assert.equal(messages.at(-1).detail.continuous.reviews,3)
})

test('an unchanged rejected snippet gets a fresh implementation by the analyst, only within the existing budget',async t=>{
  const f=await fixture(t,{routing:{enabled:true,code:{model:'coder:7b',context:8192}}})
  const text='Напиши функцию inc. Верни только код.'
  const wrong='function inc(n) { return n - 1 }'
  const code='function inc(n) { return n + 1 }'
  const reject={ok:false,feedback:'Add one instead',check:'inc(0) is 1'}
  const {messages}=await f.run([plan,wrong,reject,wrong,code,review,audit],{input:{text}})
  const last=messages.at(-1)
  assert.equal(last.content,code)
  assert.equal(last.detail.model,'fixture:9b')
  assert.equal(last.detail.route.role,'analysis')
  assert.equal(last.detail.sourceOnly,true)
  assert.equal(last.detail.continuous.actions,0)
  assert.equal(last.detail.continuous.reviews,3)
  assert.deepEqual(f.requests.map(r=>r.model),['fixture:9b','coder:7b','fixture:9b','coder:7b','fixture:9b','fixture:9b','fixture:9b'])
  const replacement=f.requests[4].messages.at(-1).content
  assert.ok(replacement.includes(text) && replacement.includes(reject.feedback))
  assert.ok(!replacement.includes(wrong))
})

test('an unverified snippet remains a draft rather than a successful answer',async t=>{
  const f=await fixture(t)
  const wrong='def inc(n): return n - 1'
  const reject={ok:false,feedback:'Add one',check:'inc(0)==1'}
  const {messages}=await f.run([plan,wrong,reject,wrong,wrong],{input:{text:'Implement inc. Return code only.'}})
  const last=messages.at(-1)
  assert.equal(last.role,'error')
  assert.equal(last.detail.draft,wrong)
  assert.equal(last.detail.continuous.correction,'Add one')
  assert.equal(last.detail.continuous.phase,'stalled')
  assert.equal(last.detail.continuous.actions,0)
  assert.ok(!messages.some(m=>m.role==='assistant'))
})

test('the last specific review survives a restart and is cleared by a verified revision',async t=>{
  const f=await fixture(t)
  const reject={ok:false,feedback:'Add one',check:'inc(0)==1'}
  const lastFeedback='Increment should work for negative inputs too'
  const {messages}=await f.run([plan,'v1',reject,'v2',reject,'v3',{...reject,feedback:lastFeedback}],{
    input:{text:'Implement inc. Return code only.'}
  })
  assert.equal(messages.at(-1).detail.draft,'v3')
  assert.equal(messages.at(-1).detail.continuous.correction,lastFeedback)
  await f.restart()
  const at=f.requests.length
  const corrected=await f.run(['v4',review,audit],{input:{continuePlan:true}})
  assert.ok(f.requests[at].messages.at(-1).content.includes(lastFeedback))
  assert.equal(corrected.messages.at(-1).content,'v4')
  assert.equal(corrected.messages.at(-1).detail.continuous.correction,undefined)
  assert.equal(await f.call('checkpoint'),null)
})

test('resuming a stopped code-only audit regenerates the source, without replaying writes',async t=>{
  const f=await fixture(t)
  const text='Напиши функцию inc. Верни только код.'
  const code='function inc(n) { return n + 1 }'
  const plan={tasks:[{title:'Implement inc',requiresAction:false}]}
  await f.run([plan,code,review,async signal=>{
    await f.call('stop')
    signal.throwIfAborted()
  }],{input:{text}})
  const checkpoint=await f.call('checkpoint')
  assert.equal(checkpoint.phase,'stopped')
  assert.equal(checkpoint.index,1)
  await f.restart()
  const {messages,approvals}=await f.run([code,review,{ok:true,answer:''}],{input:{continuePlan:true}})
  assert.equal(messages.at(-1).content,code)
  assert.equal(messages.at(-1).detail.continuous.actions,0)
  assert.deepEqual(approvals,[])
  assert.equal(await f.call('checkpoint'),null)
})

test('a pinned code skill cannot turn an explicit chat snippet into a file operation',async t=>{
  const f=await fixture(t,{taskMode:'normal',permissions:{read:'allow',write:'allow'}})
  const code='function inc(n) { return n + 1 }'
  const reply={tool:'files.create',args:{path:'result.txt',content:'Here is the code.\n\x60\x60\x60js\n'+code+'\n\x60\x60\x60'}}
  const {messages}=await f.run([reply],{input:{text:'Implement inc. Return code only.',skill:'code'}})
  assert.equal(messages.at(-1).content,code)
  await assert.rejects(readFile(join(f.root,'result.txt')),{code:'ENOENT'})
})

test('a request to actually create a named file takes priority over the reply format',async t=>{
  const f=await fixture(t)
  const text='Создай файл result.txt: Текст примера. В ответе только код.'
  const {messages}=await f.run(script,{input:{text}})
  assert.equal(messages.at(-1).role,'assistant')
  assert.equal(await readFile(join(f.root,'result.txt'),'utf8'),'Ответ')
})

test('ordinary chat does not dispatch tools from a code-only answer',async t=>{
  const f=await fixture(t,{taskMode:'normal',permissions:{read:'allow',write:'allow'}})
  const text='Сделай калькулятор. Покажи только код.'
  const {messages}=await f.run([write],{input:{text,plain:true}})
  assert.equal(messages.at(-1).content,'Ответ')
  assert.equal(messages.length,2)
  await assert.rejects(readFile(join(f.root,'result.txt')),{code:'ENOENT'})
  await assert.rejects(readFile(join(f.root,'index.html')),{code:'ENOENT'})
})

test('a negative file clause cannot turn an ordinary snippet into automatic index.html creation',async t=>{
  const f=await fixture(t,{taskMode:'normal',permissions:{read:'allow',write:'allow'}})
  const text='Напиши калькулятор. Верни только код, не записывай в файл.'
  const code='<output>0</output>'
  const {messages}=await f.run([code],{input:{text,plain:true}})
  assert.equal(messages.at(-1).role,'assistant')
  assert.equal(messages.at(-1).content,code)
  await assert.rejects(readFile(join(f.root,'index.html')),{code:'ENOENT'})
})

test('listing unrelated files cannot prove the requested file was created',async t=>{
  const f=await fixture(t)
  const listing={tool:'files.list',args:{path:'.'}}
  const {messages}=await f.run([plan,listing,answer,review,answer,review,answer,review],
    {input:{create:{path:'result.txt'}}})
  assert.equal(messages.at(-1).role,'error')
  assert.equal(messages.at(-1).detail.continuous.phase,'stalled')
  await assert.rejects(readFile(join(f.root,'result.txt')),{code:'ENOENT'})
})

test('continuous output is bound to the exact requested file and rechecked at the final audit',async t=>{
  const f=await fixture(t)
  const {messages}=await f.run(script,{input:{create:{path:'result.txt'}}})
  assert.equal(messages.at(-1).role,'assistant')
  assert.match(messages.at(-1).detail.continuous.targetProof,/^[a-f0-9]{64}$/)
  assert.equal(messages.filter(m=>m.detail.readback).length,2)
})

test('restart after an interrupted verification checks the explicit target without recreating it',async t=>{
  const f=await fixture(t,{projectContext:false,permissions:{write:'allow',read:'ask'}})
  const stopped=await f.run([plan,write],{input:{create:{path:'result.txt'}},onApproval:()=>f.call('stop')})
  assert.deepEqual(stopped.approvals,['files.read'])
  assert.equal(stopped.messages.at(-1).detail.continuous.phase,'stopped')
  await f.restart()
  const continued=await f.run([answer,review,audit],{input:{continuePlan:true}})
  assert.deepEqual(continued.approvals,['files.read','files.read'])
  assert.equal(continued.messages.at(-1).detail.continuous.phase,'completed')
  assert.equal((await f.call('messages')).filter(m=>m.detail.tool==='files.create').length,1)
  assert.equal(await readFile(join(f.root,'result.txt'),'utf8'),'Ответ')
})

test('resuming a verified edit rechecks the saved file and cannot duplicate an insertion',async t=>{
  const f=await fixture(t,{projectContext:false})
  const edit={tool:'code.edit',args:{path:'result.txt',before:'// marker',after:'// marker\ninit()'}}
  const target=join(f.root,'result.txt')
  await writeFile(target,edit.args.before)
  await f.run([plan,edit,async signal=>{
    await f.call('stop')
    signal.throwIfAborted()
  }])
  const checkpoint=await f.call('checkpoint')
  assert.equal(checkpoint.phase,'stopped')
  assert.equal(checkpoint.pendingWrite,undefined)
  assert.equal(checkpoint.fileVerified,true)
  assert.equal(await readFile(target,'utf8'),edit.args.after)
  await f.restart()
  const {messages,approvals}=await f.run([edit,review,audit],{input:{continuePlan:true}})
  assert.equal(await readFile(target,'utf8'),edit.args.after)
  assert.equal(messages.at(-1).detail.continuous.phase,'completed')
  assert.equal(messages.at(-1).detail.continuous.confirmedWrite,undefined)
  assert.deepEqual(approvals,[])
  assert.deepEqual(messages.filter(m=>m.role==='tool').map(m=>m.detail.tool),['files.read'])
  assert.equal((await f.call('messages')).filter(m=>m.detail.tool==='code.edit').length,1)
})

test('continuation after successful readback rejects a subsequent external change',async t=>{
  const f=await fixture(t,{projectContext:false})
  await f.run([plan,write,async signal=>{
    await f.call('stop')
    signal.throwIfAborted()
  }])
  await writeFile(join(f.root,'result.txt'),'external change')
  const count=f.requests.length
  await f.restart()
  const {messages}=await f.run([],{input:{continuePlan:true}})
  assert.equal(messages.at(-1).detail.continuous.phase,'stalled')
  assert.equal(f.requests.length,count)
  assert.equal(await readFile(join(f.root,'result.txt'),'utf8'),'external change')
})

test('the first attachment approval is inside the session and can resume after a restart',async t=>{
  const f=await fixture(t,{projectContext:false,permissions:{read:'ask'}})
  await writeFile(join(f.root,'note.txt'),'attached fact')
  const stopped=await f.run([],{input:{attachments:['note.txt']},onApproval:()=>f.call('stop')})
  assert.deepEqual(stopped.approvals,['attachments'])
  assert.equal(stopped.messages.at(-1).detail.continuous.phase,'stopped')
  assert.equal((await f.call('checkpoint')).index,0)
  await f.restart()
  const {messages,approvals}=await f.run([{tasks:[{title:'Inspect notes'}]},answer,review,audit],{input:{continuePlan:true}})
  assert.equal(messages.at(-1).detail.continuous.phase,'completed')
  assert.deepEqual(approvals,['attachments'])
  assert.ok(f.requests[0].messages.at(-1).content.includes('attached fact'))
})

test('vision preparation is cancellable before the first plan and resumes with the attachment',async t=>{
  const f=await fixture(t,{
    projectContext:false,model:{model:'vision:9b',context:8192,vision:true},
    routing:{enabled:true,code:{model:'coder:7b',context:8192}}
  })
  await writeFile(join(f.root,'hint.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
  const stopped=await f.run([async signal=>{
    await f.call('stop')
    signal.throwIfAborted()
  }],{input:{text:'Напиши код примера по скриншоту',attachments:['hint.png']}})
  assert.ok(f.requests[0].messages.at(-1).images.length)
  assert.equal(stopped.messages.at(-1).detail.continuous.phase,'stopped')
  assert.equal((await f.call('checkpoint')).index,0)
  await f.restart()
  const result=await f.run(['blue header',{tasks:[{title:'Code'}]},'code',review,audit],{input:{continuePlan:true}})
  assert.equal(result.messages.at(-1).detail.continuous.phase,'completed')
  assert.equal(f.requests[3].model,'coder:7b')
  assert.match(f.requests[3].messages[1].content,/blue header/)
})

test('stream plans, gets write permission, creates and verifies a real file and clears the SQLite checkpoint',async t=>{
  const f = await fixture(t)
  const {events,messages,approvals} = await f.run(script)
  assert.deepEqual(approvals,['files.create'])
  assert.deepEqual(messages.map(m=>m.role),['user','tool','tool','assistant'])
  assert.deepEqual(messages.slice(1,3).map(m=>m.detail.tool),['files.create','files.read'])
  assert.equal(messages.at(-1).content,answer)
  const state = messages.at(-1).detail.continuous
  assert.equal(state.minutes,120)
  assert.equal(state.phase,'completed')
  assert.equal(state.receipts[0].readback,true)
  assert.equal(await readFile(join(f.root,'result.txt'),'utf8'),'Ответ')
  const phases = events.filter(e=>e.type==='continuous').map(e=>e.state.phase)
  assert.deepEqual([...new Set(phases)],['planning','working','review','completed'])
  assert.equal(await f.call('checkpoint'),null)
  await f.restart()
  assert.equal(await f.call('checkpoint'),null)
  assert.equal((await f.call('messages')).at(-1).detail.continuous.phase,'completed')
  await assert.rejects(f.run([],{input:{continuePlan:true}}),/восстановить/)
})

test('declining a real approval blocks the task and does not retry or create a file',async t=>{
  const f = await fixture(t)
  const {messages,approvals} = await f.run([plan,write],{onApproval:e=>f.call('decide',{id:e.id,allow:false})})
  assert.deepEqual(approvals,['files.create'])
  assert.equal(messages.at(-1).role,'error')
  assert.equal(messages.at(-1).detail.continuous.phase,'blocked')
  assert.equal((await f.call('checkpoint')).phase,'blocked')
  assert.equal(f.requests.length,2)
  await assert.rejects(readFile(join(f.root,'result.txt')),{code:'ENOENT'})
})

test('stop during approval, restart from SQLite and disregard replacement client instructions',async t=>{
  const f = await fixture(t)
  const stopped = await f.run([plan,write],{onApproval:()=>f.call('stop')})
  assert.equal(stopped.messages.at(-1).detail.continuous.phase,'stopped')
  await assert.rejects(readFile(join(f.root,'result.txt')),{code:'ENOENT'})
  const saved = await f.call('checkpoint')
  await f.restart()
  assert.deepEqual(await f.call('checkpoint'),saved)
  const {messages,approvals} = await f.run(script.slice(1),{input:{
    continuePlan:true,text:'replacement',resume:37,state:{...saved,question:'replacement'},
    plan:{tasks:[{title:'replacement'}]},attachments:['replacement.txt'],
    action:{tool:'files.create',args:{path:'replacement.txt',content:'replacement'}}
  }})
  assert.deepEqual(approvals,['files.create'])
  assert.equal(messages.at(-1).detail.continuous.phase,'completed')
  assert.equal(messages.at(-1).detail.continuous.question,task)
  assert.equal((await f.call('messages')).filter(m=>m.role==='user').length,1)
  assert.equal(await readFile(join(f.root,'result.txt'),'utf8'),'Ответ')
  await assert.rejects(readFile(join(f.root,'replacement.txt')),{code:'ENOENT'})
  assert.doesNotMatch(JSON.stringify(f.requests),/replacement/)
  assert.equal(await f.call('checkpoint'),null)
})

test('a later user message invalidates an old plan even after a restart',async t=>{
  const f = await fixture(t)
  await f.run([plan,write],{onApproval:()=>f.call('stop')})
  assert.ok(await f.call('checkpoint'))
  await f.call('settings',{patch:{taskMode:'normal'}})
  const normal = await f.run(['Обычный ответ.'],{input:{text:'Как дела?'}})
  assert.deepEqual(normal.messages.map(m=>m.role),['user','assistant'])
  assert.equal(normal.messages.at(-1).content,'Обычный ответ.')
  assert.ok(!normal.events.some(e=>e.type==='continuous'))
  await f.call('settings',{patch:{taskMode:'continuous'}})
  await f.restart()
  assert.equal(await f.call('checkpoint'),null)
  await assert.rejects(f.run([],{input:{continuePlan:true}}),/восстановить/)
})

test('changing model invalidates the plan and a basic model cannot enable continuous mode',async t=>{
  const f = await fixture(t)
  await f.run([plan,write],{onApproval:()=>f.call('stop')})
  f.configure({model:{model:'another:14b'}})
  await assert.rejects(f.run([],{input:{continuePlan:true}}),/восстановить/)
  const config = f.configure({model:{model:'fixture:0.5b'}})
  assert.equal(config.taskMode,'normal')
  await assert.rejects(f.call('settings',{patch:{taskMode:'continuous'}}),/средних и топовых/)
  await assert.rejects(f.run([],{input:{continuePlan:true}}),/восстановить/)
  assert.equal(f.requests.length,2)
})

test('a live permission change is rechecked when a pending action is approved',async t=>{
  const f = await fixture(t)
  const {messages} = await f.run([plan,write],{onApproval:async e=>{
    await f.call('settings',{patch:{permissions:{write:'deny'}}})
    await f.call('decide',{id:e.id,allow:true})
  }})
  assert.equal(messages.at(-1).detail.continuous.phase,'blocked')
  await assert.rejects(readFile(join(f.root,'result.txt')),{code:'ENOENT'})
})

test('denial of automatic project context stops before sending any project data to a model',async t=>{
  const f = await fixture(t,{projectContext:true,permissions:{read:'ask'}})
  const result = await f.run([],{onApproval:e=>f.call('decide',{id:e.id,allow:false})})
  assert.deepEqual(result.approvals,['project.context'])
  assert.equal(result.messages.at(-1).detail.continuous.phase,'blocked')
  assert.equal(f.requests.length,0)
})

test('provider abort in the second stage persists the first stage across restart and never repeats its write',async t=>{
  const f = await fixture(t)
  let aborted = false
  const two = {...plan,tasks:[...plan.tasks,{title:'Проверить содержимое',check:'Прочитать файл',requiresAction:true}]}
  const stopped = await f.run([two,write,answer,review,async signal=>{
    signal.addEventListener('abort',()=>{aborted=true},{once:true})
    await f.call('stop')
    signal.throwIfAborted()
  }])
  assert.equal(aborted,true)
  assert.deepEqual(stopped.approvals,['files.create'])
  const checkpoint = await f.call('checkpoint')
  assert.equal(checkpoint.phase,'stopped')
  assert.equal(checkpoint.index,1)
  assert.deepEqual(checkpoint.tasks.map(t=>t.status),['done','working'])
  await f.restart()
  const read = {tool:'files.read',args:{path:'result.txt'}}
  const resumed = await f.run([read,answer,review,audit],{input:{continuePlan:true}})
  assert.deepEqual(resumed.approvals,[])
  assert.equal(resumed.messages.at(-1).detail.continuous.phase,'completed')
  assert.deepEqual(resumed.messages.at(-1).detail.continuous.tasks.map(t=>t.status),['done','done'])
  assert.equal((await f.call('messages')).filter(m=>m.detail.tool==='files.create').length,1)
  assert.equal(await f.call('checkpoint'),null)
})

test('a different chat cannot resume even with the original checkpoint supplied by the client',async t=>{
  const f = await fixture(t)
  await f.run([plan,write],{onApproval:()=>f.call('stop')})
  const state = await f.call('checkpoint')
  const project = (await f.call('state')).chats.find(c=>c.id===f.chat).project
  const {id:chat} = await f.call('newChat',{project})
  assert.equal(await f.call('checkpoint',{chat}),null)
  await assert.rejects(f.run([],{input:{continuePlan:true,chat,state}}),/восстановить/)
  assert.deepEqual(await f.call('checkpoint'),state)
  assert.deepEqual(await f.call('messages',{chat}),[])
})

const testRun={input:{text:'Прогони тесты проекта и исправь ошибки в math.mjs',plain:true}}
const mathTest="import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { inc } from './math.mjs'\ntest('add one',()=>assert.equal(inc(41),42))"
const edit=(before,after,path='math.mjs')=>({tool:'code.edit',args:{path,before,after}})
async function math(t,permissions={}) {
  const f=await fixture(t,{permissions:{read:'allow',write:'allow',shell:'allow',...permissions}})
  await writeFile(join(f.root,'math.mjs'),'export const inc=x=>x-1')
  await writeFile(join(f.root,'math.test.mjs'),mathTest)
  return f
}

test('continuous mode runs the real suite, rejects edits to its tests and repeats edits until green',async t=>{
  const f=await math(t)
  const {events,messages}=await f.run([plan,edit('42','40','math.test.mjs'),edit('x-1','x-2'),edit('x-2','x+1'),answer,review,audit],testRun)
  const last=messages.at(-1).detail.continuous
  assert.equal(last.phase,'completed')
  assert.deepEqual([last.tests.status,last.tests.runs,last.tests.fixes,last.tests.passed,last.tests.total],['passed',4,2,1,1])
  assert.equal(await readFile(join(f.root,'math.test.mjs'),'utf8'),mathTest)
  assert.match(await readFile(join(f.root,'math.mjs'),'utf8'),/x\+1/)
  assert.match(f.requests[1].messages.at(-1).content,/40[\s\S]+42/)
  assert.match(f.requests[3].messages.at(-1).content,/39[\s\S]+42/)
  assert.ok(events.some(e=>e.type==='continuous' && e.state.phase==='repairing'))
  assert.ok(!JSON.stringify(last).includes('AssertionError'))
})

test('normal source edits also trigger tests, even when the model claims it is already done',async t=>{
  const f=await math(t)
  const {messages}=await f.run([plan,edit('x-1','x-3'),answer,edit('x-3','x+1'),answer,review,audit])
  const last=messages.at(-1).detail.continuous
  assert.equal(last.phase,'completed')
  assert.equal(last.tests.runs,3)
  assert.equal(last.tests.fixes,1)
  assert.equal(last.tests.verified,true)
})

test('a project test replaced during approval cannot be counted or run',async t=>{
  const f=await math(t,{shell:'ask'})
  const result=await f.run([plan],{...testRun,onApproval:async e=>{
    await writeFile(join(f.root,'math.test.mjs'),mathTest.replace('42','40'))
    return f.call('decide',{id:e.id,allow:true})
  }})
  const last=result.messages.at(-1).detail.continuous
  assert.equal(last.phase,'stalled')
  assert.equal(last.tests.status,'changed')
  assert.equal(last.tests.runs,0)
})

test('stop before an automatic check persists its fingerprint and re-checks before resuming',async t=>{
  const f=await math(t,{shell:'ask'})
  const stopped=await f.run([plan],{...testRun,onApproval:()=>f.call('stop')})
  assert.equal(stopped.messages.at(-1).detail.continuous.phase,'stopped')
  await f.restart()
  const resume=await f.run([edit('x-1','x+1'),answer,review,audit],{input:{continuePlan:true}})
  assert.equal(resume.messages.at(-1).detail.continuous.phase,'completed')
  assert.deepEqual(resume.approvals,['code.test','code.test','code.test'])
})

test('automatic testing respects denial and an explicit opt-out',async t=>{
  const f=await math(t,{shell:'deny'})
  const denied=await f.run([plan],testRun)
  const state=denied.messages.at(-1).detail.continuous
  assert.equal(state.phase,'blocked')
  assert.equal(state.tests.runs,0)
  const skip=await f.run([plan,edit('x-1','x+1'),answer,review,audit],{input:{text:'Исправь math.mjs, но не запускай тесты',plain:true}})
  assert.equal(skip.messages.at(-1).detail.continuous.phase,'completed')
  assert.equal(skip.messages.some(m=>m.detail.tool==='code.test'),false)
})

test('missing tests cannot satisfy a test request',async t=>{
  const f=await fixture(t)
  const checkPlan={...plan,tasks:[{...plan.tasks[0],requiresAction:false}]}
  const {messages}=await f.run([checkPlan,answer,review],testRun)
  assert.equal(messages.at(-1).detail.continuous.tests.status,'missing')
  assert.equal(messages.at(-1).detail.continuous.phase,'stalled')
})

const incRequest={input:{plain:true,text:'Напиши функцию inc на JavaScript. Верни только исходный код без пояснений.'}}
const incSuite=JSON.stringify({name:'inc',cases:[{args:[4],expected:5},{args:[5],expected:6}]})
const wrong='function inc(n) { return n - 1 }'
const patchInc={edits:[{before:'n - 1',after:'n + 1'}]}

test('chat code is tested, corrected via real failing cases and confirmed twice, without writing the answer',async t=>{
  const f=await fixture(t,{permissions:{read:'allow',shell:'ask',write:'deny'}})
  await writeFile(join(f.root,'free-code.tests.json'),incSuite)
  const {messages,approvals}=await f.run([wrong,patchInc],incRequest)
  assert.deepEqual(approvals,['code.test','code.test','code.test'])
  assert.equal(messages.at(-1).content,wrong.replace('-','+'))
  assert.equal(messages.at(-1).detail.continuous.phase,'completed')
  const tests=messages.at(-1).detail.continuous.tests
  assert.deepEqual([tests.runs,tests.fixes,tests.passed,tests.total,tests.verified],[3,1,2,2,true])
  assert.doesNotMatch(JSON.stringify(f.requests.slice(0,1)),/free-code\.tests\.json|"expected":/)
  assert.match(f.requests[1].messages.at(-1).content,/args=\[4\] expected=5 got=3/)
  assert.equal(await f.call('checkpoint'),null)
})

test('a blocked snippet resumes with the best draft and a fresh run, without accepting substitute client source',async t=>{
  const f=await fixture(t,{permissions:{read:'allow',shell:'ask'}})
  await writeFile(join(f.root,'free-code.tests.json'),incSuite)
  const first=await f.run([wrong],{...incRequest,onApproval:e=>f.call('decide',{id:e.id,allow:false})})
  assert.equal(first.messages.at(-1).detail.continuous.phase,'blocked')
  assert.ok(!JSON.stringify(await f.call('checkpoint')).includes(wrong))
  await f.restart()
  const next=await f.run([patchInc],{input:{continuePlan:true,source:'fake'}})
  assert.equal(next.messages.at(-1).content,wrong.replace('-','+'))
  assert.equal(next.messages.at(-1).detail.continuous.tests.runs,3)
})

test('duplicate draft loop is bounded and retains an unverified answer without claiming success',async t=>{
  const f=await fixture(t,{permissions:{read:'allow',shell:'allow'}})
  await writeFile(join(f.root,'free-code.tests.json'),incSuite)
  const {messages}=await f.run([wrong,{},wrong,{},wrong,{}],incRequest)
  const last=messages.at(-1)
  assert.equal(last.role,'error')
  assert.equal(last.detail.continuous.phase,'stalled')
  assert.equal(last.detail.continuous.tests.runs,1)
  assert.equal(last.detail.draft,wrong)
})

test('failed edits report the parser diagnostic and keep the score of the saved, better draft',async t=>{
  const f=await fixture(t,{permissions:{read:'allow',shell:'allow'}})
  await writeFile(join(f.root,'free-code.tests.json'),incSuite)
  const first='function inc(n) { return 5 }'
  const broken={edits:[{before:'return 5',after:'return )'}]}
  const {messages}=await f.run([first,broken,wrong,{},wrong,{}],incRequest)
  const last=messages.at(-1)
  assert.equal(last.detail.continuous.phase,'stalled')
  assert.equal(last.detail.draft,first)
  const result=last.detail.continuous.tests
  assert.deepEqual([result.passed,result.failures,result.verified,result.runs],[1,1,false,3])
  assert.match(f.requests[2].messages.at(-1).content,/SyntaxError.*line 1/)
  assert.match(f.requests[2].messages.at(-1).content,/Best implementation:\nfunction inc\(n\) { return 5 }/)
})

test('a single fenced JavaScript response is checked as source without the Markdown delimiters',async t=>{
  const f=await fixture(t,{permissions:{read:'allow',shell:'allow'}})
  await writeFile(join(f.root,'free-code.tests.json'),incSuite)
  const source='function inc(n) { return n + 1 }'
  const {messages}=await f.run(['```javascript\n'+source+'\n```'],incRequest)
  const last=messages.at(-1)
  assert.equal(last.content,source)
  assert.equal(last.detail.continuous.tests.verified,true)
})

test('an existing green suite and file listing cannot prove the requested feature is implemented',async t=>{
  const f=await math(t)
  await writeFile(join(f.root,'math.mjs'),'export const inc=x=>x+1')
  const {messages}=await f.run([plan,{tool:'files.list',args:{}},answer,review,answer,review,answer,review],
    {input:{text:'Добавь новую функцию и запусти тесты',plain:true}})
  const state=messages.at(-1).detail.continuous
  assert.equal(state.phase,'stalled')
  assert.equal(state.tests.verified,true)
  assert.ok(!state.changedSource)
})

test('explicit test requests cannot silently lose all checks when project context is disabled',async t=>{
  const f=await fixture(t,{projectContext:false})
  const {messages}=await f.run([plan],testRun)
  const state=messages.at(-1).detail.continuous
  assert.equal(state.phase,'stalled')
  assert.equal(state.tests.status,'blocked')
  assert.equal(state.tests.runs,0)
})

test('declining writes and test execution applies to model-issued tools as well',async t=>{
  const f=await math(t)
  const {messages}=await f.run([plan,edit('x-1','x+1')],{input:{text:'Посмотри math.mjs без правок',plain:true}})
  assert.equal(messages.at(-1).detail.continuous.phase,'stalled')
  assert.equal(await readFile(join(f.root,'math.mjs'),'utf8'),'export const inc=x=>x-1')
})

test('a replaced snippet suite cannot pass after a restart',async t=>{
  const f=await fixture(t,{permissions:{read:'allow',shell:'ask'}})
  const file=join(f.root,'free-code.tests.json')
  await writeFile(file,incSuite)
  await f.run([wrong],{...incRequest,onApproval:()=>f.call('stop')})
  await writeFile(file,incSuite.replace('"expected":5','"expected":3'))
  await f.restart()
  const resume=await f.run([],{input:{continuePlan:true}})
  assert.equal(resume.messages.at(-1).detail.continuous.tests.status,'changed')
  assert.equal(resume.approvals.length,0)
})
