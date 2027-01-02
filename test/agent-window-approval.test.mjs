import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { API } from '../src/api.mjs'
import { context } from '../src/assistant.mjs'
import { openStore } from '../src/store.mjs'

const windows=process.platform==='win32'
const call={tool:'terminal.openPython',args:{path:'chess/main.py'}}
async function fixture(t,read='allow') {
  const home=await mkdtemp(path.join(tmpdir(),'fc-gui-approval-'))
  const store=await openStore(home,{mode:'agent',model:{model:'tiny',parameterCount:2e9,context:4096},
    permissions:{read,shell:'allow',launch:'allow'}})
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true})})
  store.set('installed',['terminal','files'])
  const api=new API(store,undefined,undefined,{onUpdate:()=>assert.fail('unexpected install')})
  const ctx=context(store,store.chats()[0],AbortSignal.timeout(10000))
  const approvals=[]
  let planned=false,started=false,guard,stopped=false
  const sha='a'.repeat(64)
  const manager=api.agent.pythonWindows={
    get active(){return started&&!stopped},
    plan:async(c,args)=>{
      assert.deepEqual(args,call.args)
      planned=true
      return {binary:{file:'C:\\Python\\python.exe'},request:{input:args.path},args:['-B',args.path],cwd:c.root,sha}
    },
    start:async(c,plan,check)=>{
      assert.equal(plan.sha,sha)
      check()
      guard=check
      started=true
      return manager.status(c.projectId)
    },
    status:id=>started && id===ctx.projectId && !stopped?{path:call.args.path,started,windowVerified:true}:null,
    stop:async id=>{assert.equal(id,ctx.projectId);stopped=true;return true}
  }
  const run=(allow=true,patch={})=>api.agent.execute(call,{...ctx,...patch},event=>{
    if(event.type==='approval'){
      approvals.push(event)
      api.agent.approvals.decide(event.id,allow)
    }
  })
  return {api,store,ctx,approvals,run,manager,planned:()=>planned,guard:()=>guard()}
}

test('the GUI always needs one PC confirmation including binary, class of access, hash and path',{skip:!windows},async t=>{
  const {api,store,ctx,approvals,run,guard}=await fixture(t)
  const output=await run()
  assert.equal(approvals.length,1)
  assert.deepEqual(approvals[0].permissions,['read','shell','launch'])
  assert.deepEqual(approvals[0].call.args,{path:call.args.path,args:['-B',call.args.path],
    interpreter:'C:\\Python\\python.exe',cwd:ctx.root,sha256:'a'.repeat(64)})
  assert.deepEqual(output,{path:call.args.path,started:true,windowVerified:true})
  assert.equal((await api.call({op:'pythonWindows'}))[0].path,call.args.path)
  await assert.rejects(api.installUpdate(),/окна Python/)
  store.set('installed',['files'])
  assert.throws(guard,/разрешения/)
  assert.equal(await api.call({op:'stopPythonWindow',project:ctx.projectId}),true)
  assert.deepEqual(api.state().pythonWindows,[])
})

test('denial prevents execution and denied read prevents even looking at the script',{skip:!windows},async t=>{
  for(const read of ['allow','ask','deny']){
    const {manager,run,planned,approvals}=await fixture(t,read)
    await assert.rejects(run(false),/отклонили|недоступен/)
    assert.equal(planned(),read==='allow')
    assert.equal(manager.active,false)
    if(read==='ask')assert.equal(approvals[0].call.tool,'files.read')
  }
})

test('phone commands and background continuous tasks cannot start a managed Python window',async t=>{
  const {run,manager,approvals,planned}=await fixture(t)
  for(const patch of [{telegram:true},{checkPlan:()=>true}])await assert.rejects(run(true,patch),/недоступен/)
  assert.equal(planned(),false)
  assert.equal(manager.active,false)
  assert.equal(approvals.length,0)
})
