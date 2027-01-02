import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { paths } from '../src/paths.mjs'
import { ensureSiteDependencies } from '../src/site-dependencies.mjs'
import { shortcut } from '../src/shortcuts.mjs'

async function fixture(t) {
  const root=await mkdtemp(path.join(os.tmpdir(),'fc-deps-test-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const ctx={root,...paths(root),signal:AbortSignal.timeout(10000)}
  const write=async (name,data)=>{
    const file=path.join(root,name)
    await mkdir(path.dirname(file),{recursive:true})
    await writeFile(file,JSON.stringify(data))
  }
  const read=async name=>JSON.parse(await readFile(path.join(root,name),'utf8'))
  const install=(run,authorize=()=>{},sources=new Map())=>ensureSiteDependencies(ctx,'.',sources,authorize,()=>{},run)
  return {root,write,read,install}
}

test('project launch uses a fixed local action and excludes command suffixes',()=>{
  for (const prompt of ['Запусти проект','Установи недостающие зависимости и запусти проект','Запусти React-приложение','Run the project']) {
    assert.equal(shortcut(prompt)?.tool,'site.open',prompt)
  }
  assert.notEqual(shortcut('Запусти проект && echo 123')?.tool,'site.open')
})

test('isolated npm install keeps installed packages, excludes project scripts and skips repeated installs',async t=>{
  const {root,write,read,install}=await fixture(t)
  const manifest={dependencies:{existing:'1.0.0','@demo/new':'^2'},scripts:{postinstall:'do not run'}}
  await write('package.json',manifest)
  await write('node_modules/existing/package.json',{version:'1.0.0'})
  await mkdir(path.join(root,'node_modules/@demo/new'),{recursive:true})
  let count=0
  const run=async (dir,locked)=>{
    count++
    assert.equal(locked,false)
    assert.notEqual(dir,root)
    assert.equal(JSON.parse(await readFile(path.join(dir,'package.json'),'utf8')).scripts,undefined)
    for (const name of ['existing','@demo/new','transitive']) {
      const target=path.join(dir,'node_modules',name)
      await mkdir(target,{recursive:true})
      await writeFile(path.join(target,'package.json'),'{"version":"2.0.0"}')
    }
  }
  await install(run)
  await install(run)
  assert.equal(count,1)
  assert.deepEqual(await read('package.json'),manifest)
  assert.equal((await read('node_modules/existing/package.json')).version,'1.0.0')
  assert.equal((await read('node_modules/@demo/new/package.json')).version,'2.0.0')
  assert.equal((await read('node_modules/transitive/package.json')).version,'2.0.0')
})

test('explicit denial, local paths and foreign lockfile URLs stop before npm',async t=>{
  const {write,install,root}=await fixture(t)
  await write('package.json',{dependencies:{demo:'file:../private'}})
  await assert.rejects(install(assert.fail),/публичного npm/)
  await write('package.json',{dependencies:{demo:'^1'}})
  await assert.rejects(install(assert.fail,()=>{throw Error('denied')}),/denied/)
  await write('package-lock.json',{lockfileVersion:3,packages:{'':{},'node_modules/demo':{
    resolved:'https://example.org/demo.tgz',integrity:'sha512-bad'}}})
  await assert.rejects(install(assert.fail),/источник/)
  assert.deepEqual((await readdir(root)).sort(),['package-lock.json','package.json'])
})

test('JSX importing React can start without a manifest and with no global settings change',async t=>{
  const {install,root}=await fixture(t)
  await install(async dir=>{
    const data=JSON.parse(await readFile(path.join(dir,'package.json'),'utf8'))
    assert.deepEqual(Object.keys(data.dependencies),['react','react-dom'])
    for (const pkg of Object.keys(data.dependencies)) {
      const folder=path.join(dir,'node_modules',pkg)
      await mkdir(folder,{recursive:true})
      await writeFile(path.join(folder,'package.json'),'{}')
    }
  },()=>{},new Map([['src/main.jsx','import {createRoot} from "react-dom/client"']]))
  assert.deepEqual(await readdir(root),['node_modules'])
})
