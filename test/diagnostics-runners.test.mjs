import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { paths } from '../src/paths.mjs'
import { detectChecks, runCheck } from '../src/diagnostics.mjs'
import { scriptResult } from '../src/diagnostics/commands.mjs'
import { pythonExecutable } from '../src/diagnostics/python.mjs'

async function project(t) {
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'fc-diagnostic-')))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}))
  const ctx={root,...paths(root),signal:new AbortController().signal}
  ctx.add=async(name,data)=>writeFile(await ctx.output(name),data)
  return ctx
}

test('detect Python test types without executing source and revalidate the approved command',async t=>{
  const ctx=await project(t)
  await ctx.add('test_account.py','open("ran.txt", "w").close()\nassert True')
  await ctx.add('test/math.test.mjs','')
  await ctx.add('tests/test_sum.py','from unittest import TestCase\nclass Sum(TestCase): pass')
  const plans=await detectChecks(ctx)
  assert.deepEqual(plans.map(p=>p.runner),['node','python','python'])
  const plan=plans.find(p=>p.label.includes('unittest'))
  assert.ok(plan.args.includes('discover'))
  assert.deepEqual(plan.permissions,['read','shell'])
  assert.equal((await runCheck({...plan,args:['--version']},ctx)).ok,null)
  await writeFile(await ctx.input('tests/test_sum.py'),'import pytest\ndef test_sum(): assert True')
  const changed=await detectChecks(ctx)
  assert.equal(changed.filter(p=>p.label.includes('pytest')).length,1)
  assert.ok(changed.some(p=>p.label.includes('test_account.py')))
  assert.equal((await runCheck(plan,ctx)).ok,null)
  await assert.rejects(ctx.input('ran.txt'))
})

test('ignore Store aliases, missing interpreters and project PATH entries',async t=>{
  const ctx=await project(t)
  await ctx.add(process.platform==='win32'?'python.exe':'python3','')
  assert.equal(await pythonExecutable(ctx.root,ctx.root),null)
  assert.equal(await pythonExecutable(ctx.root,''),null)
  if (process.platform==='win32') {
    assert.equal(await pythonExecutable(ctx.root,path.join(process.env.LOCALAPPDATA,'Microsoft','WindowsApps')),null)
  }
})

test('real Python assertion script and unittest fail, pass after correction, and reject empty runs',async t=>{
  const ctx=await project(t)
  if (!await pythonExecutable(ctx.root)) return t.skip('No Python on PATH')
  await ctx.add('price.py','def price(x): return x-1')
  await ctx.add('tests/test_price.py','from price import price\nassert price(10)==11, "price mismatch"')
  await ctx.add('test_unit.py','import unittest\nfrom price import price\nclass Price(unittest.TestCase):\n def test_price(self): self.assertEqual(price(3),4)')
  const plans=await detectChecks(ctx)
  assert.equal(plans.length,2)
  for(const plan of plans) {
    const failure=await runCheck(plan,ctx)
    assert.equal(failure.ok,false,failure.summary)
    assert.equal(failure.exitCode,1)
    assert.match(failure.summary,/AssertionError/)
  }
  await writeFile(await ctx.input('price.py'),'def price(x): return x+1')
  for(const plan of plans) {
    const pass=await runCheck(plan,ctx)
    assert.equal(pass.ok,true,pass.summary)
    assert.equal(pass.exitCode,0)
    if(plan.label.includes('unittest'))assert.deepEqual([pass.passed,pass.total],[1,1])
  }
  await writeFile(await ctx.input('test_unit.py'),'import unittest\nclass Price(unittest.TestCase): pass')
  assert.equal((await runCheck(plans.find(p=>p.label.includes('unittest')),ctx)).ok,null)
})

test('runner summaries count actual runs without accepting empty or skipped suites',()=>{
  const read=(output,exitCode=0,runner='node',args=[])=>scriptResult({label:'test',runner,args,kind:'test'},{output,exitCode})
  for(const text of ['# tests 0\n# pass 0\n# fail 0','ℹ tests 3\nℹ pass 0\nℹ fail 0\nℹ skipped 3','no tests found','0 passing','']) {
    assert.equal(read(text).ok,null,text)
  }
  const tap=read('# tests 3\n# suites 0\n# pass 2\n# fail 1\n# skipped 0',1)
  assert.deepEqual([tap.ok,tap.exitCode,tap.passed,tap.total],[false,1,2,3])
  const spec=read('ℹ tests 3\nℹ pass 2\nℹ fail 0\nℹ skipped 1')
  assert.deepEqual([spec.ok,spec.passed,spec.total],[true,2,2])
  assert.equal(read('ℹ tests 2\nℹ pass 1\nℹ fail 1',0,'npm').ok,false)
  const py=(out,code=0)=>read(out,code,'python',['-B','-m','pytest'])
  assert.equal(py('no tests ran in 0.02s',5).ok,null)
  assert.equal(py('1 skipped in 0.02s').ok,null)
  const result=py('==== 1 failed, 3 passed, 1 skipped in 0.02s ====',1)
  assert.deepEqual([result.ok,result.passed,result.total],[false,3,4])
  assert.equal(py('No module named pytest',1).ok,null)
  assert.equal(read('Ran 2 tests in 0.020s\n\nOK (skipped=2)',0,'python',['-m','unittest']).ok,null)
  assert.equal(read('Ran 2 tests in 0.020s\n\nOK',1,'python',['-m','unittest']).ok,false)
})

test('Node keeps the original exception in a large diagnostic and returns verified counts',async t=>{
  const ctx=await project(t)
  await ctx.add('example.test.mjs',"import { test } from 'node:test';for(let i=0;i<200;i++)test('ok '+i,()=>{});test('broken',()=>{throw Error('first visible failure'+'x'.repeat(50000))})")
  const [plan]=await detectChecks(ctx)
  const result=await runCheck(plan,ctx)
  assert.deepEqual([result.ok,result.exitCode,result.passed,result.total],[false,1,200,201])
  assert.match(result.summary,/first visible failure/)
  assert.ok(Buffer.byteLength(JSON.stringify(result))<6000)
})

test('npm test accepts real Node results and rejects a successful empty run',async t=>{
  const ctx=await project(t)
  await ctx.add('package.json',JSON.stringify({scripts:{test:'node --test'}}))
  const [plan]=await detectChecks(ctx)
  const empty=await runCheck(plan,ctx)
  if (/нужен Node.js с npm/.test(empty.summary)) return t.skip('No npm on PATH')
  assert.equal(empty.ok,null,empty.summary)
  assert.equal(empty.exitCode,0,empty.summary)
  await ctx.add('total.test.mjs',"import { test } from 'node:test';test('no tests found message',()=>{})")
  const pass=await runCheck(plan,ctx)
  assert.deepEqual([pass.ok,pass.passed,pass.total],[true,1,1],pass.summary)
})
