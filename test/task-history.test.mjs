import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm,unlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,basename} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {openStore} from '../src/store.mjs'
import {API} from '../src/api.mjs'
import {context} from '../src/assistant.mjs'
import {TaskJournal,taskSteps} from '../src/task-journal.mjs'
import {lineDiff,inverseEdit} from '../src/history-diff.mjs'
import {verifyResume} from '../src/history-task.mjs'

async function fixture(t) {
  const home=await mkdtemp(join(tmpdir(),'fc-task-history-'))
  let api,store,chat,root
  const responses=[],decisions=[]
  let requests=0
  async function restart() {
    await api?.previews.close()
    store?.close()
    store=await openStore(home,{model:{model:'fixture:9b',context:8192},projectContext:false,
      permissions:{write:'allow',read:'allow',remove:'allow',shell:'allow'}})
    api=new API(store,async(model,messages,token,signal)=>{
      requests++
      assert.ok(responses.length,'unexpected model request')
      const next=responses.shift()
      if(typeof next==='function') return next(signal)
      return typeof next==='string'?next:JSON.stringify(next)
    })
    chat??=store.chats()[0].id
    root=store.project(store.chat(chat).project).root
  }
  t.after(async()=>{
    await api?.previews.close()
    store?.close()
    await rm(home,{recursive:true,force:true,maxRetries:3})
  })
  await restart()
  const call=(op,input={})=>api.call({op,chat,...input},AbortSignal.timeout(10000))
  const run=async input=>{
    const messages=[]
    await api.stream({op:'run',chat,...input},event=>{
      if(event.type==='approval') {
        decisions.push(event.call.tool)
        api.agent.approvals.decide(event.id,true)
      }
      if(event.type==='message') messages.push(event.message)
    },AbortSignal.timeout(10000))
    return messages
  }
  const ctx=()=>context(store,store.chat(chat),AbortSignal.timeout(10000))
  function begin(content='Сверь файлы и закончи работу') {
    const {seq}=store.add(chat,'user',content)
    const journal=new TaskJournal(store.db,seq,{resumable:true})
    const invoke=(tool,args)=>api.agent.execute({tool,args},{...ctx(),journal},()=>{})
    return {seq,journal,invoke}
  }
  return {home,chat,root,restart,call,run,begin,ctx,responses,decisions,get api(){return api},get store(){return store},get requests(){return requests}}
}

test('line diff keeps original line numbers, duplicate lines, newline changes and bounded output',()=>{
  const delta=lineDiff('same\nx\nsame\nz\n','same\ny\nsame\nz')
  assert.equal(delta.added,2)
  assert.equal(delta.removed,2)
  assert.deepEqual(delta.rows.filter(r=>r.kind==='+').map(r=>[r.b,r.text]),[[2,'y'],[4,'z']])
  assert.equal(lineDiff('a\n','a\n').removed,0)
  assert.equal(lineDiff('a\n'.repeat(10000),'b\n'.repeat(10000)).truncated,true)
  assert.equal(lineDiff('','x'.repeat(5000)).rows[0].text.length,2000)
})

test('normal API writes have a durable task revision, diff and scoped undo, isolated from other chats',async t=>{
  const f=await fixture(t)
  const messages=await f.run({text:'/run files.create {"path":"hello.txt","content":"one\\ntwo\\n"}'})
  const user=messages[0], receipt=messages.at(-1)
  assert.ok(receipt.detail.revision)
  const {files,steps,status}=await f.call('taskHistory',{seq:receipt.seq})
  assert.equal(status,'done')
  assert.deepEqual(files.map(r=>[r.name,r.kind]),[['hello.txt','create']])
  assert.deepEqual(steps.map(s=>[s.tool,s.status]),[['files.create','done']])
  assert.equal(JSON.stringify(steps).includes('hello.txt'),false)
  const diff=await f.call('taskDiff',{seq:user.seq,path:'hello.txt'})
  assert.equal(diff.added,2)
  await assert.rejects(f.call('taskDiff',{seq:user.seq,path:'../private.txt'}))
  const other=f.store.createChat(f.store.chat(f.chat).project)
  await assert.rejects(f.call('taskHistory',{chat:other.id,seq:user.seq}))
  await assert.rejects(f.call('restoreTask',{chat:other.id,seq:user.seq}))
  await f.restart()
  assert.equal(await f.call('unfinished'),null)
  await f.call('restoreTask',{seq:user.seq,expected:['hello.txt']})
  await assert.rejects(readFile(join(f.root,'hello.txt')),{code:'ENOENT'})
  assert.equal((await f.call('taskHistory',{seq:user.seq})).restored,1)
  await assert.rejects(f.call('restoreTask',{seq:user.seq}))
})

