import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { serveGame } from '../src/diagnostics/local.mjs'
import { layoutPlugin } from '../src/plugins/layout.mjs'

const [tool]=layoutPlugin.tools
const native={skip:!process.env.FREE_CODE_TEST_NATIVE,timeout:85000}
const args={path:'demo/index.html'}

function fixture(siteDraft) {
  const ctx={
    root:tmpdir(),settings:{browserPath:''},siteDraft,sitePreview:true,
    signal:AbortSignal.timeout(60000),reads:0,checks:0,
    input:()=>{ctx.reads++;throw Error('No project reads')},
    prepareSite:()=>assert.fail('A draft must not trigger a build'),
    assertSiteAccess:()=>{ctx.checks++}
  }
  return ctx
}

test('only an authorized internal HTML draft of at most 256000 bytes can skip disk validation',async()=>{
  const ctx=fixture('<!doctype html><main>Draft</main>')
  for (const path of ['missing.htm','../site.html','private/index.html','src/main.tsx','test.html?path=x'])
    await assert.rejects(tool.run({path},ctx))
  await assert.rejects(tool.run({...args,siteDraft:'<html></html>'},ctx))
  for (const siteDraft of ['', ' ', 'ё'.repeat(128001)])
    await assert.rejects(tool.run(args,{...ctx,siteDraft}),/256000/)
  await assert.rejects(tool.run(args,{...ctx,signal:AbortSignal.abort()}),{name:'AbortError'})
  await assert.rejects(tool.run(args,{...ctx,assertSiteAccess:()=>{throw Error('Revoked')}}),/Revoked/)
  assert.equal(ctx.reads,0)
  await assert.rejects(tool.run(args,{...ctx,siteDraft:undefined}),/No project reads/)
  assert.equal(ctx.reads,1)
})

test('the private draft server serves only the exact root with the private header and never consults the project',async t=>{
  const ctx=fixture('ё'.repeat(128000))
  const options={draft:ctx.siteDraft,bundle:new Map([['private.css','secret']])}
  await assert.rejects(serveGame(ctx,args.path,{...options,shared:true}))
  const site=await serveGame(ctx,args.path,options)
  t.after(()=>site.close())
  const {headers,origin}=site
  assert.equal((await fetch(origin)).status,403)
  for (const request of ['/index.html','/private.css','/file.js','/?suffix','/%2F','/secret.png']) {
    const result=await fetch(origin+request,{headers})
    assert.equal(result.status,404,request)
  }
  assert.equal((await fetch(origin,{headers,method:'HEAD'})).status,404)
  const page=await fetch(origin,{headers})
  assert.equal(page.status,200)
  assert.equal(await page.text(),ctx.siteDraft)
  const csp=page.headers.get('content-security-policy')
  assert.match(csp,/default-src 'none'/)
  assert.doesNotMatch(csp,/'self'|allow-same-origin|allow-popups/)
  assert.equal(ctx.reads,0)
})

test('draft widths count rendered content only, without returning text or identifiers',native,async()=>{
  const ctx=fixture('<!doctype html><meta charset="utf-8"><style>body{margin:0}</style>'+
    '<main id="SECRET">SECRET</main><button>OK</button><button hidden>Secret</button>'+
    '<span style="opacity:0">Hidden</span><button style="opacity:0">Hidden</button>'+
    '<img width="12" height="12" alt="SECRET" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">'+
    '<img style="display:none" alt="SECRET"><script>document.querySelector("main").textContent+="!"</script>')
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,true,report.summary)
  assert.deepEqual(report.widths.map(w=>[w.width,w.visibleControls,w.visibleImages,w.textLength]),
    [[320,1,1,9],[390,1,1,9],[1280,1,1,9]])
  assert.ok(ctx.checks>=6)
  assert.equal(ctx.reads,0)
  assert.doesNotMatch(JSON.stringify(report),/SECRET|data:image/i)
})

