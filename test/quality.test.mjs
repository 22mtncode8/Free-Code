import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { paths } from '../src/paths.mjs'
import { inspectSource, inspectSourceAsync, qualityPlugin } from '../src/plugins/quality.mjs'

const page = source => inspectSource('index.html',source,{document:true,standalone:true})
const codes = issues => issues.map(item=>item.code)

test('a restaurant page reports concrete dead links, dummy artwork and invented example address',()=>{
  const result=page(`<!doctype html>
<html lang="ru"><head>
<link href="https://fonts.example/styles.css" rel="stylesheet">
</head><body>
<div class="card-img">🌮</div><a href="#">Подробнее</a>
<a href="#hours">Часы работы</a>
<footer>Москва, ул. Примерная, д. 1</footer>
</body></html>`)
  assert.equal(result.kind,'html')
  assert.deepEqual(result.errors,[])
  const warnings=Object.fromEntries(result.warnings.map(x=>[x.code,x.line]))
  assert.deepEqual(warnings,{'external-resource':3,'emoji-image':5,'placeholder-link':5,
    'missing-fragment':6,'placeholder-address':7,'missing-viewport':2})
})

test('only whole-page generation requires a closed html root, and apparent tags in data do not count',()=>{
  assert.deepEqual(page('<html>ok</html>').errors,[])
  assert.deepEqual(inspectSource('tile.htm','<p>Fragment</p>').errors,[])
  for (const source of ['','<p>Fragment</p>', '<html><body>Cut', '<html><!-- </html> -->',
    '<html><script>const text="</html>"</script>', '<html><textarea></html></textarea>']) {
    assert.ok(codes(page(source).errors).includes('incomplete-document'),source)
  }
  for (const tag of ['script','style']) {
    assert.ok(codes(page('<html>\n<'+tag+'>x</html>').errors).includes('unclosed-tag'))
  }
})

test('links resolve later ids and old anchors, scripts, comments and template markup are not rendered content',()=>{
  const result=page(`<!-- No <img> --> <HTML lang=ru>
  <head><META name='viewport' content="width=device-width">
  <style>body::after{content:"<img>"}</style></head>
  <body><a href='#привет'>Привет</a><a href="#one%20two">Поиск</a><a href="#top">↑</a>
  <a href="#legacy">Старое</a><a name="legacy"></a><div id="one two">OK</div>
  <a href="https://example.test/">Статья</a><a href="#" onclick="go()">Дальше</a>
  <img alt="" src="data:image/png;base64,abc"><section id="привет" title="a > b"></section>
  <button type="button" id="toggle">Наверх</button>
  <script>const s = '<a href="#">Подробнее</a>'</script>
  <script type="application/json">{"settings":true}</script>
  <template><div id="привет"><a href="#">Template entry</a></div></template>
  </body></HTML>`)
  assert.deepEqual(result,{kind:'html',errors:[],warnings:[]})
})

test('reports inactive controls, duplicate ids, accessibility omissions and remote styles separately',()=>{
  const source=`<html><meta name="viewport">
  <style>div {background:url(//static.example/img.png)}</style>
  <div id="A"></div><img id="A" src="./logo.png"><button disabled>Далее</button>
  <a href="javascript:void(0)">Пусто</a><p>Lorem ipsum dolor sit amet</p></html>`
  const result=page(source)
  for (const code of ['inactive-control','missing-alt','duplicate-id','placeholder-link','external-resource','placeholder-copy'])
    assert.ok(codes(result.warnings).includes(code),code)
  assert.ok(!codes(inspectSource('x.html',source).warnings).includes('external-resource'))
})

test('distinguishes dead controls from buttons linked to forms or native commands',()=>{
  const result=inspectSource('panel.html',[
    '<form><button>Send</button></form>',
    '<button>Nothing</button>',
    '<a class="btn">Contact us</a>',
    '<button form="order">Send</button>',
    '<button popovertarget="details">Details</button>',
    '<a name="section"></a>'
  ].join('\n'))
  assert.deepEqual(result.warnings.map(x=>[x.code,x.line]),[['inactive-control',2],['inactive-control',3]])
})