test('multi-file checkpoint protects later manual edits and previews the original task result',async t=>{
  const f=await fixture(t)
  const a=join(f.root,'a.txt'),b=join(f.root,'b.txt')
  await writeFile(a,'base\n')
  const {seq,invoke,journal}=f.begin()
  await invoke('code.edit',{path:'a.txt',before:'base',after:'first'})
  await invoke('code.edit',{path:'a.txt',before:'first',after:'final'})
  await invoke('files.create',{path:'b.txt',content:'created'})
  journal.finish('done')
  await writeFile(a,'manual\n')
  const report=await f.call('taskHistory',{seq})
  assert.deepEqual(report.files.map(r=>r.status),['changed','ready'])
  const diff=await f.call('taskDiff',{seq,path:'a.txt'})
  assert.deepEqual(diff.rows.map(r=>r.text),['base','final'])
  await assert.rejects(f.call('restoreTask',{seq}),/изменился/)
  assert.equal(await readFile(b,'utf8'),'created')
  await assert.rejects(f.call('restoreTask',{seq,safeOnly:true,expected:['a.txt','b.txt']}),/Список/)
  assert.deepEqual(await f.call('restoreTask',{seq,safeOnly:true,expected:['b.txt']}),['b.txt'])
  assert.equal(await readFile(a,'utf8'),'manual\n')
  await assert.rejects(readFile(b),{code:'ENOENT'})
})

test('a later edit to a moved file excludes the entire move chain, including earlier edits',async t=>{
  const f=await fixture(t)
  const {seq,invoke,journal}=f.begin()
  await invoke('files.create',{path:'one',content:'a'})
  await invoke('files.move',{from:'one',to:'two'})
  await invoke('files.move',{from:'two',to:'three'})
  journal.finish('done')
  await writeFile(join(f.root,'three'),'manual')
  const report=await f.call('taskHistory',{seq})
  assert.deepEqual(report.files.map(r=>r.status),['linked','linked','changed'])
  await assert.rejects(f.call('restoreTask',{seq,safeOnly:true}))
  assert.equal(await readFile(join(f.root,'three'),'utf8'),'manual')
})

test('a crash after writing but before the chat receipt preserves undo, verifies every file and rejects stale recovery',async t=>{
  const f=await fixture(t)
  const {seq,invoke}=f.begin()
  await invoke('files.create',{path:'first.txt',content:'one'})
  await invoke('files.create',{path:'second.txt',content:'two'})
  await f.restart()
  assert.equal((await f.call('unfinished')).seq,seq)
  await verifyResume(f.store,f.ctx(),seq)
  await writeFile(join(f.root,'first.txt'),'manual')
  await assert.rejects(verifyResume(f.store,f.ctx(),seq),/изменены/)
  const messages=await f.run({recoverTask:seq,text:'/run files.create {"path":"evil","content":"x"}'})
  assert.equal(messages.at(-1).role,'error')
  assert.equal(f.requests,0)
  await assert.rejects(readFile(join(f.root,'evil')),{code:'ENOENT'})
  await f.call('restoreTask',{seq,safeOnly:true,expected:['second.txt']})
  assert.equal(await readFile(join(f.root,'first.txt'),'utf8'),'manual')
  f.store.add(f.chat,'user','Independent task')
  assert.equal(await f.call('unfinished'),null)
  await assert.rejects(f.run({recoverTask:seq}))
})

