import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { layoutBrowser } from '../src/diagnostics/browser.mjs'
import { fitPage, preservesLayout } from '../src/site-fit.mjs'
import { regressions } from '../src/diagnostics/visitor.mjs'

const content='<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>Ink</title><style>svg{width:90%;max-width:500px}</style></head><body><main>'+
  '<svg viewBox="0 0 400 300" aria-hidden="true"><defs><filter id="paper"><feTurbulence/><feColorMatrix in="SourceGraphic" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 12 -2"/></filter></defs>'+
  '<g><path d="M50 40H200V220H50Z"/><path d="M210 70H340V260H210Z"/></g>'+
  '<g filter="url(#paper)"><rect width="400" height="300" fill="#ddd" opacity=".5"/></g></svg></main></body></html>'
const options={path:'index.html',content,verification:{repairs:0},signal:AbortSignal.timeout(90000),send:()=>{},generate:()=>assert.fail('No LLM')}
const report=blank=>({ok:!blank,errors:[],blocked:0,widths:[320,390,1280].map(width=>({
  width,overflow:0,brokenImages:0,unnamed:0,visibleImages:1,visibleControls:1,textLength:4,blankSvg:+blank,svgInk:blank?0:190
}))})

test('visitor change guard reports a vanished illustration on all widths',()=>{
  const visit=blank=>({...report(blank),widths:[320,390,768,1440].map(width=>({...report(blank).widths[0],width}))})
  assert.equal(regressions(visit(false),visit(true)).length,4)
  assert.deepEqual(regressions(visit(true),visit(false)),[])
})

test('retain original if second measurement is blank, missing or worse',async()=>{
  assert.equal(preservesLayout(report(false),report(true)),false)
  for(const candidate of [report(true),undefined,report(false)]){
    if(candidate?.ok)candidate.widths[1].overflow=10
    let calls=0
    const result=await fitPage({...options,measure:()=>++calls===1?report(true):candidate})
    assert.equal(result.content,content)
    assert.equal(calls,2)
  }
})

test('inline SVG visibility in headless Chrome excludes decorative layers and icons', {
  skip:!process.env.FREE_CODE_VISITOR_TEST,timeout:85000
},async()=>{
  const measure=siteDraft=>layoutBrowser(options.path,{root:tmpdir(),settings:{},siteDraft,sitePreview:true,
    signal:options.signal,assertSiteAccess:()=>options.signal.throwIfAborted()})
  const first=await measure(content)
  assert.match(first.summary,/SVG/)
  assert.ok(first.widths.every(r=>r.blankSvg===1))
  const result=await fitPage({...options,measure:html=>html===content?first:measure(html)})
  assert.ok(result.verification.svgRepaired)
  assert.ok(result.verification.layout.widths.every(r=>r.svgInk>100 && !r.blankSvg))
  assert.equal(result.content.replace(' opacity="0.16"',''),content)
  const decorative=await measure(content.replace('<svg ','<svg style="position:absolute" ').
    replace('</main>','<svg style="width:24px" viewBox="0 0 24 24"><path d="M0 0h24v24Z"/><path d="M0 0v24h24Z"/></svg></main>'))
  assert.ok(decorative.widths.every(r=>r.svgInk===undefined && !r.blankSvg))
})
