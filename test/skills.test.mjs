import test from 'node:test'
import assert from 'node:assert/strict'
import { available, customSkill, makePrompt, parseCall, parseSkill, selectSkills, skillText } from '../src/skills.mjs'
import { catalog } from '../src/catalog.mjs'
import { settings } from '../src/settings.mjs'
import { paths, projectRoot, splitPath } from '../src/paths.mjs'
import { mkdtemp, mkdir, writeFile, rm, symlink, link } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

test('local settings reject invalid enums, unknown permissions and non-local engines', () => {
  for (const url of ['ftp://localhost','https://server.example', 'http://127.0.0.1@outside.example', 'https://localhost/?x=1']) {
    assert.throws(() => settings({ model: { url } }))
    assert.throws(() => settings({ paths: { sdUrl: url } }))
  }
  assert.throws(() => settings({ permissions: { web: 'auto' } }))
  assert.throws(() => settings({ permissions: { special: 'allow' } }))
  assert.throws(() => settings({ steps: 100 }))
  assert.equal(settings({ model: { url: 'http://127.0.0.1:8080/v1/' } }).model.url, 'http://127.0.0.1:8080/v1')
})

test('tools require enabled permissions and mode', () => {
  assert.deepEqual(available(settings({ mode:'chat' }), catalog), [])
  assert.ok(available(settings({ mode:'readonly' }), catalog).every(t => t.permissions.every(p => p==='read')))
  assert.ok(available(settings({ permissions:{ write:'deny' } }), catalog).every(t=>!t.permissions.includes('write')))
  assert.ok(available(settings({}),catalog).some(t=>t.name==='code.edit'))
})

test('action protocol accepts a single strict call, not prose, arrays, or arbitrary JSON', () => {
  const call = { tool:'files.list', args:{ path:'.' } }
  assert.deepEqual(parseCall(JSON.stringify(call)),call)
  assert.deepEqual(parseCall('\x60\x60\x60json\n'+JSON.stringify(call)+'\n\x60\x60\x60'),call)
  for (const input of ['{"a":1}', 'Example: '+JSON.stringify(call), '[{}]', '{"tool":"x","args":[]}', '{"tool":"x","args":{},"run":true}']) {
    assert.equal(parseCall(input),null)
  }
})

test('manually imported instructions round trip and cannot shadow tool IDs', () => {
  const src = '---\r\nname: check-ci\r\ndescription: >-\r\n  Проверка\r\n  проекта\r\n---\r\nInspect test results.'
  const p = customSkill(parseSkill(src),catalog)
  assert.equal(p.description,'Проверка проекта')
  assert.deepEqual(customSkill(parseSkill(skillText(p)),catalog),p)
  assert.throws(()=>customSkill({ ...p, id:'files' },catalog))
  assert.throws(()=>customSkill({ ...p, id:'../a' },catalog))
  assert.throws(()=>parseSkill('no yaml here'))
  assert.match(makePrompt(settings({}),catalog,selectSkills([...catalog,p],'/check-ci now')),/Inspect test results/)
  assert.ok(selectSkills(catalog,'сделай нарезку видео').some(p=>p.id==='video'))
  assert.doesNotThrow(()=>selectSkills([{...p,id:'constructor'}],'Hello'))
})

test('path guards reject device names, parent paths, ADS, symlinks, hardlinks and conflicting roots', async t => {
  for (const value of ['../test','a/../b','D:\\project','/etc/passwd','x:zzz','a\\..\\b','con.txt','x.','..','.git/foo','x//y']) assert.throws(()=>splitPath(value))
  const temp=await mkdtemp(path.join(os.tmpdir(),'fc-guard-'))
  t.after(()=>rm(temp,{recursive:true,force:true}))
  const home=path.join(temp,'data')
  const root=path.join(temp,'project')
  await mkdir(home)
  await mkdir(root)
  await assert.rejects(projectRoot(temp,home))
  await assert.rejects(projectRoot(home,home))
  const alias=path.join(temp,'data-alias')
  await symlink(home,alias,process.platform==='win32'?'junction':'dir')
  await assert.rejects(projectRoot(home,alias),/служебных данных/)
  await assert.rejects(projectRoot(temp,alias),/служебных данных/)
  const guard=paths(await projectRoot(root,home))
  await symlink(home,path.join(root,'junction'),process.platform==='win32'?'junction':'dir')
  await assert.rejects(guard.output('junction/new.txt'))
  await writeFile(path.join(home,'data.txt'),'example')
  await link(path.join(home,'data.txt'),path.join(root,'copy.txt'))
  await assert.rejects(guard.input('copy.txt'))
  const target=await guard.output('nested/файл.txt')
  await writeFile(target,'test')
  assert.equal(await guard.input('nested/файл.txt'),target)
  await assert.rejects(guard.output('nested/файл.txt'))
})
