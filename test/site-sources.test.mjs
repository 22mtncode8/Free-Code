import test from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { paths } from '../src/paths.mjs'
import { siteSources } from '../src/site-sources.mjs'

async function project(t,files) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(),'fc-sources-')))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}))
  for (const [name,text] of Object.entries(files)) {
    const file = path.join(root,name)
    await mkdir(path.dirname(file),{recursive:true})
    await writeFile(file,text)
  }
  return {root,...paths(root)}
}

test('follows linked and inline sources, CSS imports and cyclic modules once',async t=>{
  const files = {
    'web/index.html':`<link href="css/main.css?v=1" rel="stylesheet">
      <script src=js/app.js></script><script type="module">import './inline.mjs'</script>
      <style>@import 'print.css';</style>`,
    'web/css/main.css':'@import url("../colors.css#dark");',
    'web/js/app.js':"export {x} from './lib.mjs'; import('../inline.mjs')",
    'web/inline.mjs':'// Привет',
    'web/print.css':'',
    'web/colors.css':'body { color: green }',
    'web/js/lib.mjs':"import './app.js'"
  }
  const ctx = await project(t,{...files,'web/unused.js':''})
  const result = await siteSources(ctx,'web/index.html')
  assert.deepEqual([...result],Object.entries(files))
})

test('React entries work directly and from a nested CRA public template',async t=>{
  const files = {
    'demo/src/index.tsx':"import React from 'react'; import App from './App';",
    'demo/src/App.jsx':"import {Card} from '@/ui'; import './app.css'; export default () => <Card/>",
    'demo/src/app.css':'',
    'demo/src/ui/index.ts':"export {Card} from './Card'",
    'demo/src/ui/Card.tsx':'export const Card = () => <div/>'
  }
  const ctx = await project(t,{...files,'demo/public/index.html':'<div id="root"></div>',
    'demo/src/main.jsx':"import './index'",'demo/src/react.js':''})
  for (const entry of ['demo/src/index.tsx','demo/src/main.jsx','demo/public/index.html']) {
    const result = await siteSources(ctx,entry)
    assert.equal(result.keys().next().value,entry)
    if (!(entry in files)) result.delete(entry)
    assert.deepEqual(Object.fromEntries(result),files)
  }
})

test('Vite root URLs stay relative to the web root, including nested projects',async t=>{
  for (const prefix of ['', 'frontend/']) {
    const files = {
      [prefix+'index.html']:`<!-- <script>import './ignored.js'</script> -->
        <link href="/style.css?v=1" rel="stylesheet">
        <script type="module" src="/src/main.jsx"></script>`,
      [prefix+'style.css']:'@import "/theme.css";',
      [prefix+'src/main.jsx']:"import App from '@/App'; import '/src/init.js'",
      [prefix+'theme.css']:'body {}',
      [prefix+'src/App.tsx']:"import '/../../outside.js'; import '/sub/../../outside.js'",
      [prefix+'src/init.js']:'// local'
    }
    const ctx = await project(t,{'style.css':'wrong','src/main.jsx':'wrong','outside.js':'',
      [prefix+'ignored.js']:'',...files})
    assert.deepEqual([...await siteSources(ctx,prefix+'index.html')],Object.entries(files))
    const direct = await siteSources(ctx,prefix+'src/main.jsx')
    assert.deepEqual([...direct.keys()],['src/main.jsx','src/App.tsx','src/init.js'].map(name=>prefix+name))
  }
})

test('blocks unsafe entries and skips private, external, vendored and non-text dependencies',async t=>{
  const blocked = ['.hidden.js','credentials.js','private/data.js','node_modules/pkg/app.js',
    'vendor/lib.js','lib.min.js','vendor.js','secret.config.js','.git/config.js']
  const ctx = await project(t,{
    ...Object.fromEntries(blocked.map(name=>[name,'sensitive'])),
    'index.html':[...blocked,'../outside.js','//host/app.js','https://host/app.js','C:/app.js',
      '/../absolute.js','missing.js','invalid.js','binary.js','big.js','linked.js','ok.js']
      .map(name=>'<script src="'+name+'"></script>').join(''),
    'absolute.js':'','host/app.js':'','invalid.js':Buffer.from([255]),'binary.js':'a\0b',
    'big.js':'x'.repeat(256*1024+1),'ok.js':'ok'
  })
  await link(path.join(ctx.root,'credentials.js'),path.join(ctx.root,'linked.js'))
  for (const name of [...blocked,'../outside.js','invalid.js','binary.js','big.js','linked.js']) {
    await assert.rejects(siteSources(ctx,name))
  }
  const calls = []
  const result = await siteSources({input:name=>{calls.push(name);return ctx.input(name)}},'index.html')
  assert.deepEqual([...result.keys()],['index.html','ok.js'])
  assert.deepEqual(calls,['index.html','missing.js','invalid.js','binary.js','big.js','linked.js','ok.js'])
})

test('bounds failed probes and aggregate bytes, and honors cancellation',async t=>{
  const ctx = await project(t,{
    'main.jsx':Array.from({length:1000},(_,i)=>"import './missing"+i+"'").join('\n'),
    'entry.js':"import './a.js'; import './b.js'; import './c.js'; import './d.js'",
    ...Object.fromEntries(['a','b','c','d'].map(name=>[name+'.js','x'.repeat(256*1024)]))
  })
  let probes = 0
  await siteSources({input:name=>{
    probes++
    if (name==='main.jsx') return ctx.input(name)
    throw Error('missing')
  }},'main.jsx')
  assert.ok(probes>1 && probes<=512)
  assert.equal((await siteSources(ctx,'entry.js')).size,4)
  await assert.rejects(siteSources({...ctx,signal:AbortSignal.abort()},'entry.js'),{name:'AbortError'})
})
