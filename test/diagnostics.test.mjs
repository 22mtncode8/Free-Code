import assert from 'node:assert/strict'
import { mkdtemp, realpath, readFile, writeFile, rm, link } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { paths } from '../src/paths.mjs'
import { detectChecks, runCheck } from '../src/diagnostics.mjs'
import { unityReport } from '../src/diagnostics/commands.mjs'
import { serveGame } from '../src/diagnostics/local.mjs'
import { page, shutdownWorkbench } from '../src/plugins/workbench/browser.mjs'

async function project(t) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'free-code-check-')))
  t.after(() => rm(root,{recursive:true,force:true,maxRetries:3}))
  const ctx = {root, ...paths(root), settings:{}, signal:new AbortController().signal, chatId:'regular-browser'}
  ctx.add = async (name,data) => writeFile(await ctx.output(name),data,{flag:'wx'})
  return ctx
}

test('discovery only reads, respects runner priority and rejects stale or forged plans', async t => {
  const ctx = await project(t)
  assert.deepEqual(await detectChecks(ctx),[])
  await ctx.add('index.html','<canvas></canvas>')
  await ctx.add('package.json',JSON.stringify({scripts:{test:'node --test',playtest:'node test-game.js'}}))
  const plans = await detectChecks(ctx)
  assert.equal(plans.length,2)
  assert.deepEqual(plans.map(p=>p.kind).sort(),['playtest','test'])
  const plan=plans.find(p=>p.kind==='playtest')
  assert.deepEqual(plan.permissions,['read','shell'])
  assert.match(plan.label,/npm run playtest/)
  assert.equal((await runCheck({...plan,permissions:['read']},ctx)).ok,null)
  await writeFile(await ctx.input('package.json'),JSON.stringify({scripts:{playtest:'node changed.js'}}))
  const stale=await runCheck(plan,ctx)
  assert.equal(stale.ok,null)
  assert.match(stale.summary,/изменил/i)
  await assert.rejects(detectChecks({...ctx,signal:AbortSignal.abort()}),{name:'AbortError'})
  await assert.rejects(runCheck(plan,{...ctx,signal:AbortSignal.abort()}),{name:'AbortError'})
})

test('node --test runs a local failing test and detects a passing rerun', async t => {
  const ctx=await project(t)
  await ctx.add('test/case.test.mjs',"import { test } from 'node:test'; test('jump',()=>{throw Error('missing floor')})")
  const [plan]=await detectChecks(ctx)
  assert.equal(plan.kind,'test')
  assert.match(plan.label,/node --test/)
  const result=await runCheck(plan,ctx)
  assert.equal(result.ok,false)
  assert.match(result.summary,/missing floor/)
  assert.ok(Buffer.byteLength(JSON.stringify(result))<6000)
  await writeFile(await ctx.input('test/case.test.mjs'),"import { test } from 'node:test'; test('jump',()=>{})")
  assert.equal((await runCheck(plan,ctx)).ok,true)
  await writeFile(await ctx.input('test/case.test.mjs'),"import { test } from 'node:test'; test.skip('jump',()=>{})")
  assert.equal((await runCheck(plan,ctx)).ok,null)
})

test('playtest configuration rejects hidden paths, executable fields and unsupported keys',async t=>{
  const ctx=await project(t)
  await ctx.add('.local/index.html','private')
  await ctx.add('index.html','<canvas></canvas>')
  await ctx.add('free-code.playtest.json','{}')
  for (const data of [{keys:['alt+f4']},{command:'fake'},{entry:'.local/index.html'},{entry:'../index.html'},{waitMs:45000}]) {
    await writeFile(await ctx.input('free-code.playtest.json'),JSON.stringify(data))
    const [plan]=await detectChecks(ctx)
    assert.equal(plan.kind,'unavailable')
    assert.equal((await runCheck(plan,ctx)).ok,null)
  }
})

