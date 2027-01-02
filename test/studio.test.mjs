import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import promises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { paths } from '../src/paths.mjs'
import { API } from '../src/api.mjs'
import { plugins } from '../src/plugins/media/index.mjs'
import { ffmpeg, execute } from '../src/plugins/media/common.mjs'
import { clearBackground } from '../src/plugins/media/editor.mjs'
import { listClipboard, readSelection } from '../src/studio/clipboard.mjs'
import { studioCall, studioStream } from '../src/studio/index.mjs'
import { browserFiles, safeName, checkContents } from '../public/studio-files.mjs'

const run = (name, args, ctx) => plugins.flatMap(p => p.tools).find(t => t.name === name).run(args, ctx)
const media = {skip: process.env.FREE_CODE_MEDIA_TEST !== '1'}
const native = {skip: process.env.FREE_CODE_TEST_NATIVE !== '1'}

async function project(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'free-code-studio-')))
  t.after(() => rm(root, {force:true,recursive:true,maxRetries:3}))
  const settings = { ffmpeg:process.env.FFMPEG, ffprobe:process.env.FFPROBE }
  const permissions = {read:'allow',write:'ask',shell:'ask',media:'ask'}
  const store = {
    project:()=>({id:'demo',root}), get:()=>['terminal','image','video','files'],
    config:()=>({mode:'agent',paths:settings,permissions})
  }
  const api = {store,agent:{serialized:(_id,_signal,fn)=>fn()}}
  const signal = new AbortController().signal
  const call = (action,input={}) => studioCall(api,{action,project:'demo',...input},signal)
  const stream = (ticket,send,abort=signal) => studioStream(api,{project:'demo',ticket},send,abort)
  return {root,settings,signal,...paths(root),permissions,api,call,stream}
}

test('clipboard skips secrets, services, traversal and unsafe names', () => {
  for (const name of ['../test.txt','file:stream','CON.exe','lib/node_modules/index.js','.env.local',
    'keys/id_rsa','cert.pfx','a/.git/HEAD','pack/credentials.json','test/token.txt','a/.ssh/config','a\\..\\x',
    'Login Data','vault.ppk','work.kdb','wallet.dat','user.rdp','kubeconfig','AppData/Roaming/main.txt']) {
    assert.equal(safeName(name),false,name)
  }
  assert.equal(safeName('Проект/src/программа.py'),true)
  assert.throws(()=>checkContents(Buffer.from('-----BEGIN PRIVATE KEY-----')))
  assert.throws(()=>checkContents(Buffer.from('API_KEY="secret-value-1234567"')))
  assert.throws(()=>checkContents(Buffer.from('Authorization: Bearer TEST_VALUE_1234567890')))
  assert.throws(()=>checkContents(Buffer.from('DATABASE_URL=postgres://demo:testing123@localhost/db')))
  assert.doesNotThrow(()=>checkContents(Buffer.from('value = 1')))
})

test('Explorer selection skips secrets even as explicit children and opens only the confirmed file',async t=>{
  const {root}=await project(t)
  const base=join(root,'Папка'),safe=join(base,'visible.txt')
  await mkdir(base)
  await writeFile(safe,'visible')
  const selected=[safe]
  for(const name of ['.ssh','.aws','.git','node_modules','secrets','__pycache__']){
    const dir=join(base,name)
    await mkdir(dir)
    const file=join(dir,'config')
    await writeFile(file,'synthetic')
    selected.push(file)
  }
  await writeFile(join(base,'other.txt'),'unselected')
  const opened=[]
  const open=promises.open
  const spy=t.mock.method(promises,'open',async(file,...args)=>{
    opened.push(file)
    return open(file,...args)
  })
  syncBuiltinESMExports()
  try{
    const listed=await listClipboard(selected)
    assert.deepEqual(listed.entries.map(e=>e.name),['visible.txt'])
    const folder=await listClipboard([base])
    assert.equal(folder.entries.length,2)
    assert.deepEqual(opened,[])
    await readSelection(folder,[folder.entries.findIndex(e=>e.full===safe)])
    assert.deepEqual(opened,[safe])
  }finally{spy.mock.restore();syncBuiltinESMExports()}
})