const tabs='<div class="date-switcher"><button class="day-btn active" data-day="1">One</button>'+
  '<button class="day-btn" data-day="2">Two</button><button class="day-btn" data-day="3">Three</button></div>'
const dayPage='<!doctype html><meta charset="utf-8">'+tabs+'<main>PRIVATE_1</main><script>'+
  'for (const b of document.querySelectorAll("button")) b.onclick=()=>{' +
  'document.querySelector("main").textContent="PRIVATE_"+b.dataset.day}</script>'

test('an explicitly requested large image must remain legible on a phone even without scroll overflow',native,async()=>{
  const page='<!doctype html><meta charset="utf-8"><style>img{width:440px;height:auto}@media(max-width:600px){img{width:61px}}</style>'+
    '<img alt="PRIVATE_ART" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22512%22 height=%22512%22%3E%3Crect width=%22512%22 height=%22512%22/%3E%3C/svg%3E">'
  const ctx=fixture(page)
  ctx.prominentArt=true
  const result=await tool.run(args,ctx)
  assert.equal(result.ok,false,result.summary)
  assert.deepEqual(result.widths.map(r=>r.smallArt),[61,61,undefined,undefined])
  assert.ok(result.widths.every(r=>!r.overflow))
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_ART|data:image/i)
  const plain=await tool.run(args,fixture(page))
  assert.equal(plain.ok,true,plain.summary)
  const larger=fixture(page.replace('61px','225px'))
  larger.prominentArt=true
  assert.equal((await tool.run(args,larger)).ok,true)
})

test('only an opted-in draft probes a data switcher and exports counts, never labels or page contents',native,async()=>{
  const ctx=fixture(dayPage)
  ctx.probeDataSwitches=true
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,true,report.summary)
  assert.deepEqual(report.switches,{tested:3,distinct:3})
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE|day-btn|date-switcher|Two/)
  assert.equal(ctx.reads,0)
  const passive=fixture(dayPage.replace('document.querySelector("main").textContent=','throw Error("unexpected click");'))
  const untouched=await tool.run(args,passive)
  assert.equal(untouched.ok,true,untouched.summary)
  assert.equal(untouched.switches,undefined)
})

test('a real JS exception during the click probe reveals only its line and counts',native,async()=>{
  const source=dayPage.replace('document.querySelector("main").textContent=',
    '\nb.classList.contains(b.dataset.day).replace("PRIVATE_2","");document.querySelector("main").textContent=')
  const ctx=fixture(source)
  ctx.probeDataSwitches=true
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,false,report.summary)
  assert.deepEqual(report.switches,{tested:3,distinct:1})
  assert.ok(report.errors.length>0 && report.errors.every(e=>e==='Ошибка JavaScript в строке 2'),report.summary)
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE|day-btn|TypeError|\.replace|date-switcher/)
})

test('changing only the active class is not the same as displaying different results',native,async()=>{
  const ctx=fixture('<!doctype html>'+tabs+'<main>First</main><script>for(const b of document.querySelectorAll("button"))'+
    'b.onclick=()=>{ for(const k of document.querySelectorAll("button")) k.classList.toggle("active",k===b) }</script>')
  ctx.probeDataSwitches=true
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,false,report.summary)
  assert.deepEqual(report.switches,{tested:3,distinct:1})
  assert.equal(report.errors.length,0)
})

test('a switch check ignores a submitting group, links and unrelated actions',native,async()=>{
  const ctx=fixture('<!doctype html><form>'+tabs+'</form><a href="#info">Info</a>'+
    '<button>Delete</button><button>Pay</button><script>document.onclick=()=>{throw Error("unexpected")}</script>')
  ctx.probeDataSwitches=true
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,true,report.summary)
  assert.equal(report.switches,undefined)
})