test('abort ends a running Node test and its child process', {timeout:14000},async t=>{
  const ctx=await project(t)
  await ctx.add('loop.test.mjs',"import {writeFileSync} from 'node:fs'; writeFileSync('ready.txt',String(process.pid)); setInterval(()=>{},1000)")
  const [plan]=await detectChecks(ctx)
  const controller=new AbortController()
  const pending=runCheck(plan,{...ctx,signal:controller.signal})
  try {
    for(let i=0;i<100;i++) {
      if (await ctx.input('ready.txt').catch(()=>null)) break
      await new Promise(resolve=>setTimeout(resolve,50))
    }
    const pid=Number(await readFile(await ctx.input('ready.txt'),'utf8'))
    assert.ok(pid>1 && pid!==process.pid)
    controller.abort()
    await assert.rejects(pending,{name:'AbortError'})
    // The test runner can exit just before the OS reaps its child.
    // Wait for that PID to disappear, but still fail on a surviving process.
    for(let i=0;i<40;i++) {
      try { process.kill(pid,0) }
      catch (error) {
        assert.equal(error.code,'ESRCH')
        return
      }
      await new Promise(resolve=>setTimeout(resolve,25))
    }
    assert.fail('The test process survived cancellation')
  } finally {controller.abort()}
})

test('playtest is explicit for other engines and never reports a missing runner as a pass',async t=>{
  const ctx=await project(t)
  await ctx.add('scene.rbxlx','<roblox/>')
  const [empty]=await detectChecks(ctx)
  assert.equal(empty.kind,'unavailable')
  assert.equal((await runCheck(empty,ctx)).ok,null)
  await ctx.add('package.json',JSON.stringify({scripts:{playtest:'node check.mjs'}}))
  await ctx.add('check.mjs',"console.log('10 passing, test stage complete')")
  const [plan]=await detectChecks(ctx)
  assert.equal(plan.kind,'playtest')
  const result=await runCheck(plan,ctx)
  assert.equal(result.ok,true,result.summary)
  assert.match(result.summary,/test stage complete/)
})

test('Unity uses PlayMode with an editor and validates actual NUnit evidence', async t=>{
  const ctx=await project(t)
  ctx.settings.unityPath=path.join(ctx.root,'missing','Unity.exe')
  await ctx.add('ProjectSettings/ProjectVersion.txt','m_EditorVersion: 6000.0.5f1')
  const [plan]=await detectChecks(ctx)
  assert.equal(plan.kind,'unity')
  assert.ok(plan.permissions.includes('shell') && plan.permissions.includes('write'))
  assert.match(plan.label,/PlayMode/)
  assert.equal((await runCheck(plan,ctx)).ok,null)
  assert.equal(unityReport('<test-run result="Passed" passed="2" failed="0"></test-run>',0).ok,true)
  assert.equal(unityReport('<test-run result="Passed" passed="0" failed="0"></test-run>',0).ok,null)
  assert.equal(unityReport('no results',0).ok,null)
  const failed=unityReport('<test-run result="Failed" passed="1" failed="1"><test-case fullname="Game.Jump" result="Failed"><failure><message><![CDATA[no floor]]></message></failure></test-case></test-run>',2)
  assert.equal(failed.ok,false)
  assert.match(failed.summary,/Game.Jump/)
  assert.match(failed.summary,/no floor/)
})

test('loopback serves only authorized web assets in the selected folder and rejects extra links',async t=>{
  const ctx=await project(t)
  await ctx.add('client/index.html','<canvas></canvas>')
  await ctx.add('client/level.js','window.test=true')
  await ctx.add('client/.local/key.js','private')
  await ctx.add('client/secret.json','private')
  await ctx.add('client/node_modules/abc.js','private')
  await ctx.add('different.js','different')
  await link(await ctx.input('different.js'),await ctx.output('client/linked.js'))
  const site=await serveGame(ctx,'client/index.html')
  t.after(()=>site.close())
  assert.equal((await fetch(site.origin)).status,403)
  const get=async name=>fetch(site.origin+name,{headers:site.headers})
  assert.equal(await (await get('/')).text(),'<canvas></canvas>')
  assert.equal(await (await get('/level.js?b=1')).text(),'window.test=true')
  for(const name of ['/secret.json','/node_modules/abc.js','/.local/key.js','/different.js','/linked.js','/..%2Fdifferent.js','/%2e%2e%5cdifferent.js']) {
    assert.equal((await get(name)).ok,false,name)
  }
  assert.equal((await fetch(site.origin,{method:'POST',headers:site.headers})).ok,false)
})

