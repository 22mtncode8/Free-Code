import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, realpath, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { packageTools } from '../src/setup/download.mjs'

const contents=Buffer.from('verified model bytes')
const spec={name:'fixture',url:'https://example.invalid/runtime',sha:createHash('sha256').update(contents).digest('hex'),file:'model-v1.dat',bytes:contents.length}
const response=(body=contents,options={})=>{
  const r=new Response(body,options)
  Object.defineProperty(r,'url',{value:spec.url})
  return r
}
async function fixture(t) {
  const home=await realpath(await mkdtemp(path.join(tmpdir(),'fc-packages-')))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const folder=path.join(home,'runtime','packages')
  await mkdir(folder,{recursive:true})
  const target=path.join(folder,spec.file)
  return {home,target,part:target+'.part'}
}

test('installer verifies the artifact before publication, reuses it and repairs damaged cache files',async t=>{
  const {home,target}=await fixture(t)
  let calls=0
  const events=[]
  const {obtain}=packageTools({home,request:async()=>{calls++;return response()},progress:e=>events.push(e)})
  assert.equal(await obtain(spec),target)
  assert.deepEqual(await readFile(target),contents)
  assert.equal(events.at(-1).phase,'verify')
  assert.ok(events.some(e=>e.phase==='download' && e.percent===100))
  await obtain(spec)
  assert.equal(calls,1)
  await writeFile(target,Buffer.alloc(contents.length))
  await obtain(spec)
  assert.equal(calls,2)
  assert.deepEqual(await readFile(target),contents)
})

test('models may use one isolated directory for original filenames without escaping the cache',async t=>{
  const {home,target}=await fixture(t)
  const {obtain}=packageTools({home,request:async()=>response()})
  const file=await obtain({...spec,folder:'vision-2.0',file:'model.onnx.data'})
  assert.equal(file,path.join(path.dirname(target),'vision-2.0','model.onnx.data'))
  assert.deepEqual(await readFile(file),contents)
  for (const folder of ['..','../output','sub/dir','NUL','C:\\bad']) {
    await assert.rejects(obtain({...spec,folder}),/имя/)
  }
})

test('interrupted plugin downloads resume from the verified prefix or restart after HTTP 200',async t=>{
  const {home,target,part}=await fixture(t)
  for(const partial of [true,false]) {
    await writeFile(part,contents.subarray(0,6))
    const {obtain}=packageTools({home,request:async(url,{headers})=>{
      assert.equal(headers.Range,'bytes=6-')
      if (!partial) return response()
      const total=contents.length
      return response(contents.subarray(6),{status:206,headers:{'Content-Range':'bytes 6-'+(total-1)+'/'+total}})
    }})
    await obtain(spec)
    assert.deepEqual(await readFile(target),contents)
    await rm(target)
  }
})

test('model downloads append bounded out-of-order ranges in order and resume an arbitrary prefix',async t=>{
  const {home,target,part}=await fixture(t)
  const ranges=[],received=[],progress=[]
  const file={...spec,url:'https://huggingface.co/test/resolve/rev/file'}
  await writeFile(part,contents.subarray(0,3))
  const download=packageTools({home,rangeSize:4,progress:e=>progress.push(e.loaded),request:async(url,{headers})=>{
    const [,first,last]=/^bytes=(\d+)-(\d+)$/.exec(headers.Range).map(Number)
    ranges.push(first)
    if (first===3) await new Promise(resolve=>setTimeout(resolve,30))
    received.push(first)
    return response(contents.subarray(first,last+1),{status:206,headers:{
      'Content-Range':'bytes '+first+'-'+last+'/'+file.bytes
    }})
  }})
  assert.equal(await download.obtain(file),target)
  assert.deepEqual(ranges,[3,7,11,15,19])
  assert.equal(received[0],7)
  assert.deepEqual(progress,[3,7,11,15,19,20,undefined])
  assert.deepEqual(await readFile(target),contents)
})

test('a later connection failure gets its own retry budget without downloading prior chunks twice',async t=>{
  const {home,target}=await fixture(t)
  const file={...spec,url:'https://huggingface.co/test/resolve/rev/file'}
  const attempts=new Map()
  await packageTools({home,rangeSize:4,request:async(url,{headers})=>{
    const [,start,last]=/^bytes=(\d+)-(\d+)$/.exec(headers.Range).map(Number)
    const count=(attempts.get(start)||0)+1
    attempts.set(start,count)
    if (start>0 && count===1) return response(null,{status:503})
    return response(contents.subarray(start,last+1),{status:206,headers:{
      'Content-Range':'bytes '+start+'-'+last+'/'+file.bytes
    }})
  }}).obtain(file)
  assert.deepEqual(await readFile(target),contents)
  assert.deepEqual([...attempts.values()],[1,2,2,2,2])
})