test('browser metadata never asks a private entry for a file or reads a listed file body',async()=>{
  const calls=[]
  const item=name=>({kind:'file',webkitGetAsEntry:()=>({name,isFile:true,file:resolve=>{
    calls.push(name)
    resolve({size:4,arrayBuffer(){assert.fail('read before confirmation')}})
  }})})
  const files=await browserFiles({items:[item('normal.txt'),item('.env'),item('credentials.json')]})
  assert.deepEqual(calls,['normal.txt'])
  assert.deepEqual(files.entries.map(f=>f.size),[4])
})

test('dragged directory reads every metadata batch and skips private entries',async () => {
  const file = name=>({name,isFile:true,file:resolve=>resolve(new File(['abc'],name))})
  const batches=[[file('.env'),file('first.py')],[file('second.py')],[]]
  const entry={name:'app',isDirectory:true,createReader:()=>({readEntries:ok=>ok(batches.shift())})}
  const {entries}=await browserFiles({items:[{kind:'file',webkitGetAsEntry:()=>entry}]})
  assert.deepEqual(entries.map(row=>[row.name,row.size]),[['app/first.py',3],['app/second.py',3]])
})

test('native file list is metadata only, reads revalidated selection, blocks links and changed files',async t=>{
  const ctx=await project(t)
  const folder=join(ctx.root,'source'),other=join(ctx.root,'outside')
  await mkdir(folder)
  await mkdir(other)
  await writeFile(join(other,'hidden.txt'),'hidden')
  await writeFile(join(folder,'.env'),'token')
  await writeFile(join(folder,'a.txt'),'hello')
  await writeFile(join(folder,'b.txt'),'-----BEGIN PRIVATE KEY-----')
  await symlink(other,join(folder,'linked'),process.platform==='win32'?'junction':'dir')
  const listing=await listClipboard([folder])
  assert.deepEqual(listing.entries.map(e=>e.name).sort(),['source/a.txt','source/b.txt'])
  const i=listing.entries.findIndex(e=>e.name.endsWith('a.txt'))
  assert.equal((await readSelection(listing,[i]))[0].data.toString(),'hello')
  await assert.rejects(readSelection(listing,[1-i]))
  await assert.rejects(readSelection(listing,[i,i]))
  await assert.rejects(readSelection(listing,[-1]))
  await writeFile(join(folder,'a.txt'),'changed')
  await assert.rejects(readSelection(listing,[i]))
})

test('background removal respects enclosed areas and transparency',()=>{
  const rgba=Buffer.alloc(5*5*4,255)
  for(const i of [6,7,8,11,13,16,17,18]) rgba[i*4]=0
  rgba[11*4+3]=120
  clearBackground(rgba,5,5,20)
  assert.equal(rgba[3],0)
  assert.equal(rgba[12*4+3],255)
  assert.equal(rgba[11*4+3],120)
})

test('studio checks project, permissions and explicit launch tickets',async t=>{
  const ctx=await project(t)
  await assert.rejects(ctx.stream('unknown',()=>{}))
  await assert.rejects(ctx.call('imageSave',{ticket:'unknown',output:'copy.png'}))
  ctx.permissions.shell='deny'
  await assert.rejects(ctx.call('pythonOptions'),/разреш|запре/i)
  ctx.permissions.shell='allow'
  ctx.permissions.media='deny'
  await assert.rejects(ctx.call('imagePreview'),/разреш|запре/i)
  await assert.rejects(ctx.call('trim'),/разреш|запре/i)
  ctx.permissions.write='deny'
  await assert.rejects(ctx.call('clipboard'),/разреш|запре/i)
})

test('pasted files are private copies and never execute on paste',async t=>{
  const ctx=await project(t)
  const copy=(name,text)=>ctx.call('importFile',{name,data:Buffer.from(text).toString('base64')})
  const source='raise Exception("manual only")'
  await assert.rejects(copy('a/.git/config',source))
  await assert.rejects(copy('a/file.txt','-----BEGIN RSA PRIVATE KEY-----'))
  await assert.rejects(copy('../other.py',source))
  assert.deepEqual(await readdir(ctx.root),[])
  const [name]=await copy('code/file.py',source)
  assert.match(name,/^Вложения\/[a-f0-9-]+\/code\/file.py$/)
  assert.equal(await readFile(await ctx.input(name),'utf8'),source)
  ctx.permissions.write='deny'
  await assert.rejects(copy('other.py',source))
})