test('browser playtest observes real input, frames, JS errors and keeps a separate user session',{
  skip:!process.env.FREE_CODE_TEST_NATIVE,timeout:85000
},async t=>{
  const ctx=await project(t)
  const game='<button onclick="this.remove();window.start=true">Играть</button><canvas width="380" height="180"></canvas><script src="/game.js"></script>'
  await ctx.add('index.html',game)
  await ctx.add('game.js',"addEventListener('keydown',e=>{ if(window.start&&e.code==='ArrowRight') throw new Error('broken jump') })")
  await ctx.add('free-code.playtest.json',JSON.stringify({keys:['ArrowRight'],expect:'Движение работает'}))
  const [plan]=await detectChecks(ctx)
  assert.equal(plan.kind,'browser')
  assert.deepEqual(plan.permissions,['read','web','browser','launch'])
  const regular=await page(ctx,true,true)
  t.after(()=>shutdownWorkbench(ctx))
  const failed=await runCheck(plan,ctx)
  assert.equal(failed.ok,false,failed.summary)
  assert.match(failed.summary,/broken jump/)
  assert.match(failed.summary,/game\.js/)
  assert.equal((await regular('Page.getFrameTree')).frameTree.frame.url,'about:blank')
  await writeFile(await ctx.input('game.js'),"addEventListener('keydown',e=>{ if(window.start&&e.code==='ArrowRight'){document.querySelector('canvas').getContext('2d').fillRect(3,3,150,90);document.body.append('Движение работает')}})")
  const passed=await runCheck(plan,ctx)
  assert.equal(passed.ok,true,passed.summary)
  assert.equal(passed.frameChanged,true)
  assert.match(passed.summary,/Движение работает/)
  const ac=new AbortController()
  const aborting=runCheck(plan,{...ctx,signal:ac.signal})
  setTimeout(()=>ac.abort(),100)
  await assert.rejects(aborting,{name:'AbortError'})
  assert.equal((await regular('Page.getFrameTree')).frameTree.frame.url,'about:blank')
})

test('isolated gameplay identifies console failures, unconfirmed frames and denied redirects',{
  skip:!process.env.FREE_CODE_TEST_NATIVE,timeout:85000
},async t=>{
  const ctx=await project(t)
  let externalRequests=0
  const outside=createServer((req,res)=>{externalRequests++;res.end('outside')})
  await new Promise(resolve=>outside.listen(0,'127.0.0.1',resolve))
  t.after(()=>outside.close())
  await ctx.add('index.html','<body>Ready<script src="game.js"></script></body>')
  await ctx.add('game.js',"addEventListener('keydown',e=>{ if(e.code==='KeyW') console.error('player still locked') })")
  await ctx.add('free-code.playtest.json',JSON.stringify({keys:['KeyW'],waitMs:100}))
  const [plan]=await detectChecks(ctx)
  const failed=await runCheck(plan,ctx)
  assert.equal(failed.ok,false,failed.summary)
  assert.match(failed.summary,/player still locked/)
  await writeFile(await ctx.input('game.js'),'void 0')
  assert.equal((await runCheck(plan,ctx)).ok,null)
  await writeFile(await ctx.input('game.js'),"location.href='http://127.0.0.1:"+outside.address().port+"/'")
  const blocked=await runCheck(plan,ctx)
  assert.notEqual(blocked.ok,true,blocked.summary)
  assert.equal(externalRequests,0)
})
