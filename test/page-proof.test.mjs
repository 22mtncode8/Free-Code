import test from 'node:test'
import assert from 'node:assert/strict'
import { proofreadPage } from '../src/diagnostics/page-proof.mjs'

const sentence='В каждом главе спрятана подсказка о следующем приключении.'
const about='Маленький парусник возвращается в родную гавань.'
const text='<p>'+sentence+'</p><p>'+about+'</p>'
const source='<!doctype html><html lang="ru"><head><title>Море</title></head><body>'+
  '<script>const secret="<p>PRIVATE_ABC</p>"</script><div hidden><p>PRIVATE_DEF закрытый внутренний текст.</p></div>'+
  '<h1>Море</h1>'+text+'<p>Билет на выставку стоит 600 ₽.</p></body></html>'
const model={provider:'llama',model:'author',context:8192}
const signal=new AbortController().signal
const corrected=sentence.replace('каждом','каждой')
const attempt=(rows,options={})=>proofreadPage({source,task:'Сделай сайт книги',model,signal,send:()=>{},
  generate:async()=>JSON.stringify(rows),...options})

test('page proofreading can correct a word ending only inside a visible paragraph',async()=>{
  let message
  const result=await attempt([],{generate:async(config,messages)=>{
    message=messages.at(-1).content
    assert.equal(config.structuredReply,'copyProof')
    return JSON.stringify([corrected,about])
  }})
  assert.equal(result,source.replace(sentence,corrected))
  assert.deepEqual(JSON.parse(message),[sentence,about])
  assert.doesNotMatch(message,/PRIVATE_|<p>|600|script/)
})

test('proofreading rejects code, names, facts, rewrites and ambiguous paragraph mappings',async()=>{
  for (const rows of [[sentence,about],[corrected],[corrected,about,about],[about,corrected],[corrected,42],
    [corrected.replace('главе','главах'),about],[sentence,about.replace('Маленький','Маленькая')],
    [sentence,about.replace('гавань','гавань.')],[sentence,about.replace('парусник','пароход')]]) {
    assert.equal(await attempt(rows),undefined,JSON.stringify(rows))
  }
  for (const value of ['<b>каждой</b>','каждой 22','вашей','не каждой','каждой" onclick="run()'])
    assert.equal(await attempt([sentence.replace('каждом',value),about]),undefined,value)
  assert.equal(await attempt([corrected,about],{source:source.replace(text,text+text)}),undefined)
  assert.equal(await attempt([],{generate:async()=>'{'}),undefined)
  assert.equal(await attempt([],{generate:async()=>{throw Error('offline')}}),undefined)
})

test('skip proofing when exact text is supplied, checks are declined or the model is not a native local author',async()=>{
  let n=0
  for(const options of [{model:{...model,provider:'remote'}},{model:{...model,context:2048}},
    {task:'Сохрани текст без изменений'},{task:'Skip proofreading'},{task:'Не проверяй текст'},
    {task:'Вставь «'+sentence+'».'},{source:source.replace(text,'<p>Коротко</p>')}]) {
    assert.equal(await attempt([],{...options,generate:async()=>{n++;return '{}'}}),undefined)
  }
  assert.equal(n,0)
  await assert.rejects(attempt([],{signal:AbortSignal.abort()}),{name:'AbortError'})
})