test('normal recovery uses the stored task, keeps its original ID, then clears the recovery card',async t=>{
  const f=await fixture(t)
  const {seq,invoke}=f.begin('Оцени текущее состояние')
  await invoke('files.create',{path:'result.txt',content:'ok'})
  await f.restart()
  f.responses.push('Работа завершена.')
  const messages=await f.run({recoverTask:seq,text:'/run files.trash {"path":"result.txt"}'})
  assert.equal(messages.at(-1).role,'assistant',JSON.stringify(messages))
  assert.equal(f.store.messages(f.chat).filter(m=>m.role==='user').length,1)
  assert.equal(await f.call('unfinished'),null)
  assert.equal(await readFile(join(f.root,'result.txt'),'utf8'),'ok')
  assert.equal((await f.call('taskHistory',{seq})).status,'done')
  await assert.rejects(f.run({recoverTask:seq}))
})

test('resume prevents duplicate or unknown external actions without retaining private arguments',async t=>{
  const f=await fixture(t)
  const {seq,journal}=f.begin()
  const call={tool:'terminal.run',args:{command:'private-command',args:['private text']}}
  const same={tool:call.tool,args:{args:call.args.args,command:call.args.command}}
  let invocations=0
  await journal.perform(call,['shell'],async()=>{invocations++;return {exitCode:0}})
  const interrupted={tool:'web.click',args:{index:7}}
  await assert.rejects(journal.perform(interrupted,['web'],()=>{throw Error('interrupted')}))
  await f.restart()
  const resumed=new TaskJournal(f.store.db,seq,{resuming:true,resumable:true})
  assert.throws(()=>resumed.review(same,['shell']),/уже выполнен/)
  assert.throws(()=>resumed.review(interrupted,['web']),/неизвестен/)
  assert.ok(resumed.review({tool:'web.click',args:{index:8}},['web']))
  assert.equal(resumed.review({tool:'files.read',args:{path:'ok'}},['read']),false)
  assert.equal(f.begin().journal.review(same,['shell']),false)
  assert.equal(invocations,1)
  assert.ok(!JSON.stringify(taskSteps(f.store.db,seq)).includes('private'))
})

test('legacy chat revisions work without task tables or after snapshots and preserve later edits',async t=>{
  const f=await fixture(t)
  const {seq,invoke}=f.begin()
  const result=await invoke('files.create',{path:'old.txt',content:'original'})
  f.store.add(f.chat,'tool','created',{tool:'files.create',revision:result.revision,path:'old.txt'})
  await unlink(join(f.home,'history',f.store.chat(f.chat).project,result.revision+'.after'))
  f.store.db.exec('DROP TABLE task_edits; DROP TABLE task_steps; DROP TABLE task_runs')
  await f.restart()
  assert.equal((await f.call('taskHistory',{seq})).status,'legacy')
  assert.equal((await f.call('taskDiff',{seq,path:'old.txt'})).rows[0].text,'original')
  await writeFile(join(f.root,'old.txt'),'manual')
  await assert.rejects(f.call('taskDiff',{seq,path:'old.txt'}))
  await assert.rejects(f.call('restoreTask',{seq}))
  assert.equal(await readFile(join(f.root,'old.txt'),'utf8'),'manual')
})

test('abrupt process exit after a write but before its receipt preserves review and prevents duplicate execution',async t=>{
  const f=await fixture(t)
  const script=fileURLToPath(new URL('../scripts/history-crash-fixture.mjs',import.meta.url))
  await assert.rejects(promisify(execFile)(process.execPath,[script,basename(f.home)],{windowsHide:true,timeout:20000}),{code:71})
  await f.restart()
  const pending=await f.call('unfinished')
  const history=await f.call('taskHistory',{seq:pending.seq})
  assert.equal(history.steps[0].status,'started')
  assert.equal(history.files[0].status,'ready')
  const resumed=new TaskJournal(f.store.db,pending.seq,{resuming:true,resumable:true})
  const call={tool:'files.create',args:{path:'interrupted.txt',content:'already saved'}}
  assert.throws(()=>resumed.review(call,['write']),/неизвестен/)
  assert.equal(await readFile(join(f.root,'interrupted.txt'),'utf8'),'already saved')
  await f.call('restoreTask',{seq:pending.seq})
  await assert.rejects(readFile(join(f.root,'interrupted.txt')),{code:'ENOENT'})
})

