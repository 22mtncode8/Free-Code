// Replay only the production draft fitter on a copy. No model or template.
import assert from 'node:assert/strict'
import { mkdtemp,readFile,writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fitPage } from '../src/site-fit.mjs'
import { layoutBrowser } from '../src/diagnostics/browser.mjs'

const original=process.argv[2]
assert.match(original||'',/^live-poster-[\w-]+$/)
const base=path.resolve('.local/fc08-sites'), source=path.join(base,original)
const content=await readFile(path.join(source,'index.html'),'utf8')
const {text:task}=JSON.parse(await readFile(path.join(source,'run.json'),'utf8'))
const root=await mkdtemp(path.join(base,'rescued-poster-'))
const signal=AbortSignal.timeout(90000), reports=[]
const measure=async siteDraft=>{
  const report=await layoutBrowser('index.html',{root,settings:{},siteDraft,sitePreview:true,
    signal,assertSiteAccess:()=>signal.throwIfAborted()})
  console.log(report.summary,report.widths.map(r=>r.svgInk))
  reports.push(report)
  return report
}
const result=await fitPage({path:'index.html',content,task,signal,measure,verification:{repairs:0},
  send:()=>{},generate:()=>assert.fail('Unexpected model request')})
assert.ok(result.verification.svgRepaired)
assert.equal(reports.length,2)
assert.ok(reports[0].widths.every(r=>r.blankSvg))
assert.ok(reports[1].widths.every(r=>r.svgInk>20 && !r.blankSvg))
assert.equal(result.content.replace(' opacity="0.16"',''),content)
assert.equal(await readFile(path.join(source,'index.html'),'utf8'),content)
await writeFile(path.join(root,'index.html'),result.content,{flag:'wx'})
await writeFile(path.join(root,'run.json'),JSON.stringify({
  source:'Programmatic Free Code fitPage correction of a live local model output',
  original,task,manualEdits:false,modelCalls:0,before:reports[0],after:reports[1]
},null,2),{flag:'wx'})
console.log(root)
