import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { paths } from '../src/paths.mjs'
import { Assistant } from '../src/assistant.mjs'
import { settings } from '../src/settings.mjs'
import { plugins, restoreTask } from '../src/plugins/development.mjs'
import { reactBuildTool, reactFiles, saveReactBundle } from '../src/react-project.mjs'

const create=plugins.flatMap(plugin=>plugin.tools).find(tool=>tool.name==='files.create').run
const bundle=()=>new Map(reactFiles.map(file=>[file,'Generated '+file]))
const folder='react-17'
async function fixture(t) {
  const home=await realpath(await mkdtemp(path.join(tmpdir(),'fc-react-rollback-')))
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}))
  const root=path.join(home,'project')
  await mkdir(root)
  const controller=new AbortController()
  const ids=new Set()
  const ctx={...paths(root),home,root,projectId:randomUUID(),signal:controller.signal,
    taskRevision:{attach:id=>ids.add(id),detach:id=>ids.delete(id)},
    assertSiteAccess(){controller.signal.throwIfAborted()}}
  return {ctx,ids,controller,target:path.join(root,folder)}
}

test('React writes only the six named files into a fresh generated directory and registers a single undo set',async t=>{
  const {ctx,ids,target}=await fixture(t)
  const saved=await saveReactBundle(ctx,folder,bundle(),create)
  assert.equal(saved.path,folder+'/preview.html')
  assert.equal(saved.source,folder+'/main.jsx')
  assert.deepEqual(saved.files,reactFiles.map(file=>folder+'/'+file))
  assert.deepEqual((await readdir(target)).sort(),[...reactFiles].sort())
  assert.equal(ids.size,reactFiles.length)
  for (const [file,content] of bundle()) assert.equal(await readFile(path.join(target,file),'utf8'),content)
  await restoreTask({...ctx,taskRevision:undefined},[...ids].reverse())
  assert.deepEqual(await readdir(target),[])
})

test('React rejects unexpected names, incomplete output and size violations before creating the directory',async t=>{
  const {ctx,ids}=await fixture(t)
  for(const name of ['.','../react-1','react-017','react-0','react-1/extra','react-1\\..','react-1:ads','React-1']) {
    await assert.rejects(saveReactBundle(ctx,name,bundle(),assert.fail),/сборк|папк/iu)
  }
  const missing=bundle()
  missing.delete('index.html')
  for(const files of [missing,bundle().set('other.txt','other'),bundle().set('preview.html','x'.repeat(512001)),
    bundle().set('main.jsx',''),bundle().set('index.html',Buffer.from('x')),new Map([...missing,['../index.html','x']])]) {
    await assert.rejects(saveReactBundle(ctx,folder,files,assert.fail),/сборк|размер/iu)
  }
  assert.deepEqual(await readdir(ctx.root),[])
  assert.equal(ids.size,0)
})

test('an existing project directory or file is never reused or overwritten',async t=>{
  const {ctx,target}=await fixture(t)
  await mkdir(target)
  await writeFile(path.join(target,'main.jsx'),'keep')
  await assert.rejects(saveReactBundle(ctx,folder,bundle(),create))
  assert.deepEqual(await readdir(target),['main.jsx'])
  assert.equal(await readFile(path.join(target,'main.jsx'),'utf8'),'keep')
  await writeFile(path.join(ctx.root,'react-18'),'occupied')
  await assert.rejects(saveReactBundle(ctx,'react-18',bundle(),create))
  assert.equal(await readFile(path.join(ctx.root,'react-18'),'utf8'),'occupied')
})

test('permission loss or cancellation rolls back completed writes, including the final one',async t=>{
  for(const stop of ['before','denied','aborted','last']) {
    const {ctx,ids,controller}=await fixture(t)
    let count=0
    const deny=()=>{throw Error('access revoked')}
    if(stop==='before') ctx.assertSiteAccess=deny
    await assert.rejects(saveReactBundle(ctx,folder,bundle(),async(args,scope)=>{
      const saved=await create(args,scope)
      if(++count===(stop==='last'?reactFiles.length:2)) {
        if(stop==='aborted')controller.abort(Error('cancelled'))
        else ctx.assertSiteAccess=deny
      }
      return saved
    }),/access revoked|cancelled/)
    assert.deepEqual(await readdir(ctx.root),[])
    assert.equal(ids.size,0)
  }
})

