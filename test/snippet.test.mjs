import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,realpath,readFile,writeFile,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {paths} from '../src/paths.mjs'
import {inspectSnippet,runSnippet} from '../src/diagnostics/snippet.mjs'

test('JS examples run in a separate process, detect wrong values, exceptions, mutation and timeouts',async t=>{
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'fc-case-')))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const ctx={root,...paths(root),signal:AbortSignal.timeout(20000)}
  const file=path.join(root,'free-code.tests.json')
  assert.equal(await inspectSnippet(ctx,'function up(n)'),null)
  await writeFile(file,JSON.stringify({name:'up',cases:[
    {args:[1],expected:2},{args:[5],expected:6},{args:[null],throws:'RangeError'},{args:[[]],expected:0}
  ]}))
  assert.equal(await inspectSnippet(ctx,'function other(n)'),null)
  const plan=await inspectSnippet(ctx,'function up(n)')
  const correct='function up(n){if(n==null) throw new RangeError();return typeof n==="number"?n+1:0}'
  assert.equal((await runSnippet(plan,correct,ctx)).passed,4)
  const bad=await runSnippet(plan,'function up(n){if(n==null)while(true){};if(Array.isArray(n)){n.push(1);return 0}return n+1}',ctx)
  assert.deepEqual(bad.failedIds,[2,3])
  assert.match(bad.summary,/timeout/)
  assert.match(bad.summary,/mutated input/)
  assert.equal((await runSnippet(plan,'function up(n) { return process.pid }',ctx)).passed,0)
  assert.equal((await runSnippet(plan,'function(',ctx)).passed,0)
  const abort=AbortSignal.abort()
  await assert.rejects(runSnippet(plan,correct,{...ctx,signal:abort}),{name:'AbortError'})
  await writeFile(file,(await readFile(file,'utf8'))+' ')
  assert.equal((await runSnippet(plan,correct,ctx)).changed,true)
  await writeFile(file,'{"name":"up","cases":[]}')
  await assert.rejects(inspectSnippet(ctx,'function up(n)'))
})

test('user functions cannot be shadowed by worker locals or pass by being absent',async t=>{
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'fc-name-')))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const ctx={root,...paths(root),signal:AbortSignal.timeout(20000)}
  const file=path.join(root,'free-code.tests.json')
  for (const name of ['value','input','args','prior','outcome','fn']) {
    await writeFile(file,JSON.stringify({name,cases:[{args:[2],expected:3}]}))
    const plan=await inspectSnippet(ctx,'function '+name+'(n)')
    assert.equal((await runSnippet(plan,'function '+name+'(n){return n+1}',ctx)).passed,1,name)
  }
  await writeFile(file,JSON.stringify({name:'foo',cases:[{args:[],throws:'ReferenceError'}]}))
  const plan=await inspectSnippet(ctx,'function foo()')
  assert.equal((await runSnippet(plan,'function bar(){}',ctx)).passed,0)
  await writeFile(file,JSON.stringify({name:'foo',cases:[{args:[],expected:[null]}]}))
  assert.equal((await runSnippet(await inspectSnippet(ctx,'foo'),'function foo(){return [NaN]}',ctx)).passed,0)
})
