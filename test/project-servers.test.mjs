import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { startServer } from '../src/server.mjs'
import { shortcut } from '../src/shortcuts.mjs'

async function fixture(t) {
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-servers-'))
  const server=await startServer({home,seed:{mode:'agent'},generate:async()=>assert.fail('unexpected generation')})
  const {store,agent}=server.api
  const {root,id}=store.projects()[0]
  const chat=store.chats()[0].id
  let closed=false
  const close=async()=>{if(!closed) {closed=true;await server.close()}}
  t.after(async()=>{await close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  const put=(name,data)=>writeFile(path.join(root,name),data)
  await put('server.mjs',`import http from 'node:http'
    http.createServer((req,res)=>res.end(process.argv[2]||'direct')).listen(Number(process.env.PORT),process.env.HOST)`)
  const pages=[],approvals=[]
  agent.servers.launch=async url=>{
    pages.push({url,body:await (await fetch(url)).text()})
  }
  async function run(text) {
    await agent.run({chat,text,plain:true},event=>{
      if(event.type==='approval') {
        approvals.push(event.call.tool)
        agent.approvals.decide(event.id,false)
      }
    },AbortSignal.timeout(20000))
    assert.deepEqual(approvals,[])
    return store.messages(chat).at(-1)
  }
  return {run,put,store,close,pages,current:()=>agent.servers.active.get(id)}
}

test('npm launch shortcut accepts exact requests only',()=>{
  assert.equal(shortcut('Запусти проект через npm run dev').args.script,'dev')
  assert.equal(shortcut('npm start').args.script,'start')
  for (const text of ['npm run build','npm start && dir','npm run dev -- --host','Объясни npm start','не запускай сервер'])
    assert.notEqual(shortcut(text)?.tool,'server.run')
})

test('server launch respects denials and missing scripts',async t=>{
  const f=await fixture(t)
  assert.equal((await f.run('npm run dev')).role,'error')
  f.store.configure({permissions:{shell:'deny'}})
  assert.equal((await f.run('Запусти сервер')).role,'error')
  assert.equal(f.current(),undefined)
  assert.equal(f.pages.length,0)
})

test('direct Node server is reused and stops on shutdown',{skip:!process.env.FREE_CODE_TEST_NATIVE},async t=>{
  const f=await fixture(t)
  const result=await f.run('Запусти сервер')
  assert.equal(result.detail.tool,'server.run',result.content)
  const item=f.current()
  await f.run('Запусти сервер')
  assert.equal(item,f.current())
  assert.equal(f.pages[0].body,'direct')
  await f.close()
  await assert.rejects(fetch(item.url))
})

test('npm start, restart, dev and stop use the selected project without extra prompts',{skip:!process.env.FREE_CODE_TEST_NATIVE},async t=>{
  const f=await fixture(t)
  await f.put('package.json',JSON.stringify({scripts:{prestart:'node -e "process.exit(1)"',
    start:'node server.mjs start',dev:'node server.mjs dev'}}))
  const result=await f.run('npm start')
  assert.equal(result.detail.tool,'server.run',result.content)
  const first=f.current()
  await f.run('Перезапусти сервер')
  assert.notEqual(first,f.current())
  await f.run('Запусти проект')
  assert.deepEqual(f.pages.map(p=>p.body),['start','start','dev'])
  const dev=f.current()
  await f.run('Останови сервер')
  assert.equal(f.current(),undefined)
  await assert.rejects(fetch(dev.url))
})
