import test from 'node:test'
import assert from 'node:assert/strict'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { PassThrough } from 'node:stream'
import { retryDelay } from '../src/models/http.mjs'
import { streamRemote } from '../src/models/remote-transport.mjs'

const now=Date.UTC(2027,0,1)
const quota=(type,reset,remaining='0')=>({
  ['x-ratelimit-remaining-'+type]:remaining,['x-ratelimit-reset-'+type]:reset
})

test('only the exhausted quota contributes its reset duration',()=>{
  for(const [text,ms] of [['2m3s',123000],['1m20s',80000],['2m59.56s',179560],['7.66s',7660],['1h2m',3720000]]) {
    assert.deepEqual(retryDelay({...quota('requests','23h','1'),...quota('tokens',text)},now),
      {retryAfterMs:ms,sharedQuota:true})
  }
  for(const value of ['1','',null,'-1','0.0','00','0, 0']) {
    assert.deepEqual(retryDelay({...quota('requests','2h',value),'x-ratelimit-reset-tokens':'5m'},now),
      {retryAfterMs:0,sharedQuota:false})
  }
  for(const reset of ['','0s','123','1.5m','-1s','2s1m','2m3s junk','9'.repeat(100)+'s']) {
    assert.deepEqual(retryDelay(quota('tokens',reset),now),{retryAfterMs:0,sharedQuota:false})
  }
})

test('the longest valid pause wins across quotas, Retry-After and epoch reset',()=>{
  const headers={...quota('requests','2m3s'),...quota('tokens','1m20s'),'retry-after':'90'}
  assert.equal(retryDelay(headers,now).retryAfterMs,123000)
  assert.equal(retryDelay({...headers,'retry-after':new Date(now+140000).toUTCString()},now).retryAfterMs,140000)
  for(const value of [now+150000,(now+150000)/1000]) {
    assert.equal(retryDelay({...headers,'x-ratelimit-reset':String(value)},now).retryAfterMs,150000)
  }
})

const key='dummy-secret-for-rate-test'
const profile={service:'groq',key,base:'https://api.example.test/v1'}
function fakeRequest(t,run) {
  const original=https.request
  t.after(()=>{https.request=original;syncBuiltinESMExports()})
  https.request=(url,options,resolve)=>{
    const req=new EventEmitter()
    const response=new PassThrough()
    req.setTimeout=(ms,callback)=>req.once('timeout',callback)
    req.destroy=error=>{
      req.emit('error',error)
      response.destroy(Error('ECONNRESET '+key))
    }
    req.end=()=>run(req,response,resolve)
    return req
  }
  syncBuiltinESMExports()
}

test('HTTPS errors retain only safe cooldown metadata',async t=>{
  fakeRequest(t,(req,response,resolve)=>{
    response.statusCode=429
    response.headers={...quota('requests','1m20s'),'retry-after':'2','x-secret':key}
    response.end(key)
    resolve(response)
  })
  await assert.rejects(streamRemote(profile,{},()=>{}),error=>{
    assert.equal(error.apiStatus,429)
    assert.equal(error.retryAfterMs,80000)
    assert.equal(error.sharedQuota,true)
    assert.ok(!(error.stack+JSON.stringify(error)).includes(key))
    return true
  })
})

for(const streaming of [false,true]) test('HTTPS timeout '+(streaming?'during SSE':'before headers'),async t=>{
  let text=''
  fakeRequest(t,(req,response,resolve)=>{
    if(streaming) {
      response.statusCode=200
      resolve(response)
      response.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n')
    } else response.destroy()
    setImmediate(()=>req.emit('timeout'))
  })
  await assert.rejects(streamRemote(profile,{},token=>{text+=token}),error=>{
    assert.equal(error.name,'TimeoutError')
    assert.ok(!(error.stack+JSON.stringify(error)).includes(key))
    return true
  })
  assert.equal(text,streaming?'ok':'')
})