test('manual project reads and uploads respect denied permissions while ask allows an explicit click',async t=>{
  const ctx=await project(t)
  const call=(op,input={})=>API.prototype.call.call(ctx.api,{op,project:'demo',...input},ctx.signal)
  const preview=path=>API.prototype.preview.call(ctx.api,{project:'demo',path})
  const file={name:'one.txt',data:Buffer.from('test').toString('base64')}
  ctx.permissions.read='ask'
  const name=await call('attach',file)
  assert.equal((await preview(name)).data.toString(),'test')
  assert.equal((await call('files')).length,1)
  ctx.permissions.read=ctx.permissions.write='deny'
  await assert.rejects(preview(name))
  await assert.rejects(call('files'))
  await assert.rejects(call('attach',file))
})

test('preview, export, crop, resize, RGBA and provider do not modify input',media,async t=>{
  const ctx=await project(t)
  const path=join(ctx.root,'source.png')
  await ffmpeg(ctx,['-f','lavfi','-i','color=white:s=32x32,drawbox=x=10:y=10:w=12:h=12:c=red:t=fill',
    '-frames:v','1',path])
  const original=await readFile(path)
  const args={input:'source.png',x:2,y:2,width:28,height:28,resizeWidth:14,removeBackground:true}
  const preview=await ctx.call('imagePreview',args)
  assert.equal(preview.width,14)
  assert.equal(preview.height,14)
  const save={ticket:preview.ticket,output:'copy.png'}
  await ctx.call('imageSave',save)
  await assert.rejects(ctx.call('imageSave',{...save,output:'again.png'}))
  const copy=await readFile(join(ctx.root,'copy.png'))
  assert.equal(copy.toString('base64'),preview.data)
  const chunks=[]
  await ffmpeg(ctx,['-i',join(ctx.root,'copy.png'),'-pix_fmt','rgba','-f','rawvideo','pipe:1'],{onData:c=>chunks.push(c)})
  const rgba=Buffer.concat(chunks)
  assert.equal(rgba.length,14*14*4)
  assert.equal(rgba[3],0)
  assert.equal(rgba[(7*14+7)*4+3],255)
  await assert.rejects(run('image.edit',{...args,output:'source.png'},ctx))
  await assert.rejects(run('image.edit',{...args,width:32,output:'bad.png'},ctx))
  await assert.rejects(run('image.edit',{...args,output:'../outside.png'},ctx))
  let provider=0
  ctx.backgroundRemoval=async(png,signal)=>{
    assert.equal(signal,ctx.signal)
    assert.equal(png.readUInt32BE(16),14)
    provider++
    return copy
  }
  await run('image.edit',{...args,output:'model.png'},ctx)
  assert.equal(provider,1)
  ctx.backgroundRemoval=async()=>original
  await assert.rejects(run('image.edit',{...args,output:'wrong.png'},ctx))
  const controller=new AbortController()
  ctx.backgroundRemoval=async()=>{controller.abort();return copy}
  await assert.rejects(run('image.edit',{...args,output:'cancel.png'},{...ctx,signal:controller.signal}))
  assert.deepEqual((await readdir(ctx.root)).sort(),['copy.png','model.png','source.png'])
  assert.deepEqual(await readFile(path),original)
})

test('video and audio trim decode real media and export only selected ranges',media,async t=>{
  const ctx=await project(t)
  const src=join(ctx.root,'sample.mp4')
  await ffmpeg(ctx,['-f','lavfi','-i','testsrc=size=64x48:rate=25','-f','lavfi','-i',
    'sine=frequency=300:sample_rate=16000','-t','2','-pix_fmt','yuv420p','-c:v','libx264','-c:a','aac',src])
  for(const output of ['clip.mp4','clip.wav']) {
    const args={input:'sample.mp4',output,start:0.25,end:1.25}
    await run('video.trim',args,ctx)
    const duration=await execute(ctx,ctx.settings.ffprobe||'ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',join(ctx.root,output)])
    assert.ok(Math.abs(Number(duration)-1)<0.08)
    await assert.rejects(ctx.call('trim',args))
  }
  await assert.rejects(ctx.call('trim',{input:'sample.mp4',output:'bad.mp4',start:1,end:3}))
})

