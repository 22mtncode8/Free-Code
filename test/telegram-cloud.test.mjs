import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {cloud} from '../telegram/worker.mjs'

function localDB(db) {
  db.exec(readFileSync(new URL('../telegram/schema.sql',import.meta.url),'utf8'))
  return {
    prepare(query) {
      const statement=db.prepare(query)
      return {bind(...args) {
        return {
          first:()=>statement.get(...args),
          all:()=>({results:statement.all(...args)}),
          run:()=>({meta:statement.run(...args)})
        }
      }}
    },
    batch(queries) {
      db.exec('BEGIN')
      try {queries.forEach(query=>query.run());db.exec('COMMIT')}
      catch(error){db.exec('ROLLBACK');throw error}
    }
  }
}

test('Workers D1 binds, persists menu between isolates, limits free accounts and verifies 100 Stars',async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const env={DB:localDB(db)}
  const output=[]
  const call=async(method,args)=>{output.push({method,args});return {message_id:7}}
  const service=()=>cloud(env,call)
  let seq=0
  const msg={from:{id:42},chat:{id:42,type:'private'},date:Math.floor(Date.now()/1000)}
  const update=body=>service().update({update_id:++seq,message:{...msg,...body}},'https://example.org')
  const pair=name=>service().request('/pair',{name})
  const pc=await pair('ПК')
  await update({text:pc.code})
  const session=crypto.randomUUID()
  const poll=()=>service().request('/poll',{...pc,state:{owner:42,session,chat:'one',project:'p',chats:[{name:'Чат',id:'one',project:'p'}]}},new AbortController().signal)
  assert.equal((await poll()).linked,true)
  await update({text:'/start'})
  const click=data=>service().update({update_id:++seq,callback_query:{id:'test',from:msg.from,message:{chat:msg.chat,message_id:7},data}},'https://example.org')
  await click('chat')
  const key=output.at(-1).args.reply_markup.inline_keyboard[0][0].callback_data
  await click(key)
  const {command}=await poll()
  assert.equal(command.value,'one')
  assert.equal((await poll()).command,undefined)
  const extra=await pair('ПК 2')
  await update({text:extra.code})
  assert.equal((await service().act(42)).devices.length,1)
  await update({text:'/buy'})
  const invoice=output.at(-1).args
  assert.equal(invoice.prices[0].amount,100)
  assert.equal(invoice.currency,'XTR')
  const payment={invoice_payload:invoice.payload,currency:'XTR',total_amount:100,telegram_payment_charge_id:'test'}
  await assert.rejects(update({successful_payment:{...payment,total_amount:1}}))
  await update({successful_payment:payment})
  await update({successful_payment:payment})
  await update({text:extra.code})
  assert.equal((await service().act(42)).devices.length,2)
  assert.equal((await service().act(42)).premium,true)
  await assert.rejects(service().act(43,'device',pc.id))
  await update({refunded_payment:payment})
  assert.equal((await service().act(42)).devices.length,1)
  assert.equal((await service().act(42)).premium,false)
  db.prepare('INSERT INTO panel_owners VALUES(?)').run(42)
  await update({text:'/panel'})
  assert.equal(output.at(-1).args.reply_markup.inline_keyboard[0][0].web_app.url,'https://example.org')
  const ownerPC=await pair('Ещё один ПК')
  await update({text:ownerPC.code})
  assert.equal((await service().act(42)).devices.length,2)
  assert.equal((await service().act(43)).premium,false)
})

test('D1 respects selected device and current session, short-lived messages, repeated delivery and revocation',async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const DB=localDB(db)
  const service=()=>cloud({DB},async()=>({message_id:123}))
  const owner=1234
  db.prepare('INSERT INTO panel_owners VALUES(?)').run(owner)
  let seq=0
  const send=(text,delta=0,update_id=++seq)=>service().update({update_id,message:{text,
    from:{id:owner},chat:{id:owner,type:'private'},date:Math.floor(Date.now()/1000)+delta}},'https://example.org')
  const pc=async()=>{
    const result=await service().request('/pair',{name:'Free Code'})
    const state={owner,session:crypto.randomUUID(),chat:'abc',access:{tasks:true}}
    const poll=()=>service().request('/poll',{...result,state},new AbortController().signal)
    await send(result.code)
    await poll()
    return {...result,state,poll}
  }
  const first=await pc()
  const second=await pc()
  await send('old',-100)
  assert.equal((await second.poll()).command,undefined)
  await send('one',0,777)
  const one=await second.poll()
  assert.equal(one.command.owner,owner)
  assert.equal(one.command.device,second.id)
  assert.equal(one.command.session,second.state.session)
  second.state.session=crypto.randomUUID()
  await second.poll()
  await send('one',0,777)
  assert.equal((await second.poll()).command,undefined)
  await service().act(owner,'task','before switching')
  await service().act(owner,'device',first.id)
  assert.equal((await second.poll()).command,undefined)
  await service().act(owner,'device',second.id)
  assert.equal((await second.poll()).command,undefined)
  await service().act(owner,'task','before restart')
  second.state.session=crypto.randomUUID()
  assert.equal((await second.poll()).command,undefined)
  await service().request('/unpair',second)
  await assert.rejects(second.poll())
})
