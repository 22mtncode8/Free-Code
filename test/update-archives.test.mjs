import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectPackage } from '../scripts/update-archives.mjs'

test('archive verification rejects private profiles, raw weights, local paths and embedded secret material',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'fc-package-check-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}))
  await mkdir(join(dir,'docs'))
  const note=join(dir,'docs','updates.md')
  await writeFile(note,'Free Code')
  assert.equal(await inspectPackage(dir,dir),2)
  for(const name of ['free-code.sqlite-wal','.env.test','telegram-example.dpapi','test.safetensors','voice.onnx','mock.pyc','wrangler.jsonc','install-status.txt']) {
    await writeFile(join(dir,name),'fixture')
    await assert.rejects(inspectPackage(dir,dir),/private or runtime data/)
    await rm(join(dir,name))
  }
  await writeFile(note,dir.replaceAll('\\','/'))
  await assert.rejects(inspectPackage(dir,dir),/private paths/)
  await writeFile(note,'ghp_'+'a'.repeat(36))
  await assert.rejects(inspectPackage(dir,dir),/credential-like/)
  await writeFile(note,'hf_'+'a'.repeat(36))
  await assert.rejects(inspectPackage(dir,dir),/credential-like/)
  await writeFile(note,'10000000:'+'a'.repeat(35))
  await assert.rejects(inspectPackage(dir,dir),/credential-like/)
  for(const prefix of ['sk-or-v1-','gsk_']) {
    await writeFile(note,'api_key='+prefix+'a'.repeat(52))
    await assert.rejects(inspectPackage(dir,dir),/credential-like/)
    await writeFile(note,'Use your '+prefix+'… key')
    await inspectPackage(dir,dir)
  }
  const marker='-----BEGIN PRIVATE KEY-----\n'
  await writeFile(note,marker+'function example() {}')
  await inspectPackage(dir,dir)
  await writeFile(note,marker+'A'.repeat(56))
  await assert.rejects(inspectPackage(dir,dir),/credential-like/)
})
