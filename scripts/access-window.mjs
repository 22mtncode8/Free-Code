// Isolated integration check. Local HTML, fresh browser profile, no OS input,
// desktop capture, model downloads, user configuration or external services.
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {relay} from '../telegram/server.mjs'
import {openStore} from '../src/store.mjs'
import {API} from '../src/api.mjs'
import {context} from '../src/assistant.mjs'
import {rememberModels} from '../src/model-access.mjs'
import {capability} from '../public/capabilities.mjs'
import {page,shutdownWorkbench} from '../src/plugins/workbench/browser.mjs'

const home=await mkdtemp(join(tmpdir(),'fc-window-fixture-'))
const server=createServer((req,res)=>{
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'})
  res.end('<!doctype html><title>Free Code local fixture</title><input id="field"><button id="submit">OK</button><output id="result"></output>'+
    '<script>document.getElementById("submit").onclick=()=>document.getElementById("result").textContent="accepted-"+document.getElementById("field").value</script>')
})
let store,api
const phone=relay({file:':memory:',call:async()=>{}})
try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  store=await openStore(home,{projectContext:false,permissions:{web:'allow',browser:'allow',launch:'allow',write:'allow'}})
  api=new API(store,async()=>assert.fail('this fixture must not run a real model'))
  store.set('installed',['files','code','web'])
  const chat=store.chats()[0]
  const signal=AbortSignal.timeout(90000)
  const agent=api.telegram
  const owner=123
  agent.request=(_,route,input)=>phone.request(route,input)
  const pc=await agent.pair('https://example.org')
  phone.bind(owner,pc.code)
  const tick=async()=>{clearTimeout(agent.timer);await agent.poll(agent.controller.signal);clearTimeout(agent.timer)}
  await tick()
  await agent.confirm(owner,pc.device)
  agent.access({project:chat.project,tasks:true})
  await tick()
  await tick()
  async function remote(tool,args) {
    phone.act(owner,'task','/run '+tool+' '+JSON.stringify(args))
    await tick()
    let approved=0
    while(agent.busy) {
      signal.throwIfAborted()
      for(const event of agent.status().events) {
        assert.equal(event.owner,owner)
        assert.equal(event.call.tool,tool)
        assert.deepEqual(event.call.args,args)
        api.agent.approvals.decide(event.id,true)
        approved++
      }
      await delay(10)
    }
    await agent.job
    assert.equal(approved,1)
    const result=store.messages(chat.id).at(-1)
    assert.equal(result.detail.tool,tool)
    assert.ok(!result.detail.failed,result.content)
    await tick()
  }
  const profiles=[['basic',2e9],['medium',7e9],['top',32e9]]
  rememberModels(store,store.config().model,profiles.map(([name,parameterCount])=>({name,parameterCount})))
  for(const [name] of profiles) {
    await api.call({op:'settings',patch:{model:{model:name}}},signal)
    assert.equal(capability(store.config().model),name)
    const ctx=context(store,chat,signal)
    await page(ctx,true,true)
    const execute=(tool,args)=>api.agent.execute({tool,args},ctx,()=>{})
    const file=name+'.txt'
    await execute('files.create',{path:file,content:'before'})
    await execute('code.edit',{path:file,before:'before',after:name})
    assert.equal(await readFile(join(ctx.root,file),'utf8'),name)
    await execute('web.open',{url:'http://127.0.0.1:'+server.address().port+'/'})
    await execute('web.type',{selector:'#field',text:name})
    await execute('web.click',{selector:'#submit'})
    const result=await execute('web.read',{})
    assert.equal(result.title,'Free Code local fixture')
    assert.ok(result.text.includes('accepted-'+name))
    await remote('code.edit',{path:file,before:name,after:name+'-phone'})
    assert.equal(await readFile(join(ctx.root,file),'utf8'),name+'-phone')
    await remote('web.type',{selector:'#field',text:'-phone'})
    await remote('web.click',{selector:'#submit'})
    assert.ok((await execute('web.read',{})).text.includes('accepted-'+name+'-phone'))
    await execute('web.close',{})
    console.log(name+' · local and simulated Telegram edit, isolated Chromium input, click and readback passed')
  }
} finally {
  await shutdownWorkbench()
  await api?.previews.close()
  api?.telegram.stop()
  await api?.telegram.job
  phone.close()
  store?.close()
  server.close()
  server.closeAllConnections()
  await rm(home,{recursive:true,force:true,maxRetries:4})
}
