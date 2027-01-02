import test from 'node:test'
import assert from 'node:assert/strict'
import { reactBundle } from '../src/react-bundle.mjs'
import { locks } from '../src/design-sources/resources.mjs'

const source=[
  'import React, { useState } from "react";',
  'import { createRoot } from "react-dom/client"',
  'const App=()=> <main><style>{"main{color:navy}"}</style><svg xmlns="http://www.w3.org/2000/svg"><path fill="url(#ink)" /></svg>Привет</main>',
  'createRoot(document.getElementById("root")).render(<App/>)'
].join('\n')
const options={source,signal:AbortSignal.timeout(240000),assertSiteAccess:()=>{throw Error('before install')}}

test('rejects invalid files and disallowed dependencies before preparing packages',async()=>{
  for (const bad of [null,'','  ','\0'+source,'я'.repeat(65537),'\uDFFF']) {
    await assert.rejects(reactBundle({...options,source:bad}),/128 КиБ/)
  }
  for (const line of ['import "./custom.css";','import X from "react/server";','import {X} from "other";',
    'const r = require /* comment */ ("fs");','export {a} from "./data";','const x=import /* split */ ("./part");',
    String.raw`const x=requ\u0069re("fs")`,'/** @jsxImportSource elsewhere */','//# sourceMappingURL=./map',
    'export * from "other"']) {
    await assert.rejects(reactBundle({...options,source:source+'\n'+line}),/статические импорты/)
  }
  await assert.rejects(reactBundle({...options,source:'import Bad from "./bad";\n'+source}),/статические импорты/)
  await assert.rejects(reactBundle({...options,source:source.replace('"root"','"foo"')}),/#root/)
  await assert.rejects(reactBundle({...options,title:'x'.repeat(201)}),/название/)
})

test('resources are local and an access denial or abort precedes any build',async()=>{
  for (const text of ['<img src="./bad.png" />','<video src={remote}/>','fetch("/files")',
    'const css="url(../icon.svg)"','const css="url(\'/icon.png\')"','<a href="//example.org"/>',
    '<link rel="stylesheet"/>','<script/>','new WebSocket("wss://example.org")']) {
    await assert.rejects(reactBundle({...options,source:source+'\n'+text}),/автономной/)
  }
  await assert.rejects(reactBundle(options),/before install/)
  await assert.rejects(reactBundle({...options,signal:AbortSignal.abort()}),{name:'AbortError'})
})

test('isolated pinned React build returns six portable files with attribution and no host execution',
  {skip:process.env.FREE_CODE_REACT_BUNDLE_TEST!=='1'},async()=>{
    let checks=0
    const args={...options,lang:'ru" onload="bad',title:'</title><script>unexpected</script>&',
      assertSiteAccess:()=>{checks++}}
    const files=await reactBundle(args)
    assert.ok(checks>=3)
    assert.deepEqual([...files.keys()].sort(),['THIRD_PARTY_NOTICES','index.html','main.jsx','package-lock.json','package.json','preview.html'])
    assert.equal(files.get('main.jsx'),source)
    assert.deepEqual(JSON.parse(files.get('package-lock.json')),locks.react)
    assert.deepEqual(JSON.parse(files.get('package.json')).dependencies,locks.react.packages[''].dependencies)
    assert.match(files.get('index.html'),/src="\.\/main\.jsx"/)
    const preview=files.get('preview.html')
    assert.match(preview,/box-sizing:border-box/)
    assert.match(preview,/Content-Security-Policy.*default-src 'none'/)
    assert.match(preview,/lang="ru&quot; onload=&quot;bad"/)
    assert.match(preview,/&lt;\/title&gt;&lt;script&gt;unexpected&lt;\/script&gt;&amp;/)
    assert.doesNotMatch(preview,/<script[^>]*\bsrc=|<script>unexpected/)
    assert.match(preview,/fc-design-notices">THIRD_PARTY_NOTICES/)
    for (const name of ['react','react-dom','scheduler']) {
      assert.ok(files.get('THIRD_PARTY_NOTICES').includes(name+'@'+locks.react.packages['node_modules/'+name].version))
    }
    await assert.rejects(reactBundle({...args,source:source+'\nconst privateDraftName = ('}),error=>
      /синтаксис JSX/.test(error.message) && !/privateDraftName|[\\/]/.test(error.message))
  })