test('explicit day selectors and pointer-operated date controls can be checked without assuming arbitrary blocks are buttons',native,async()=>{
  const examples=[
    '<div onclick="selectDay(1)">Day 1</div><div onclick="selectDay(2)">Day 2</div>',
    '<div class="date-button" data-date="1">One</div><div class="date-button" data-date="2">Two</div>'
  ]
  for (const example of examples) {
    const ctx=fixture('<!doctype html><style>.date-button{cursor:pointer}</style><section>'+example+
      '</section><main>Day 1</main><script>function selectDay(d){document.querySelector("main").textContent="Day "+d}'+
      'for(const b of document.querySelectorAll("[data-date]")) b.onclick=()=>selectDay(b.dataset.date)</script>')
    ctx.probeDataSwitches=true
    const report=await tool.run(args,ctx)
    assert.deepEqual(report.switches,{tested:2,distinct:2},report.summary)
  }
})

test('a gallery with the same caption and different pictures does not report a stuck text selector',native,async()=>{
  const pixel='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  const ctx=fixture('<!doctype html>'+tabs+'<img alt="a" src="'+pixel+'"><img alt="b" hidden src="'+pixel+
    '"><script>document.onclick=e=>{const second=e.target.dataset.day==="2";document.images[0].hidden=second;document.images[1].hidden=!second}</script>')
  ctx.probeDataSwitches=true
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,true,report.summary)
  assert.equal(report.switches,undefined)
})

const lightPage=(paint,attrs='')=>'<!doctype html><meta charset="utf-8">'+
  '<canvas width="280" height="240"></canvas><input id="PRIVATE_SLIDER" type="range" min="0" max="10" aria-label="Яркость" '+attrs+'>'+
  '<script>const s=document.querySelector("input"),c=document.querySelector("canvas"),p=c.getContext("2d");'+
  'function paint(){p.fillStyle='+paint+';p.fillRect(0,0,c.width,c.height)}paint();'+
  's.addEventListener("input",paint);s.onclick=()=>{throw Error("unexpected click")}</script>'

test('only a requested, isolated brightness range is exercised after rendering, returning one flag',native,async()=>{
  for(const [paint,expected] of [
    ['s.valueAsNumber>5?"#fff":"#000"',true],
    ['s.valueAsNumber>5?"#290030":"#002929"',false],
    ['"#060606"',false],
    ['"transparent"',undefined]
  ]) {
    const ctx=fixture(lightPage(paint))
    ctx.probeCanvasLight=true
    const report=await tool.run(args,ctx)
    assert.equal(report.lightResponse,expected,report.summary)
    assert.equal(report.ok,expected!==false,report.summary)
    assert.deepEqual(report.errors,[])
    assert.doesNotMatch(JSON.stringify(report),/PRIVATE_SLIDER|#290030|valueAsNumber/)
  }
})

test('a transparent drawing over its own solid CSS background can be measured without reading anything behind it',native,async()=>{
  const scene=lightPage('s.valueAsNumber>5?"rgba(100,250,255,.8)":"transparent"')
  for(const [bg,expected] of [['#050505',true],['linear-gradient(red,blue)',undefined]]){
    const ctx=fixture(scene.replace('<canvas','<canvas style="background:'+bg+'"'))
    ctx.probeCanvasLight=true
    const report=await tool.run(args,ctx)
    assert.equal(report.lightResponse,expected,report.summary)
    assert.deepEqual(report.errors,[])
  }
})

test('unrequested, ambiguous, disabled and form sliders do not receive events',native,async()=>{
  const page=lightPage('"#111"').replace('s.addEventListener("input",paint)','s.oninput=()=>{throw Error("unexpected input")}')
  for(const [doc,on] of [[page,false],[page+'<canvas></canvas>',true],[page.replace('<input','<input disabled'),true],
    [page.replace('<input','<form><input').replace('<script>','</form><script>'),true],[page.replace('Яркость','Цена'),true]]){
    const ctx=fixture(doc)
    ctx.probeCanvasLight=on
    const report=await tool.run(args,ctx)
    assert.equal(report.lightResponse,undefined)
    assert.deepEqual(report.errors,[])
  }
})

test('a decorative layer above a selector blocks real pointer hits even when a synthetic click would work',native,async()=>{
  const ctx=fixture(dayPage+'<style>.curtain{position:fixed;inset:0;pointer-events:none}'+
    '@media(min-width:900px){.curtain{pointer-events:auto}}</style><div class="curtain"></div>')
  ctx.probeDataSwitches=true
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,false,report.summary)
  assert.deepEqual(report.widths.map(r=>[r.width,r.coveredControls]),[[320,0],[390,0],[900,3],[1280,3]])
  assert.equal(report.switches,undefined)
  assert.doesNotMatch(JSON.stringify(report),/curtain|PRIVATE|day-btn/)
})

