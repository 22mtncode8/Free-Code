import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { paths } from '../src/paths.mjs'
import { layoutPlugin } from '../src/plugins/layout.mjs'

const [tool]=layoutPlugin.tools
const native={skip:!process.env.FREE_CODE_TEST_NATIVE,timeout:85000}

async function fixture(t,content) {
  const root=await mkdtemp(path.join(tmpdir(),'fc-layout-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}))
  const ctx={root,...paths(root),signal:AbortSignal.timeout(60000),settings:{browserPath:''},
    sitePreview:true,prepareSite:()=>assert.fail('layout checks must not install dependencies')}
  await writeFile(await ctx.output('demo/index.html'),content)
  return ctx
}

test('layout.check accepts only a local HTML path and respects cancellation before launch',async t=>{
  assert.equal(layoutPlugin.id,'layout')
  assert.equal(tool.name,'layout.check')
  assert.deepEqual(tool.permissions,['read','browser','web','launch'])
  const ctx=await fixture(t,'<html></html>')
  for (const path of ['../test.html','https://example.org','private/index.html','.env','src/main.tsx','test.html?path=x','missing.html'])
    await assert.rejects(tool.run({path},ctx))
  await assert.rejects(tool.run({path:'demo/index.html',click:'button'},ctx))
  await assert.rejects(tool.run({path:'demo/index.html'},{...ctx,signal:AbortSignal.abort()}),{name:'AbortError'})
})

async function forbiddenURL(t) {
  let hits=0
  const outside=createServer((_req,res)=>{hits++;res.end()})
  outside.listen(0,'127.0.0.1')
  await once(outside,'listening')
  t.after(()=>{outside.close();assert.equal(hits,0)})
  return 'http://127.0.0.1:'+outside.address().port+'/PRIVATE_DATA'
}

test('three widths catch horizontal overflow, broken images, unnamed controls and JS errors privately',native,async t=>{
  const ctx=await fixture(t,`<!doctype html><meta charset="utf-8"><style>body{margin:0}main{width:352px}</style>
    <main>PRIVATE_DATA</main>
    <button id="PRIVATE_DATA"> </button><a href="#x"></a><input type="password" value="PRIVATE_DATA">
    <img width="24" height="24" src="PRIVATE_DATA.png" alt="">
    <script>
      fetch('${await forbiddenURL(t)}').catch(()=>{})
      console.error("PRIVATE_DATA")
      throw new Error("PRIVATE_DATA")
    </script>`)
  const report=await tool.run({path:'demo\\index.html'},ctx)
  assert.equal(report.ok,false,report.summary)
  assert.equal(report.path,'demo/index.html')
  assert.deepEqual(report.widths.map(w=>[w.width,w.overflow]),[[320,32],[390,0],[1280,0]])
  for(const w of report.widths) {
    assert.equal(w.unnamed,3)
    assert.equal(w.brokenImages,1)
    assert.ok(w.examples.length>0 && w.examples.length<=5)
  }
  assert.match(report.errors.join(' '),/HTTP 404/)
  assert.match(report.errors.join(' '),/JavaScript/)
  assert.match(report.errors.join(' '),/console.error/)
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE_DATA|127\.0\.0\.1/)
  assert.ok(report.blocked>0)
})

test('layout inspection does not click, submit, type or report labelled and hidden controls',native,async t=>{
  const ctx=await fixture(t,`<!doctype html><meta charset="utf-8"><form onsubmit="throw Error()">
    <button onclick="throw Error()">Играть</button>
    <button aria-label="Close"></button><a href="#name" aria-labelledby="name"></a>
    <label id="name">Name <input></label><textarea aria-label="Message"></textarea>
    <button hidden></button><button style="visibility:hidden"></button><input type="hidden">
    <select title="Choice"><option>1</option></select>
    </form><script>addEventListener('keydown',()=>{throw Error()})</script>`)
  const result=await tool.run({path:'demo/index.html'},ctx)
  assert.equal(result.ok,true,result.summary)
  assert.equal(result.widths.length,3)
  assert.equal(result.blocked,0)
  assert.deepEqual(result.errors,[])
})

test('a blocked dependency leaves otherwise clean layout checks unconfirmed',native,async t=>{
  const ctx=await fixture(t,`<!doctype html><main>Ready</main>
    <script>fetch('${await forbiddenURL(t)}').catch(()=>{})</script>`)
  const report=await tool.run({path:'demo/index.html'},ctx)
  assert.equal(report.ok,null,report.summary)
  assert.equal(report.widths.length,3)
  assert.ok(report.blocked>0)
  assert.deepEqual(report.errors,[])
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE_DATA|127\.0\.0\.1/)
})

test('layout check aborts while the browser is starting',native,async t=>{
  const ctx=await fixture(t,'<!doctype html><main>Testing</main>')
  const controller=new AbortController()
  const run=tool.run({path:'demo/index.html'},{...ctx,signal:controller.signal})
  setTimeout(()=>controller.abort(),100)
  await assert.rejects(run,{name:'AbortError'})
})
