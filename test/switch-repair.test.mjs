import test from 'node:test'
import assert from 'node:assert/strict'
import { reviewFile, verifyGenerated } from '../src/generated-file.mjs'
import { settings } from '../src/settings.mjs'
import { promptBudget } from '../src/auto-compact.mjs'

const broken="v!==item.classList.contains(v).trim()"
const source='<!doctype html><html lang="en"><head><meta charset="utf-8">'+
  '<meta name="viewport" content="width=device-width"><title>Showtimes</title></head><body>'+
  '<h1>Showtimes</h1><button data-slot="early">Morning</button><button data-slot="late">Evening</button>'+
  '<article class="event early">Matinee</article><article class="late event">Concert</article>\n'+
  '<script>for(const b of document.querySelectorAll("button")) b.onclick=()=>{const v=b.dataset.slot;'+
  'for(const item of document.querySelectorAll("article")) item.hidden='+broken+'}</script></body></html>'
const options={path:'index.html',task:'Build a website with a time filter.',send:()=>{},unwrap:x=>x,
  signal:new AbortController().signal,config:settings({effort:'max',model:{provider:'llama',context:8192}})}

test('switch failure describes existing class tokens and a rejected replay to the next model',async()=>{
  const calls=[],seen=[]
  const preview={probe:true,visual:false,capture:async()=>{
    preview.switchLine=2
    preview.accept=async candidate=>{
      seen.push(candidate)
      if (!candidate.includes('!item.classList.contains(v)')) return false
      preview.switchLine=undefined
      return true
    }
  }}
  const generate=async(model,messages)=>{
    calls.push(messages)
    if (model.structuredReply==='sourceReview') return JSON.stringify({ok:false,defect:'Bad call',
      edits:[{before:broken,after:'v!==item.dataset.period'}]})
    return JSON.stringify({edits:[{before:broken,after:'!item.classList.contains(v)'}]})
  }
  const content=await reviewFile({...options,reply:source,preview,generate})
  assert.equal(content,source)
  const result=await verifyGenerated({...options,content,preview,generate})
  assert.equal(result.content,source.replace(broken,'!item.classList.contains(v)'))
  assert.equal(seen.length,2)
  assert.equal(calls.length,2)
  for (const [system,user] of calls) {
    assert.match(system.content,/classList\.contains.*boolean/i)
    assert.match(system.content,/data-.*class tokens/i)
    assert.doesNotMatch(system.content,/\b(?:early|late|slot|matinee)\b/i)
    assert.equal(user.images,undefined)
    assert.doesNotMatch(user.content,/dataset\.period/)
  }
  assert.doesNotMatch(calls[0][0].content,/previous.*browser/i)
  assert.match(calls[1][0].content,/previous.*browser/i)
})

test('class evidence requires an observed exception and distinct exact matches in real elements',async()=>{
  for (const [reply,line] of [[source,undefined],[source.replace('late event','later event')
    .replace('</body>','<!-- <i class="late"> --><template><a class="late"></a></template></body>'),2],
    [source.replace('data-slot="late"','data-other="late"'),2]]) {
    const calls=[]
    const preview={probe:true,visual:false,capture:async()=>{preview.switchLine=line}}
    await reviewFile({...options,reply,preview,generate:async(_,messages)=>{calls.push(messages);return '{"ok":true}'}})
    assert.equal(calls.length,1)
    assert.doesNotMatch(calls[0][0].content,/class tokens/i)
  }
})

test('a crowded review still includes the measured line without dropping source or exceeding budget',async()=>{
  const calls=[]
  const generate=async(_,messages)=>{calls.push(messages);return '{"ok":true}'}
  await reviewFile({...options,reply:source,generate})
  const size=messages=>messages.reduce((n,m)=>n+m.content.length,0)
  const budget=promptBudget(options.config.model.context)
  const reply=source.replace('</body>',' '.repeat(budget-size(calls[0])-185)+'</body>')
  const preview={probe:true,visual:false,capture:async()=>{preview.switchLine=2}}
  await reviewFile({...options,reply,preview,generate})
  assert.equal(calls.length,2)
  assert.ok(size(calls[1])<=budget)
  assert.ok(calls[1][1].content.endsWith(reply))
  assert.match(calls[1][0].content,/JavaScript exception at line 2/)
})