test('isolated drafts check the pointer over a slider and reset below the fold without clicks or input',native,async()=>{
  const source='<!doctype html><style>body{margin:0}main{position:relative;margin-top:920px;padding:24px}'+
    '.decor{position:absolute;inset:0}</style><main><input type="range" aria-label="PRIVATE_INTENSITY">'+
    '<button>Reset</button><div class="decor"></div></main>'+
    '<script>for(const k of ["click","input","change"])document.addEventListener(k,()=>{throw Error("unexpected activation")})</script>'
  for(const [doc,expected] of [[source,2],[source.replace('inset:0','inset:0;pointer-events:none'),0]]) {
    const report=await tool.run(args,fixture(doc))
    assert.deepEqual(report.errors,[])
    assert.ok(report.widths.every(r=>r.coveredControls===expected),report.summary)
    assert.equal(report.ok,expected===0)
    assert.doesNotMatch(JSON.stringify(report),/decor|PRIVATE_INTENSITY|Reset/)
  }
})

test('visible descendants, disabled buttons and controls outside the viewport are not blocked selectors',native,async()=>{
  const ctx=fixture('<!doctype html><button><b>Details</b></button><button disabled style="pointer-events:none">Later</button>'+
    '<div style="height:1400px"></div><button>Bottom</button>')
  const report=await tool.run(args,ctx)
  assert.ok(report.widths.every(r=>r.coveredControls===0))
})

test('a late floating block must not obscure the reading area of another paragraph',native,async()=>{
  const ctx=fixture('<!doctype html><style>body{margin:0}p{margin:0;line-height:32px}'+
    '.panel{position:absolute;inset:0 auto auto 0;background:#fff;width:100%;height:50px}'+
    '@media(min-width:700px){.panel{position:static}}</style>'+
    '<article><p>Opening hours</p></article><aside class="panel">Venue</aside>')
  const report=await tool.run(args,ctx)
  assert.ok(report.widths[0].textOverlap>=10)
  assert.ok(report.widths[1].textOverlap>=10)
  assert.equal(report.widths.at(-1).textOverlap,0)
  assert.doesNotMatch(JSON.stringify(report),/Opening|Venue|panel/)
})

test('a 320px-only fix cannot hide overflow on the next phone size',native,async()=>{
  const ctx=fixture('<!doctype html><style>body{margin:0}main{min-width:359px}'+
    '@media(max-width:320px){main{min-width:0}}</style><main>OK</main>')
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,false,report.summary)
  assert.deepEqual(report.widths.map(r=>[r.width,r.overflow]),
    [[320,0],[321,38],[390,0],[1280,0]],report.summary)
})

