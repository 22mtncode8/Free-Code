import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setFunding, validateFunding } from '../scripts/funding.mjs'

test('sponsor and app links target the same public HTTPS destination', async t => {
  const temp=await mkdtemp(path.join(tmpdir(),'fc-donation-'))
  t.after(()=>rm(temp,{recursive:true,force:true}))
  const url='https://example.org/donate/test?source=free-code'
  await setFunding(temp,url)
  assert.equal(JSON.parse(await readFile(path.join(temp,'support.json'))).url,url)
  assert.equal(await readFile(path.join(temp,'.github','FUNDING.yml'),'utf8'),'custom: ["'+url+'"]\n')
  for(const v of ['http://example.org','https://user:pass@example.org','javascript:alert(1)','https://127.0.0.1']) assert.throws(()=>validateFunding(v))
})