test('Python requires reviewed, unchanged files and reports stdout, stderr, status',native,async t=>{
  const ctx=await project(t)
  const script=join(ctx.root,'run.py')
  await writeFile(script,'import sys\nprint(sys.argv[1])\nprint("err",file=sys.stderr)\nsys.exit(5)')
  const {interpreters}=await ctx.call('pythonOptions')
  const args={input:'run.py',cwd:'.',interpreter:interpreters[0],args:['один аргумент & whoami'],timeout:10}
  const plan=await ctx.call('pythonPlan',args)
  assert.equal(plan.cwd,ctx.root)
  assert.equal(plan.args.at(-1),args.args[0])
  const log=[]
  await ctx.stream(plan.ticket,e=>log.push(e))
  assert.equal(log.at(-1).code,5)
  assert.ok(log.some(e=>e.type==='stdout'&&e.text.includes(args.args[0])))
  assert.ok(log.some(e=>e.type==='stderr'&&e.text.includes('err')))
  await assert.rejects(ctx.stream(plan.ticket,()=>{}))
  await assert.rejects(ctx.call('pythonPlan',{...args,cwd:'..'}))
  await assert.rejects(ctx.call('pythonPlan',{...args,interpreter:process.execPath}))
  const changed=await ctx.call('pythonPlan',args)
  await writeFile(script,'raise Exception()')
  await assert.rejects(ctx.stream(changed.ticket,()=>{}))
})

test('Python stops its process tree on cancel and enforces the deadline',native,async t=>{
  const ctx=await project(t)
  await writeFile(join(ctx.root,'run.py'),[
    'import subprocess, sys, time',
    'child = subprocess.Popen([sys.executable,"-c","import time; time.sleep(20)"])',
    'print(child.pid,flush=True)',
    'time.sleep(20)'
  ].join('\n'))
  const {interpreters}=await ctx.call('pythonOptions')
  for(const cancel of [true,false]) {
    const plan=await ctx.call('pythonPlan',{input:'run.py',interpreter:interpreters[0],timeout:cancel?10:2})
    const controller=new AbortController()
    let pid,exit
    const started=Date.now()
    await ctx.stream(plan.ticket,e=>{
      if(e.type==='stdout'){pid=Number(e.text);if(cancel)controller.abort()}
      if(e.type==='exit')exit=e
    },controller.signal)
    assert.ok(pid>0)
    assert.ok(Date.now()-started<10_000,'Child was left running until its natural exit')
    assert.equal(exit.reason,cancel?'cancel':'timeout')
    assert.throws(()=>process.kill(pid,0),{code:'ESRCH'})
  }
})

test('an explicitly selected venv and working directory are used without activation scripts',native,async t=>{
  const ctx=await project(t)
  const {interpreters:[system]}=await ctx.call('pythonOptions')
  const env=join(ctx.root,'.venv')
  await promisify(execFile)(system,['-m','venv','--without-pip',env],{windowsHide:true,timeout:20_000})
  await mkdir(join(ctx.root,'work'))
  await writeFile(join(ctx.root,'script.py'),'import os,sys\nprint(sys.prefix)\nprint(os.getcwd())')
  const {interpreters}=await ctx.call('pythonOptions')
  const interpreter=interpreters.find(name=>name.startsWith(env))
  assert.ok(interpreter)
  const plan=await ctx.call('pythonPlan',{input:'script.py',cwd:'work',interpreter})
  let output=''
  await ctx.stream(plan.ticket,e=>{if(e.type==='stdout')output+=e.text})
  assert.deepEqual(output.trim().split(/\r?\n/),[env,join(ctx.root,'work')])
})