test('a concurrent file creation wins and the rollback removes only the preceding generated files',async t=>{
  const {ctx,target,ids}=await fixture(t)
  await assert.rejects(saveReactBundle(ctx,folder,bundle(),async(args,scope)=>{
    if(args.path===folder+'/package.json') await writeFile(path.join(target,'package.json'),'mine',{flag:'wx'})
    return create(args,scope)
  }))
  assert.deepEqual(await readdir(target),['package.json'])
  assert.equal(await readFile(path.join(target,'package.json'),'utf8'),'mine')
  assert.equal(ids.size,0)
})

test('a manual edit during rollback survives, keeps its history reference and is identified as a conflict',async t=>{
  const {ctx,target,ids}=await fixture(t)
  await assert.rejects(saveReactBundle(ctx,folder,bundle(),async(args,scope)=>{
    if(args.path===folder+'/package-lock.json') {
      await writeFile(path.join(target,'main.jsx'),'my changes')
      throw Error('interrupted')
    }
    return create(args,scope)
  }),/react-17\/main\.jsx/)
  assert.deepEqual(await readdir(target),['main.jsx'])
  assert.equal(await readFile(path.join(target,'main.jsx'),'utf8'),'my changes')
  assert.equal(ids.size,1)
})

test('a replacement directory at the same path cannot receive project writes or have its files rolled back',async t=>{
  for(const stop of [false,true]) {
    const {ctx,target,controller}=await fixture(t)
    const original=target+'-moved'
    const files=bundle()
    await assert.rejects(saveReactBundle(ctx,folder,files,async(args,scope)=>{
      const result=await create(args,scope)
      if(args.path===folder+'/main.jsx') {
        await rename(target,original)
        await mkdir(target)
        await writeFile(path.join(target,'main.jsx'),files.get('main.jsx'))
        if(stop) controller.abort()
      }
      return result
    }))
    assert.deepEqual(await readdir(target),['main.jsx'])
    assert.equal(await readFile(path.join(target,'main.jsx'),'utf8'),files.get('main.jsx'))
    assert.deepEqual(await readdir(original),['main.jsx'])
  }
})

test('an invalid React entry cannot trigger downloads or create output',async t=>{
  const {ctx}=await fixture(t)
  const tool=reactBuildTool('React',assert.fail)
  ctx.authorizeInstall=()=>{}
  const source='import {createRoot} from "react-dom/client";createRoot(document.getElementById("root")).render(<main/>)'
  for(const bad of ['import "./extra.jsx"','require("./extra")','export * from "other"',
    'import("other")','fetch("/files")','<img src="./logo.png"/>','/** @jsxImportSource external */']) {
    let checks=0
    // Fail before the package preparation boundary even if validation regresses.
    ctx.assertSiteAccess=()=>assert.ok(++checks<=1,'invalid source reached package installation')
    await assert.rejects(tool.run({path:folder+'/main.jsx',content:source+'\n'+bad},ctx),/импорты|автономной/)
  }
  assert.deepEqual(await readdir(ctx.root),[])
})

test('the internal React action cannot be invoked directly, by phone or after a revoked permission',async t=>{
  const {ctx}=await fixture(t)
  const config=settings({permissions:{read:'allow',write:'allow',launch:'allow',web:'ask',shell:'allow'}})
  const store={config:()=>config,get:()=>['files','code'],skills:()=>[],project:()=>({root:ctx.root})}
  const agent=new Assistant(store,plugins)
  const call={tool:'site.react',args:{path:folder+'/main.jsx',content:'data'}}
  const tool={...reactBuildTool('React',assert.fail),run:assert.fail}
  const scope={...ctx,settings:config.paths,executingModel:config.model,generatedSite:call.args.path}
  const blocked=error=>error.blocked===true
  await assert.rejects(agent.execute(call,scope,assert.fail),blocked)
  await assert.rejects(agent.execute(call,{...scope,telegram:true},assert.fail,tool),blocked)
  await assert.rejects(agent.execute(call,{...scope,journal:{resuming:true}},assert.fail,tool),blocked)
  for(const key of tool.permissions) {
    const previous=config.permissions[key]
    let approvals=0
    await assert.rejects(agent.execute(call,scope,event=>{
      assert.equal(event.type,'approval')
      approvals++
      config.permissions[key]='deny'
      agent.approvals.decide(event.id,true)
    },tool),blocked)
    assert.equal(approvals,1)
    await assert.rejects(agent.execute(call,scope,assert.fail,tool),blocked)
    config.permissions[key]=previous
  }
  assert.deepEqual(await readdir(ctx.root),[])
})