test('inverse edit never matches repeated, overlapping or ambiguous lines',()=>{
  assert.equal(inverseEdit('a\nb\nc\n','a\nchanged\nc\n','a\nmanual\nc\n'),null)
  assert.equal(inverseEdit('a\nb\nc\n','a\nchanged\nc\n','a\nchanged\nc\nchanged\n'),null)
  assert.equal(inverseEdit('a\nb\nc\n','a\nc\n','a\nc\nmanual\n'),null)
  assert.equal(inverseEdit('a\nb\nc\n','a\nchanged\nc\n','manual\nchanged\nmanual\n'),null)
  assert.equal(inverseEdit('a\nb\nc\n','a\nchanged\nc\n','manual\nchanged\nc\n'),'manual\nb\nc\n')
})

test('explicit inverse edit preserves independent manual lines, detects stale previews and creates an undo revision',async t=>{
  const f=await fixture(t)
  const file=join(f.root,'main.txt')
  await writeFile(file,'A\nbefore\nZ\n')
  const {seq,invoke,journal}=f.begin()
  await invoke('code.edit',{path:'main.txt',before:'before',after:'after'})
  journal.finish('done')
  await writeFile(file,'A\nafter\nZ\nmanual\n')
  const first=await f.call('taskHistory',{seq})
  assert.equal(first.files[0].status,'separate')
  const undo=ticket=>f.call('restoreTask',{seq,ticket,safeOnly:true,merge:true,expected:['main.txt']})
  await assert.rejects(f.call('restoreTask',{seq,safeOnly:true}))
  await writeFile(file,'A\nafter\nZ\nmanual 2\n')
  await assert.rejects(undo(first.ticket),/изменились/)
  const fresh=await f.call('taskHistory',{seq})
  assert.deepEqual(await undo(fresh.ticket),['main.txt'])
  assert.equal(await readFile(file,'utf8'),'A\nbefore\nZ\nmanual 2\n')
  assert.equal((await f.call('taskHistory',{seq})).restored,1)
  const project=f.store.chat(f.chat).project
  const inverse=(await f.call('revisions',{project})).entries.find(r=>!r.restored)
  await f.call('restore',{id:inverse.id})
  assert.equal(await readFile(file,'utf8'),'A\nafter\nZ\nmanual 2\n')
})

test('executor blocks identical external calls on recovery and requires explicit review for a new one',async t=>{
  const f=await fixture(t)
  const {seq,journal}=f.begin()
  const call={tool:'terminal.run',args:{command:'fixture-only',args:['a']}}
  await journal.perform(call,['shell'],async()=>({exitCode:0}))
  await f.restart()
  let calls=0
  const agent=f.api.agent
  agent.catalog=agent.catalog.map(plugin=>plugin.id!=='terminal'?plugin:{...plugin,tools:plugin.tools.map(tool=>
    tool.name==='terminal.run'?{...tool,run:async()=>{calls++;return {exitCode:0}}}:tool)})
  f.store.set('installed',[...f.store.get('installed'),'terminal'])
  const scope={...f.ctx(),journal:new TaskJournal(f.store.db,seq,{resuming:true,resumable:true})}
  const approvals=[]
  const send=event=>{
    if(event.type==='approval') {
      approvals.push(event.call.tool)
      agent.approvals.decide(event.id,true)
    }
  }
  await assert.rejects(agent.execute(call,scope,send),/уже выполнен/)
  assert.equal(calls,0)
  assert.equal(approvals.length,0)
  await agent.execute({tool:call.tool,args:{...call.args,args:['b']}},scope,send)
  assert.equal(calls,1)
  assert.deepEqual(approvals,['terminal.run'])
})

test('no spurious recovery after a complete answer or for a manual action, but partial replies remain recoverable',async t=>{
  const f=await fixture(t)
  f.begin()
  f.store.add(f.chat,'assistant','Done')
  assert.equal(await f.call('unfinished'),null)
  const seq=f.store.add(f.chat,'user','private operation',{manual:true}).seq
  new TaskJournal(f.store.db,seq)
  assert.equal(await f.call('unfinished'),null)
  const pending=f.begin()
  f.store.add(f.chat,'assistant','Partial',{stopped:true})
  await f.restart()
  assert.equal((await f.call('unfinished')).seq,pending.seq)
})
