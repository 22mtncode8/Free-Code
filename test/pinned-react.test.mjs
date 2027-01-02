import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { locks } from '../src/design-sources/resources.mjs'
import { pinnedReact, reactEntries } from '../src/setup/pinned-react.mjs'
import { withPinnedSiteDependencies } from '../src/site-dependencies.mjs'
import { buildSite } from '../src/site-build.mjs'
import { paths } from '../src/paths.mjs'

const lookup=async()=>null
const windows=process.platform==='win32'
const block=(name,type='0')=>{
  const b=Buffer.alloc(512)
  b.write(name)
  b.write('00000000000',124)
  b.write(type,156)
  b.write('ustar\0'+'00',257)
  return b
}
const archive=(...parts)=>Buffer.concat([block('package/package.json'),...parts,Buffer.alloc(1024)])

test('pinned tar reader accepts simple regular files and rejects ambiguous or unsafe paths and metadata',()=>{
  assert.deepEqual([...reactEntries(archive(block('package/cjs/index.js'))).keys()],['package.json','cjs/index.js'])
  for (const name of ['package/Package.json','package/../x','package/x/../y','package//absolute',
    'package/C:/x','/package/x','different/path','package/a\\b','package/nul.txt','package/CON','package/x.','package/b\0other']) {
    assert.throws(()=>reactEntries(archive(block(name))))
  }
  for (const type of ['1','2','5','x','g','L']) assert.throws(()=>reactEntries(archive(block('package/x',type))))
  const prefix=block('package/x')
  prefix.write('redirect',345)
  assert.throws(()=>reactEntries(archive(prefix)))
  assert.throws(()=>reactEntries(archive().subarray(0,1024)))
  assert.throws(()=>reactEntries(Buffer.alloc(8*1024**2+512)))
  const large=block('package/file')
  large.write('77777777777',124)
  assert.throws(()=>reactEntries(archive(large)))
})

test('missing npm cannot authorize any other lock, including copies of the built-in lock',async()=>{
  assert.ok(pinnedReact(locks.react))
  for(const entry of [structuredClone(locks.react),locks.motion]) {
    assert.equal(pinnedReact(entry),false)
    await assert.rejects(withPinnedSiteDependencies(entry,AbortSignal.timeout(5000),assert.fail,
      {lookup,request:assert.fail}),/Не найден npm/)
  }
})

test('Windows fallback checks exact registry request, abort, digest before unpacking and stream size',{skip:!windows},async()=>{
  const run=(request,signal=AbortSignal.timeout(5000))=>withPinnedSiteDependencies(locks.react,signal,assert.fail,{lookup,request})
  const controller=new AbortController()
  controller.abort()
  await assert.rejects(run(assert.fail,controller.signal),{name:'AbortError'})
  await assert.rejects(run(async(url,options)=>{
    assert.equal(url,locks.react.packages['node_modules/react'].resolved)
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    assert.ok(options.signal instanceof AbortSignal)
    return new Response('invalid gzip')
  }),/контрольная сумма/)
  await assert.rejects(run(async()=>new Response('',{status:302})),/Реестр npm/)
  await assert.rejects(run(async()=>{throw TypeError('fetch failed')}),/реестра npm/)
  await assert.rejects(run(async()=>new Response('',{headers:{'content-length':'5000000'}})),/Некорректный архив/)
  await assert.rejects(run(async()=>new Response(Buffer.alloc(2*1024**2+1))),/Некорректный архив/)
})

test('no npm on Windows builds an isolated React snapshot using only the three pinned cached tarballs',
  {skip:!windows || process.env.FREE_CODE_PINNED_REACT_TEST!=='1'},async()=>{
    const signal=AbortSignal.timeout(90000)
    const seen=[]
    const request=async url=>{
      seen.push(url)
      const pkg=Object.values(locks.react.packages).find(item=>item.resolved===url)
      const hash=Buffer.from(pkg.integrity.slice(7),'base64').toString('hex')
      const cache=path.join(tmpdir(),'free-code-npm-cache','_cacache','content-v2','sha512')
      return new Response(await readFile(path.join(cache,hash.slice(0,2),hash.slice(2,4),hash.slice(4))))
    }
    let temp
    await withPinnedSiteDependencies(locks.react,signal,async folder=>{
      const root=temp=await realpath(folder)
      const source='import {createRoot} from "react-dom/client";createRoot(document.getElementById("root")).render(<h1>React test</h1>)'
      const files=new Map([['index.html','<html><body><div id="root"></div><script src="./main.jsx"></script></body></html>'],['main.jsx',source]])
      const bundle=await buildSite({root,signal,...paths(root)},'index.html',files)
      assert.match(bundle.get('__fc_app.js').toString(),/React test/)
    },{lookup,request})
    assert.deepEqual(seen,Object.values(locks.react.packages).slice(1).map(item=>item.resolved))
    await assert.rejects(realpath(temp),{code:'ENOENT'})
  })
