import test from 'node:test'
import assert from 'node:assert/strict'
import {relay,identify} from '../telegram/server.mjs'
import {createHmac} from 'node:crypto'

test('binding, ownership, heartbeats, single delivery, replacement and lifetime Stars',async t=>{
  let time=Date.now()
  const api=relay({file:':memory:',call:async()=>{},now:()=>time})
  t.after(()=>api.close())
  const first=api.pair({name:'one'}), second=api.pair({name:'two'})
  assert.equal(api.bind(42,first.code),true)
  assert.throws(()=>api.bind(43,first.code))
  await assert.rejects(api.poll({...first,token:'bad'}))
  const identity={owner:42,session:crypto.randomUUID()}
  const poll=(state={},result)=>api.poll({...first,state:{...identity,...state},result})
  await poll({cpu:12})
  assert.equal(api.act(42).state.cpu,12)
  assert.throws(()=>api.act(43,'device',first.id))
  api.act(42,'task','hello')
  const {command}=await poll()
  assert.equal(command.value,'hello')
  assert.equal((await poll()).command,undefined)
  await poll({},{id:command.id,text:'ok'})
  assert.equal(api.act(42).last,'ok')
  api.act(42,'screenshot')
  const shot=(await poll({online:true})).command
  time+=25000
  await poll({busy:true,waiting:true})
  time+=10000
  assert.throws(()=>api.act(42,'task','another'))
  await poll({},{id:shot.id,text:'отклонено'})
  assert.equal(api.act(42).last,'отклонено')
  time+=31000
  assert.equal(api.act(42).devices[0].online,false)
  assert.equal(api.bind(42,second.code),false)
  api.bind(42,second.code,true)
  await assert.rejects(api.poll(first))
  const payment={currency:'XTR',invoice_payload:'lifetime-42',total_amount:100,telegram_payment_charge_id:'abc'}
  const pay=p=>api.update({message:{chat:{id:42,type:'private'},from:{id:42},successful_payment:p}})
  await assert.rejects(pay({...payment,total_amount:1}))
  assert.equal(api.act(42).premium,false)
  await pay(payment)
  await pay(payment)
  api.bind(42,api.pair({name:'three'}).code)
  assert.equal(api.act(42).devices.length,2)
  time+=310000
  assert.equal(api.act(42).premium,true)
})

test('Mini App authenticates Telegram signature and expiry',()=>{
  const data=new URLSearchParams({auth_date:'100',user:'{"id":42}'})
  const key=createHmac('sha256','WebAppData').update('bot').digest()
  data.set('hash',createHmac('sha256',key).update('auth_date=100\nuser={"id":42}').digest('hex'))
  assert.equal(identify(data.toString(),'bot',101000),42)
  assert.throws(()=>identify(data.toString(),'bot',4000000))
  data.set('user','{"id":24}')
  assert.throws(()=>identify(data.toString(),'bot',101000))
})

test('Mini App binds requests to the signed private user, device, session and one request ID',async t=>{
  const now=Date.now(),user=56,token='demo'
  const service=relay({file:':memory:',token,now:()=>now,call:async()=>{}})
  t.after(()=>service.close())
  const pc=service.pair({name:'Test'})
  service.bind(user,pc.code)
  pc.state={owner:user,session:crypto.randomUUID()}
  await service.poll(pc)
  await service.update({message:{chat:{id:user,type:'private'},from:{id:user},successful_payment:{
    currency:'XTR',invoice_payload:'lifetime-'+user,total_amount:100,telegram_payment_charge_id:'fixture'}}})
  const signed=chat_type=>{
    const data=new URLSearchParams({auth_date:String(Math.floor(now/1000)),chat_type,user:JSON.stringify({id:user})})
    const key=createHmac('sha256','WebAppData').update(token).digest()
    const lines=[...data].map(([key,value])=>key+'='+value).join('\n')
    data.set('hash',createHmac('sha256',key).update(lines).digest('hex'))
    return data.toString()
  }
  const input={initData:signed('private'),action:'task',value:'hello',requestId:crypto.randomUUID(),
    device:pc.id,session:pc.state.session,created:now}
  for(const diff of [{initData:signed('group')},{device:crypto.randomUUID()},{session:'bad'},{created:now-95000}])
    await assert.rejects(service.request('/mini',{...input,requestId:crypto.randomUUID(),...diff}))
  await service.request('/mini',input)
  const command=(await service.poll(pc)).command
  assert.equal(command.value,'hello')
  await service.poll({...pc,result:{id:command.id,text:'ok'}})
  await assert.rejects(service.request('/mini',input),/уже обработан/)
  assert.equal((await service.poll(pc)).command,undefined)
})