test('draft measurements include the start of intermediate responsive layouts',native,async()=>{
  const ctx=fixture('<!doctype html><style>body{margin:0}/* @media(min-width:420px){} */'+
    '@media(max-width:768px){main{color:#222}}'+
    '@media screen and (min-width:1024px){main{width:calc(100% + 64px)}}'+
    '@media(min-width:1280px){main{width:100%}}</style>'+
    '<main>OK</main><script>const text="<style>@media(min-width:555px){}</style>"</script>')
  const frames=[]
  ctx.onDraftPreview=images=>frames.push(...images)
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,false,report.summary)
  assert.deepEqual(report.widths.map(r=>[r.width,r.overflow]),
    [[320,0],[390,0],[769,0],[1024,64],[1280,0]],report.summary)
  assert.equal(frames.length,2)
})

test('a centered tall column can crop the first photo and overlap a heading with the next paragraph',native,async()=>{
  const ctx=fixture('<!doctype html><meta charset="utf-8"><style>'+
    '*{margin:0}body{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh}'+
    'body>*{flex:none}img{width:280px;height:760px}h1{font:60px/60px Arial;height:80px}'+
    'p{font:22px/30px Arial}h1 span{display:block}footer{height:160px}</style>'+
    '<img alt="PRIVATE PHOTO" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">'+
    '<h1><span>Alpha</span><span>Delta</span></h1><p>PRIVATE DESCRIPTION</p><footer></footer>')
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,false)
  for (const row of report.widths) {
    assert.ok(row.topClip>=110 && row.topClip<=120,JSON.stringify(row))
    assert.ok(row.textOverlap>=12,JSON.stringify(row))
    assert.equal(row.overflow,0)
  }
  assert.doesNotMatch(JSON.stringify(report),/Alpha|PRIVATE|Delta/)
})

test('decorative bleeds, intentional heading spans and nested scrollers are not a clipped page',native,async()=>{
  const gif='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  const ctx=fixture('<!doctype html><body style="margin:0"><img alt="" src="'+gif+'" style="position:absolute;top:-50px;width:180px;height:120px">'+
    '<div style="height:100px;overflow:auto"><img alt="ITEM" width="160" height="180" src="'+gif+'"><p>Scroll</p></div>'+
    '<h1 style="line-height:.7"><span>First</span><br><span>Second</span></h1><p>Visible</p>'+
    '<script>document.querySelector("div").scrollTop=72</script>')
  const report=await tool.run(args,ctx)
  for (const row of report.widths) {
    assert.equal(row.topClip,0,JSON.stringify(row))
    assert.equal(row.textOverlap,0,JSON.stringify(row))
  }
})

test('draft inspection blocks project resources, outside requests and navigation',native,async t=>{
  let hits=0
  const server=createServer((_req,res)=>{hits++;res.end()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const url='http://127.0.0.1:'+server.address().port+'/PRIVATE_DATA'
  const ctx=fixture('<!doctype html><img width="22" src="PRIVATE_DATA.png">'+
    '<script>fetch("'+url+'").catch(()=>{});fetch("assets/PRIVATE_DATA.json").catch(()=>{})</script>')
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,false,report.summary)
  assert.equal(report.widths.length,3)
  assert.ok(report.widths.every(w=>w.brokenImages===1))
  assert.ok(report.blocked>0)
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE_DATA|127\.0\.0\.1/)
  ctx.siteDraft='<!doctype html><script>location.replace("'+url+'")</script>'
  const navigation=await tool.run(args,ctx)
  assert.notEqual(navigation.ok,true,navigation.summary)
  assert.equal(hits,0)
  assert.equal(ctx.reads,0)
})

test('draft inspection detects a clipped button on the negative edge while ignoring nested sliders',native,async()=>{
  const ctx=fixture('<!doctype html><style>body{margin:0;overflow:hidden}button{width:96px}'+
    '@media(max-width:350px){.action{position:fixed;left:-32px}}</style>'+
    '<button class="action">Action</button><div style="overflow:hidden"><button style="margin-left:-72px">Slide</button></div>')
  const report=await tool.run(args,ctx)
  assert.deepEqual(report.widths.map(w=>[w.width,w.overflow]),[[320,32],[351,0],[390,0],[1280,0]],report.summary)
  assert.equal(report.widths[0].overflowHints[0].tag,'button')
})