test('scripts are parsed without execution, diagnostics point to their original lines and do not echo data',()=>{
  const js='globalThis.__freeCodeQualityExecuted = true; throw Error("not executed")'
  assert.deepEqual(inspectSource('safe.js',js),{kind:'javascript',errors:[],warnings:[]})
  const result=page('<html>\r\n<script>'+js+'</script>\r\n<script>\r\nconst secretText = ;\r\n</script></html>')
  assert.equal(globalThis.__freeCodeQualityExecuted,undefined)
  assert.deepEqual(codes(result.errors),['js-syntax'])
  assert.equal(result.errors[0].line,4)
  assert.doesNotMatch(JSON.stringify(result),/secretText/)
  assert.equal(inspectSource('bad.js','x;\nconst = 2').errors[0].line,2)
  assert.equal(inspectSource('data.json','{\n "value":, }').errors[0].line,2)
  assert.deepEqual(inspectSource('data.JSON','\uFEFF{}'),{kind:'json',errors:[],warnings:[]})
  assert.deepEqual(inspectSource('plain.txt','hello'),{kind:null,errors:[],warnings:[]})
})

test('module syntax and server templates do not trigger fatal classic-script errors',()=>{
  for (const source of ['import x from "./mod.js"; x()','export const x=1','await Promise.resolve()','console.log(import.meta.url)']) {
    assert.deepEqual(inspectSource('app.js',source).errors,[])
    assert.deepEqual(page('<html><script type=module>'+source+'</script></html>').errors,[])
  }
  assert.deepEqual(page('<html><script>const name = {{ value | safe }};</script></html>').errors,[])
  assert.deepEqual(inspectSource('snippet.html','<script>const s="{{insert}}"</script>').warnings,[])
  assert.deepEqual(page('<html><script type="application/ld+json">{"a":1}</script></html>').errors,[])
})

test('module checks parse imports, exports and strict mode without loading or running code',async()=>{
  const source='import "./absent.js";\nexport const data = await missing();\nthrow Error("never reached")'
  for (const file of ['app.mjs','app.js']) {
    assert.deepEqual(await inspectSourceAsync(file,source),{kind:'javascript',errors:[],warnings:[]})
    const broken=await inspectSourceAsync(file,'const data = 1;\r\nexport const privateName = ;')
    assert.deepEqual(codes(broken.errors),['js-syntax'])
    assert.equal(broken.errors[0].line,2)
    assert.doesNotMatch(JSON.stringify(broken),/privateName|\[stdin\]/)
    assert.deepEqual(broken.warnings,[])
  }
  assert.ok((await inspectSourceAsync('strict.mjs','with (data) {}')).errors.length)
  assert.deepEqual((await inspectSourceAsync('wrap.cjs','return 2')).errors,[])
  assert.ok((await inspectSourceAsync('wrap.cjs','export const x=1')).errors.length)
})

test('multiple module blocks stay isolated and point at the failing HTML line',async()=>{
  const source=[
    '<html><meta name="viewport">',
    '<script type=module>export const x=1;</script>',
    '<script type=module>export const x=2;</script>',
    '<script type="module" src="absent.mjs">export const x = ;</script>',
    '<script',
    ' type="module">',
    'import "./missing.js";',
    'export const value = ;',
    '</script>',
    '<script>const text = ;</script></html>'
  ].join('\r\n')
  const result=await inspectSourceAsync('page.html',source,{document:true})
  assert.deepEqual(result.errors.map(x=>[x.code,x.line]),[['js-syntax',8],['js-syntax',10]])
  assert.deepEqual(result.warnings,[])
  const fragment=await inspectSourceAsync('template.html','<script type=module>export const name = {{ value }};</script>')
  assert.deepEqual(codes(fragment.warnings),['template-unchecked'])
  assert.deepEqual(fragment.errors,[])
})