test('range requests restart exactly once in full mode if the server ignores Range',async t=>{
  const {home,target,part}=await fixture(t)
  const file={...spec,url:'https://huggingface.co/test/resolve/rev/file'}
  await writeFile(part,contents.subarray(0,2))
  let full=0
  await packageTools({home,rangeSize:5,request:async(url,{headers})=>{
    if (!headers.Range) full++
    return response()
  }}).obtain(file)
  assert.equal(full,1)
  assert.deepEqual(await readFile(target),contents)
  assert.throws(()=>packageTools({home,rangeSize:0}),/диапазон/)
})

test('a damaged partial file is discarded and retried once from the beginning', async t=>{
  const {home,target,part}=await fixture(t)
  await writeFile(part,Buffer.from('bad'))
  const ranges=[]
  const {obtain}=packageTools({home,request:async(url,{headers})=>{
    ranges.push(headers.Range)
    if (!headers.Range) return response()
    const total=contents.length
    return response(contents.subarray(3),{status:206,headers:{'Content-Range':'bytes 3-'+(total-1)+'/'+total}})
  }})
  assert.equal(await obtain(spec),target)
  assert.deepEqual(ranges,['bytes=3-',undefined])
  assert.deepEqual(await readFile(target),contents)
})

test('invalid response, bad hash, cancellation or user-controlled paths cannot publish a component',async t=>{
  const {home,target,part}=await fixture(t)
  const controller=new AbortController()
  const {obtain,unpack}=packageTools({home,request:async()=>response(Buffer.alloc(contents.length)),signal:controller.signal})
  await assert.rejects(obtain(spec),/контрольная сумма/)
  await assert.rejects(readFile(part),{code:'ENOENT'})
  await assert.rejects(unpack({zip:target,folder:'unknown',check:()=>true}),/не проверен/)
  await assert.rejects(obtain({...spec,file:'../test'}),/имя/)
  await assert.rejects(obtain({...spec,url:'http://example.invalid/'}),/описание/)
  await writeFile(part,contents.subarray(0,5))
  const bad=packageTools({home,request:async()=>response('bad',{status:206,headers:{'Content-Range':'bytes 1-3/7'}})})
  await assert.rejects(bad.obtain(spec),/диапазон/)
  assert.deepEqual(await readFile(part),contents.subarray(0,5))
  controller.abort()
  await assert.rejects(obtain(spec),{name:'AbortError'})
  await assert.rejects(readFile(target),{code:'ENOENT'})
})

test('runtime directories pointing elsewhere are rejected without writing to the destination',async t=>{
  const {home}=await fixture(t)
  const other=path.join(home,'outside')
  await mkdir(other)
  const base=path.join(home,'nested')
  await mkdir(base)
  await symlink(other,path.join(base,'runtime'),process.platform==='win32'?'junction':'dir')
  const {obtain}=packageTools({home:base,request:async()=>assert.fail('download must not start')})
  await assert.rejects(obtain(spec),/Небезопасный путь/)
  await assert.rejects(readFile(path.join(other,'packages',spec.file)),{code:'ENOENT'})
})

test('a shared versioned package repairs broken files and reuses a working install without its archive',async t=>{
  const {home}=await fixture(t)
  const tree=path.join(home,'bundle','bin')
  const file=path.join(home,'bundle.tar')
  await mkdir(tree,{recursive:true})
  await writeFile(path.join(tree,'program'),contents)
  const tar=process.platform==='win32'?path.join(process.env.SystemRoot,'System32','tar.exe'):'tar'
  await promisify(execFile)(tar,['-cf',file,'-C',home,'bundle/bin/program'],{windowsHide:true})
  const archive=await readFile(file)
  const source={...spec,file:'bundle.tar',bytes:archive.length,sha:createHash('sha256').update(archive).digest('hex')}
  let requests=0
  const tools=packageTools({home,request:async()=>{requests++;return response(archive)}})
  const install=repair=>tools.unpack({archive:source,group:'ffmpeg',folder:'9.1',stripRoot:true,
    entries:['bundle/bin/program'],repair,check:async root=>assert.deepEqual(await readFile(path.join(root,'bin','program')),contents)})
  const target=await install(true)
  assert.equal(target,path.join(home,'runtime','ffmpeg','9.1'))
  await writeFile(path.join(target,'bin','program'),'damaged')
  await assert.rejects(install(false),assert.AssertionError)
  assert.equal(await install(true),target)
  assert.deepEqual(await readFile(path.join(target,'bin','program')),contents)
  await rm(path.join(home,'runtime','packages',source.file))
  assert.equal(await install(true),target)
  assert.equal(requests,1)
  await assert.rejects(tools.unpack({archive:source,group:'../outside',folder:'9.1',check:()=>true}),/имя/)
})