test('draft overflow reports the element type and measured size without leaking headings or selectors',native,async()=>{
  const ctx=fixture('<!doctype html><style>body{margin:0}h1{font:40px monospace;white-space:nowrap}</style>'+
    '<h1 id="private-id" class="private-title">PRIVATE-HEADING</h1>')
  const report=await tool.run(args,ctx)
  const [phone,,desktop]=report.widths
  assert.ok(phone.overflow>0)
  assert.equal(phone.overflowHints[0].tag,'h1')
  assert.equal(phone.overflowHints[0].font,40)
  assert.ok(phone.overflowHints[0].width>320)
  assert.deepEqual(desktop.overflowHints,[])
  assert.doesNotMatch(JSON.stringify(report),/private/i)
})

test('a permission change during width checks rejects the entire draft report',native,async()=>{
  const ctx=fixture('<!doctype html><main>Draft</main>')
  ctx.assertSiteAccess=()=>{if (++ctx.checks===5) throw Error('Revoked once')}
  await assert.rejects(tool.run(args,ctx),/Revoked once/)
  assert.equal(ctx.reads,0)
})

test('draft contrast counts plain text runs and emits only distinct opaque color pairs',native,async()=>{
  const ctx=fixture('<!doctype html><meta charset="utf-8"><style>'+
    'body{margin:0;background:#fdfbf7} article{margin-top:1000px;padding:12px;background:white;box-shadow:0 2px 6px #0001}'+
    '.price{color:#D4A373}.description{color:#A8A29E}@media(max-width:350px){.price{color:#222}}'+
    '</style><article id="PRIVATE_DATA"><p class="description">PRIVATE_DATA</p>'+
    '<div><span class="price">200 ₽</span></div><p class="description">SECRET_VALUE</p>'+
    '<span style="font-size:24px;color:#949494">Large above 3</span><span style="font-size:24px;color:#959595">Large below 3</span>'+
    '<span style="color:#767676">Above 4.5</span><span style="color:#777777">Below 4.5</span></article>')
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,false,report.summary)
  assert.match(report.summary,/контраст/i)
  assert.deepEqual(report.widths.map(w=>[w.width,w.lowContrast]),[[320,4],[351,5],[390,5],[1280,5]])
  assert.deepEqual(report.widths[1].contrastPairs,[
    {foreground:'#a8a29e',background:'#ffffff'},
    {foreground:'#d4a373',background:'#ffffff'},
    {foreground:'#959595',background:'#ffffff'},
    {foreground:'#777777',background:'#ffffff'}
  ])
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE_DATA|SECRET_VALUE|\.price|\.description/)
})

test('draft contrast skips hidden, transparent, decorated, clipped and ambiguous text',native,async()=>{
  const ctx=fixture('<!doctype html><style>body{background:white;color:#ddd}'+
    '.pseudo::before{content:"";position:absolute;background:black;inset:0}</style>'+
    '<div hidden>Hidden</div><div style="opacity:.9"><span>Faded</span></div>'+
    '<span style="color:rgba(222,222,222,.9)">Alpha</span>'+
    '<div style="background:#fff9">Mixed</div><div style="background:linear-gradient(black,white)">Image</div>'+
    '<div style="text-shadow:1px 1px #000">Shadow</div><div style="filter:contrast(110%)">Filter</div>'+
    '<div class="pseudo">Overlay</div><div style="mix-blend-mode:difference">Blend</div>'+
    '<div style="height:0;overflow:hidden">Clipped</div><div style="visibility:hidden">Hidden</div>'+
    '<svg width="50" height="32"><text x="0" y="12">Picture</text></svg>'+
    '<div style="color:#777;font-size:24px">Moderate contrast above three in large text</div>')
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,true,report.summary)
  for (const w of report.widths) {
    assert.equal(w.lowContrast,0)
    assert.deepEqual(w.contrastPairs,[])
  }
})

