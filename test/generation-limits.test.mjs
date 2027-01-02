import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { chat } from '../src/models/index.mjs'

const prompt = [{ role:'user', content:'Создай документ' }]

async function localStream(t, provider) {
  const requests = []
  const server = createServer(async (req,res)=>{
    let data = ''
    for await (const chunk of req) data += chunk
    const body = JSON.parse(data)
    requests.push({ path:req.url, body })
    if (req.url==='/api/show') return res.end(body.model==='alias'?'{"remote_model":"cloud"}':'{}')
    if (body.model.startsWith('plain-')) {
      const reason=body.model.slice(6)
      const message=reason==='refusal'?{refusal:'denied'}:{content:'Ответ'}
      return res.end(JSON.stringify({choices:[{delta:{},message,finish_reason:reason==='refusal'?'stop':reason}]}))
    }
    const emit = (message,reason)=>{
      if (provider==='ollama') res.write(JSON.stringify({message,done:!!reason,done_reason:reason})+'\n')
      else res.write('data: '+JSON.stringify({choices:[{delta:message,finish_reason:reason}]})+'\n\n')
    }
    emit({content:'Начало '})
    if (body.model==='refusal') emit({refusal:'denied'},'stop')
    else if (body.model==='tools') emit({tool_calls:[{index:0}]},'stop')
    else if (body.model==='nontext') emit({content:[{type:'image'}]},'stop')
    else emit({content:'конец'},body.model)
    res.end(provider==='ollama'?'':'data: [DONE]\n\n')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const config={provider,model:'stop',url:'http://127.0.0.1:'+server.address().port}
  const limit=()=>provider==='ollama'?requests.at(-1).body.options.num_predict:requests.at(-1).body.max_tokens
  return {config, requests, limit}
}

for (const provider of ['ollama','openai']) {
  test(provider+' never returns a truncated, refused or unsupported response as a finished file',async t=>{
    const {config}=await localStream(t,provider)
    await assert.rejects(chat({...config,model:'length'},prompt),{code:'MODEL_TRUNCATED',message:/лимит/iu})
    for (const model of ['refusal','content_filter'])
      await assert.rejects(chat({...config,model},prompt),/отказ|заблокир/iu)
    for (const model of ['tools','tool_calls','function_call','nontext','unknown'])
      await assert.rejects(chat({...config,model},prompt),/неподдерживаем|не поддержива/iu)
    const controller=new AbortController()
    await assert.rejects(chat(config,prompt,()=>controller.abort(),controller.signal),{name:'AbortError'})
  })

  test(provider+' applies only requested output limits and preserves the final token',async t=>{
    const {config,requests,limit}=await localStream(t,provider)
    for (const outputLimit of [0,-1,1.5,8193,'8',null,Infinity])
      await assert.rejects(chat({...config,outputLimit},prompt),/8192/)
    assert.equal(requests.length,0)
    for (const outputLimit of [undefined,1,8192]) {
      const chunks=[]
      assert.equal(await chat({...config,outputLimit},prompt,chunk=>chunks.push(chunk)),'Начало конец')
      assert.deepEqual(chunks,['Начало ','конец'])
      assert.equal(limit(),outputLimit)
    }
    assert.equal(await chat({...config,model:'length',benchmark:()=>{},outputLimit:4096},prompt),'Начало конец')
    assert.equal(limit(),64)
    const patch={...config,structuredReply:'patch'}
    await chat(patch,prompt)
    assert.equal(limit(),provider==='ollama'?1024:undefined)
    await chat({...patch,outputLimit:128},prompt)
    assert.equal(limit(),128)
    await chat({...patch,outputLimit:2048},prompt)
    assert.equal(limit(),provider==='ollama'?1024:2048)
  })
}

test('local OpenAI-compatible servers may return a single message even with stream enabled',async t=>{
  const {config}=await localStream(t,'openai')
  assert.equal(await chat({...config,model:'plain-stop'},prompt),'Ответ')
  await assert.rejects(chat({...config,model:'plain-length'},prompt),{code:'MODEL_TRUNCATED'})
  await assert.rejects(chat({...config,model:'plain-refusal'},prompt),/отказ/iu)
})

test('bounded requests keep Ollama alias checks and loopback restrictions',async t=>{
  const {config,requests}=await localStream(t,'ollama')
  await assert.rejects(chat({...config,outputLimit:10,url:'https://example.org'},prompt),/локальн/)
  await assert.rejects(chat({...config,outputLimit:10,model:'alias'},prompt),/Облачные/)
  assert.deepEqual(requests,[{path:'/api/show',body:{model:'alias'}}])
})
