import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { projectCheck } from '../src/project-check.mjs'

test('project check previews, verifies approval and runs tests and build separately',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'project-check-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const permissions={read:'ask',shell:'ask'}
  const store={project:()=>({root}),config:()=>({mode:'agent',permissions})}
  const run=approval=>projectCheck(store,{project:'sample',approval},new AbortController().signal)
  const manifest=build=>writeFile(path.join(root,'package.json'),JSON.stringify({scripts:{test:'node --test',build}}))
  assert.deepEqual((await run()).plans,[])
  await writeFile(path.join(root,'demo.test.mjs'),"import test from 'node:test'\ntest('works',()=>{})")
  await manifest('node -v')
  const initial=await run()
  assert.deepEqual(initial.plans.map(p=>p.label),['npm test','npm run build'])
  await manifest('node -e "process.exit(2)"')
  await assert.rejects(run(initial.fingerprint),/изменились/)
  const approved=await run()
  const {results}=await run(approved.fingerprint)
  if (results[0].summary.includes('нужен Node.js с npm')) {
    assert.ok(results.every(item=>item.ok===null))
  } else {
    assert.deepEqual(results.map(item=>item.ok),[true,false],JSON.stringify(results))
    assert.match(results[1].summary,/Код выхода 2/)
  }
  permissions.shell='deny'
  await assert.rejects(run(approved.fingerprint),/разрешите/)
})
