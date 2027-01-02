import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {openStore} from '../src/store.mjs'
import {API} from '../src/api.mjs'
import {Telegram} from '../src/telegram.mjs'
import {protect,recover,forget} from '../src/telegram-credential.mjs'

const device=()=>({id:crypto.randomUUID(),owner:6742,token:crypto.randomUUID(),url:'https://example.invalid'})
async function fixture(t) {
  const local=join(process.cwd(),'.local')
  await mkdir(local,{recursive:true})
  const home=await mkdtemp(join(local,'telegram-migration-'))
  const store=await openStore(home)
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  return store
}

test('migration clears old credentials and never includes them in public state or the persistent audit',async t=>{
  const store=await fixture(t)
  const old=device()
  store.set('telegram',old)
  const profile=store.config()
  const api=new API(store,async()=>assert.fail('no model is needed'))
  t.after(async()=>{api.telegram.stop();await api.previews.close()})
  assert.equal(store.get('telegram'),null)
  assert.deepEqual(store.config(),profile)
  const audit=store.get('telegramAudit')
  assert.equal(audit[0].result,'legacy')
  assert.deepEqual(Object.keys(audit[0]).sort(),['action','result','time'])
  for(const snapshot of [api.state(),api.telegram.status(),store.db.prepare('SELECT * FROM prefs').all()])
    assert.ok(!JSON.stringify(snapshot).includes(old.token))
  const next=new Telegram({store},async()=>assert.fail('never restore a legacy session'))
  assert.equal(next.status().linked,false)
  assert.deepEqual(next.status().audit,audit)
})

test('unreadable saved credential fails closed, removes its reference and retires only its sealed file',async t=>{
  const store=await fixture(t)
  const ref=crypto.randomUUID()
  const file='telegram-'+ref+'.dpapi'
  const other='telegram-'+crypto.randomUUID()+'.dpapi'
  for(const name of [file,other]) await writeFile(join(store.home,name),'invalid fixture')
  const {id,url,owner}=device()
  store.set('telegram',{version:2,id,url,owner,ref})
  let calls=0
  const agent=new Telegram({store},async()=>{calls++})
  await agent.ready
  assert.equal(agent.status().linked,false)
  assert.match(agent.status().error,/восстановить/)
  assert.equal(calls,0)
  assert.equal(store.get('telegram'),null)
  assert.deepEqual((await readdir(store.home)).filter(x=>x.endsWith('.dpapi')),[other])
  assert.equal(agent.status().audit[0].result,'blocked')
  assert.ok(!JSON.stringify(agent.status()).includes(ref))
})

test('invalid saved reference is retired without touching any file outside the credential directory',async t=>{
  const store=await fixture(t)
  const {id,url,owner}=device()
  const ref='not-a-valid-reference'
  const unrelated=join(store.home,'telegram-'+ref+'.dpapi')
  await writeFile(unrelated,'other file')
  store.set('telegram',{version:2,id,url,owner,ref})
  let calls=0
  const agent=new Telegram({store},async()=>{calls++})
  await agent.ready
  assert.equal(calls,0)
  assert.equal(store.get('telegram'),null)
  assert.equal(await readFile(unrelated,'utf8'),'other file')
  assert.match(agent.status().error,/удалить локальный файл/)
})

test('local revoke aborts an in-flight poll, ignoring a delayed command even when unpair is offline',async t=>{
  const store=await fixture(t)
  const d={...device(),session:crypto.randomUUID(),verified:true,access:{project:store.projects()[0].id,tasks:true}}
  const sent=Promise.withResolvers(),reply=Promise.withResolvers()
  let calls=0
  const agent=new Telegram({store,stream:()=>{calls++}},async(_,route,input,signal)=>{
    if(route==='/unpair') throw Error('offline')
    sent.resolve(signal)
    return reply.promise
  })
  agent.start(d)
  const signal=await sent.promise
  const poll=agent.disconnect()
  assert.ok(signal.aborted)
  const now=Date.now()
  reply.resolve({device:d.id,protocol:2,owner:d.owner,linked:true,command:{id:crypto.randomUUID(),action:'task',
    value:'fixture',owner:d.owner,device:d.id,session:d.session,created:now,expires:now+90000}})
  const status=await poll
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,0)
  assert.equal(status.linked,false)
  assert.match(status.error,/Сервер не подтвердил/)
  assert.equal(agent.timer,undefined)
  assert.equal(agent.job,undefined)
  assert.equal(store.get('telegram'),null)
  assert.ok(!JSON.stringify(status).includes(d.token))
})

test('disconnect during startup cancels recovery before the first relay request',async t=>{
  const store=await fixture(t)
  const ref=crypto.randomUUID()
  await writeFile(join(store.home,'telegram-'+ref+'.dpapi'),'invalid fixture')
  const {id,url,owner}=device()
  store.set('telegram',{version:2,id,url,owner,ref})
  let requests=0
  const agent=new Telegram({store},async()=>{requests++})
  await Promise.all([agent.disconnect(),agent.ready])
  assert.equal(requests,0)
  assert.equal(agent.status().linked,false)
  assert.equal(store.get('telegram'),null)
  assert.equal(agent.status().audit[0].result,'revoked')
  assert.ok(!(await readdir(store.home)).some(x=>x.endsWith('.dpapi')))
})

test('Windows DPAPI synthetic round trip binds owner, endpoint and device',async t=>{
  const store=await fixture(t)
  const d=device()
  const signal=AbortSignal.timeout(60000)
  let ref
  try { ref=await protect(store,d,signal) }
  catch(error) {
    if(process.env.FC_TEST_REQUIRE_DPAPI==='1') throw error
  }
  if(!ref) {
    assert.ok(!(await readdir(store.home)).some(x=>x.endsWith('.dpapi')))
    assert.notEqual(process.env.FC_TEST_REQUIRE_DPAPI,'1')
    t.diagnostic('DPAPI unavailable. No credential written.')
    return
  }
  assert.ok(!(await readFile(join(store.home,'telegram-'+ref+'.dpapi'),'utf8')).includes(d.token))
  assert.equal(await recover(store,{...d,ref},signal),d.token)
  for(const change of [{owner:725},{url:'https://different.invalid'},{id:crypto.randomUUID()}])
    await assert.rejects(recover(store,{...d,ref,...change},signal))
  await forget(store,ref)
  assert.ok(!(await readdir(store.home)).some(x=>x.endsWith('.dpapi')))
  t.diagnostic('Protected, restored, checked context and removed the synthetic credential.')
})