test('literal template markers do not mask real syntax errors or distort the first-line column',async()=>{
  for (const tag of ['<script>','<script type=module>']) {
    const source=tag+'const s = "{{literal}}";\nconst n = ;</script>'
    const result=await inspectSourceAsync('snippet.html',source)
    assert.deepEqual(codes(result.errors),['js-syntax'])
    assert.equal(result.errors[0].line,2)
  }
  const inline='<main><script type=module>export const x = ;</script></main>'
  const result=await inspectSourceAsync('page.html',inline)
  assert.ok(result.errors[0].message.includes(String(inline.indexOf(';')+1)))
})

test('many module tags trigger one explicit limit warning',async()=>{
  const report=await inspectSourceAsync('snippet.html','<script type=module>export const n = 1</script>'.repeat(36))
  assert.deepEqual(codes(report.warnings),['script-limit'])
  assert.deepEqual(report.errors,[])
})

test('asynchronous checks support abort and keep simple, non-module results unchanged',async()=>{
  const controller=new AbortController()
  const running=inspectSourceAsync('file.mjs','export const x=1',{signal:controller.signal})
  controller.abort()
  await assert.rejects(running,{name:'AbortError'})
  await assert.rejects(inspectSourceAsync('file.js','x()',{signal:controller.signal}),{name:'AbortError'})
  for (const [file,source] of [['data.json','{}'],['app.js','x()'],['part.html','<p>Text</p>']])
    assert.deepEqual(await inspectSourceAsync(file,source),inspectSource(file,source))
})

test('malformed, repetitive markup produces a bounded report',()=>{
  const result=page('<html>'+'<img src=x><a href="#">'.repeat(8000)+'<script>const = ;</script></html>')
  assert.ok(result.warnings.length>0 && result.warnings.length<=16)
  assert.ok(codes(result.errors).includes('js-syntax'))
  assert.ok(page('<html>'+ '<a title="'.repeat(20000)).errors.length)
  assert.ok(codes(page('<html>'+'<script>x()</script>'.repeat(2000)+'</html>').warnings).includes('script-limit'))
})

test('quality.check reads one bounded local file, denies traversal and honours cancellation',async t=>{
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'fc-quality-')))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const ctx={...paths(root),root,signal:new AbortController().signal}
  const tool=qualityPlugin.tools.find(tool=>tool.name==='quality.check')
  assert.deepEqual(tool.permissions,['read'])
  await writeFile(path.join(root,'example.html'),'<html><img src="https://example.test/"></html>')
  await writeFile(path.join(root,'binary.js'),Buffer.from([0,41,0]))
  await writeFile(path.join(root,'oversized.js'),' '.repeat(2*1024*1024+1))
  const result=await tool.run({path:'example.html'},ctx)
  assert.equal(result.path,'example.html')
  assert.ok(codes(result.warnings).includes('missing-alt'))
  await writeFile(path.join(root,'example.html'),'<html><body>Cut')
  assert.ok(codes((await tool.run({path:'example.html'},ctx)).errors).includes('incomplete-document'))
  await writeFile(path.join(root,'example.html'),'<!-- <html> --><p>Valid fragment</p>')
  assert.deepEqual((await tool.run({path:'example.html'},ctx)).errors,[])
  await writeFile(path.join(root,'example.mjs'),'export const x = ;')
  assert.ok(codes((await tool.run({path:'example.mjs'},ctx)).errors).includes('js-syntax'))
  for (const file of ['../test.js','binary.js','oversized.js','file.exe']) await assert.rejects(tool.run({path:file},ctx))
  await assert.rejects(tool.run({path:'example.html'},{...ctx,signal:AbortSignal.abort()}),{name:'AbortError'})
})