test('draft contrast retains the count when more than five combinations fail',native,async()=>{
  const ctx=fixture('<!doctype html><style>body{background:#fff}</style>'+
    ['#f00','#00f','#0f0','#aaa','#bbb','#ccc','#ddd','#eee'].map(c=>'<div style="color:'+c+'">Text</div>').join(''))
  const report=await tool.run(args,ctx)
  assert.equal(report.widths.length,3,report.summary)
  for (const w of report.widths) {
    assert.equal(w.lowContrast,7)
    assert.equal(w.contrastPairs.length,5)
    assert.deepEqual(w.contrastPairs[0],{foreground:'#ff0000',background:'#ffffff'})
  }
})

test('draft previews privately deliver both JPEG viewport sizes even with layout defects',native,async()=>{
  const ctx=fixture('<!doctype html><style>body{margin:0;background:#fff;color:#ddd}main{width:360px}</style>'+
    '<main>PRIVATE_DATA</main><button onclick="throw Error()">Action</button>')
  const calls=[]
  ctx.onDraftPreview=frames=>calls.push(frames)
  const report=await tool.run(args,ctx)
  assert.equal(report.ok,false,report.summary)
  assert.ok(report.widths[0].overflow && report.widths[0].lowContrast)
  assert.equal(calls.length,1,report.summary)
  assert.equal(calls[0].length,2)
  const serialized=JSON.stringify(report)
  assert.doesNotMatch(serialized,/PRIVATE_DATA|data:image|\/9j\/|screenshot|preview/i)
  for (const [index,frame] of calls[0].entries()) {
    assert.ok(frame.length<=1_500_000)
    const bytes=Buffer.from(frame,'base64')
    assert.equal(bytes.toString('base64'),frame)
    assert.equal(bytes.readUInt16BE(0),0xffd8)
    assert.equal(bytes.readUInt16BE(bytes.length-2),0xffd9)
    const marker=bytes.indexOf(Buffer.from([0xff,0xc0]))
    assert.ok(marker>0)
    assert.equal(bytes.readUInt16BE(marker+5),800)
    assert.equal(bytes.readUInt16BE(marker+7),[320,1280][index])
    assert.ok(!serialized.includes(frame))
  }
  assert.equal(ctx.reads,0)
})

test('draft previews are withheld for JS errors, blocked requests and incomplete measurements',native,async()=>{
  for (const html of ['<script>throw Error("PRIVATE_DATA")</script>',
    '<script>fetch("blocked.json").catch(()=>{})</script>',
    '<script>document.body.innerHTML="<button>OK</button>".repeat(2001)</script>']) {
    const ctx=fixture('<!doctype html><body><main>Draft</main>'+html)
    let delivered=false
    ctx.onDraftPreview=()=>{delivered=true}
    const report=await tool.run(args,ctx)
    assert.ok(report.errors.length || report.blocked || report.widths.some(w=>w.limited),report.summary)
    assert.equal(delivered,false)
    assert.doesNotMatch(JSON.stringify(report),/PRIVATE_DATA|data:image|\/9j\//i)
    assert.equal(ctx.reads,0)
  }
})

test('revoking draft access after both captures suppresses preview delivery and the report',native,async()=>{
  const ctx=fixture('<!doctype html><body>Draft</body>')
  let delivered=false
  ctx.onDraftPreview=()=>{delivered=true}
  // Initial access, browser startup, navigation, three widths, two captures,
  // and the final permission check after the browser has shut down.
  ctx.assertSiteAccess=()=>{if (++ctx.checks===9) throw Error('Revoked after capture')}
  await assert.rejects(tool.run(args,ctx),/Revoked after capture/)
  assert.equal(delivered,false)
  assert.equal(ctx.reads,0)
})
