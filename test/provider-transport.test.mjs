import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Readable } from 'node:stream'
import { apiServices } from '../public/api-services.mjs'
import { remoteAction } from '../src/models/remote.mjs'
import { streamRemote } from '../src/models/remote-transport.mjs'

const presets=[
  ['google','https://generativelanguage.googleapis.com/v1beta/openai','gemini-3.1-flash-lite'],
  ['zai','https://api.z.ai/api/paas/v4','glm-4.7-flash'],
  ['nvidia','https://integrate.api.nvidia.com/v1','nvidia/nemotron-3.5-lightning-30b-a3b']
]

function intercept(t,reply) {
  const calls=[]
  const original=https.request
  t.after(()=>{https.request=original;syncBuiltinESMExports()})
  https.request=(url,options,resolve)=>{
    const req=new EventEmitter()
    req.setTimeout=()=>{}
    req.end=data=>{
      calls.push({url,options,data})
      const {status=200,body}=reply(url)
      const response=Readable.from([typeof body==='string'?body:JSON.stringify(body)])
      response.statusCode=status
      response.headers={}
      resolve(response)
    }
    return req
  }
  syncBuiltinESMExports()
  return calls
}

for(const [service,base,model] of presets) test(service+' uses its own fixed catalog and streams only final text',async t=>{
  const key='fixture-'+service+'-key'
  assert.equal(apiServices.find(p=>p.id===service).base,base)
  const calls=intercept(t,url=>{
    if(url.endsWith('/models'))return {body:{data:[
      {id:'models/'+model},{id:model},{id:'models/'+key},{id:'bad\nname'},{}
    ]}}
    const parts=[{reasoning_content:'internal'},{reasoning:'internal'},{content:'Hello'},{content:'!'}]
    return {body:parts.map((delta,i)=>'data: '+JSON.stringify({id:'answer',model,
      choices:[{index:0,delta,finish_reason:i===parts.length-1?'stop':null}]})+'\n\n').join('')}
  })
  await assert.rejects(remoteAction({},{op:'apiModels',service,key,base:'https://example.org/v1'}))
  const result=await remoteAction({},{op:'apiModels',service,key})
  assert.deepEqual(result,service==='google'?[{name:model}]:[{name:'models/'+model},{name:model}])
  assert.equal(calls.length,1)
  assert.equal(calls[0].url,base+'/models')
  assert.equal(calls[0].options.method,'GET')
  assert.equal(calls[0].data,null)
  const parts=[],models=[]
  const message=await streamRemote({service,base,key},{model,stream:true},part=>parts.push(part),
    undefined,{onModel:id=>models.push(id)})
  assert.equal(message,'Hello!')
  assert.equal(parts.join(''),message)
  assert.deepEqual(models,[model])
  assert.equal(calls.length,2)
  assert.equal(calls[1].url,base+'/chat/completions')
  assert.equal(calls[1].options.method,'POST')
  assert.equal(calls[1].options.headers.Authorization,'Bearer '+key)
  assert.ok(!calls[1].data.includes(key))
})

test('model list errors from each preset cannot expose credentials or start inference',async t=>{
  const key='fixture-secret'
  const calls=intercept(t,()=>({status:401,body:{error:{message:key}}}))
  for(const [service,base] of presets) {
    await assert.rejects(remoteAction({},{op:'apiModels',service,key}),error=>
      error.apiStatus===401 && !String(error).includes(key))
    assert.equal(calls.at(-1).url,base+'/models')
  }
  assert.equal(calls.length,presets.length)
})
