// Build a saved JSX response as-is, with only an empty root, a pinned Input
// component and the audited React toolchain. Never execute the JSX in Node.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../src/store.mjs'
import { paths } from '../src/paths.mjs'
import { context } from '../src/assistant.mjs'
import { buildSite } from '../src/site-build.mjs'
import { withPinnedSiteDependencies } from '../src/site-dependencies.mjs'
import { locks } from '../src/design-sources/resources.mjs'
import { addItem } from '../src/design-sources/install.mjs'

const name=process.argv[2]
assert.match(name||'',/^live-react-[a-zA-Z0-9_-]+$/)
const dir=path.resolve('.local','fc08-sites',name)
const signal=AbortSignal.timeout(240000)
const home=await mkdtemp(path.join(tmpdir(),'fc-live-react-'))
const store=await openStore(home,{mode:'agent',permissions:{read:'allow',write:'allow',web:'allow'}})
const save=async(name,data)=>writeFile(await paths(dir).output(name),data,{flag:'wx'})
try {
  const jsx=await readFile(path.join(dir,'main.jsx'),'utf8')
  const dom='<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Тихая глина</title></head><body><div id="root"></div><script type="module" src="./src/main.jsx"></script></body></html>'
  const row=store.chats()[0]
  const ctx=context(store,row,signal)
  const part=await addItem('shadcn',{item:'input'},{...ctx,assertSiteAccess:()=>signal.throwIfAborted()})
  const tsx=await readFile(await ctx.input(part.path+'/input.tsx'),'utf8')
  const notices=await readFile(await ctx.input(part.path+'/THIRD_PARTY_NOTICES'),'utf8')
  assert.match(notices,/react@19\.2\.4/)
  assert.match(notices,/input\.tsx/)
  const files=new Map([['index.html',dom],['src/main.jsx',jsx],['src/input.tsx',tsx]])
  const page=await withPinnedSiteDependencies(locks.react,signal,async work=>{
    const root=await realpath(work)
    const bundle=await buildSite({root,...paths(root),signal},'index.html',files)
    const script=bundle.get('__fc_app.js').toString('utf8').replace(/<\/script/gi,'<\\/script')
    const html=bundle.get('/').toString('utf8')
    assert.ok(html.includes('__fc_app.js'))
    const credit=notices.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    return html.replace('<script type="module" src="./__fc_app.js"></script>',
      ()=>'<template id="fc-design-notices">THIRD_PARTY_NOTICES\n'+credit+'</template><script type="module">'+script+'</script>')
  })
  for(const [file,text] of files)await save('source/'+file,text)
  await save('source/package.json',JSON.stringify({private:true,dependencies:locks.react.packages[''].dependencies},null,2))
  await save('source/package-lock.json',JSON.stringify(locks.react,null,2))
  await save('THIRD_PARTY_NOTICES',notices)
  await save('index.html',page)
  assert.equal(jsx,await readFile(path.join(dir,'source/src/main.jsx'),'utf8'))
  console.log('Built unmodified JSX',name,'·',Buffer.byteLength(page),'bytes')
} finally { store.close();await rm(home,{recursive:true,force:true,maxRetries:3}) }
