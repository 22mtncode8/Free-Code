import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomInt, createHash } from 'node:crypto'
import { requireValue as check, identify, userId, paired, envelope, fromMini, fresh } from './protocol.mjs'
export { identify }
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const secret=()=>randomBytes(32).toString('hex')
const digest=value=>createHash('sha256').update(value).digest('hex')


export function relay({file,call,url,token,bot,now=Date.now}) {
  const db=new DatabaseSync(file)
  db.exec(`CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,hash TEXT,name TEXT,owner INTEGER,expires INTEGER,code TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS accounts(user INTEGER PRIMARY KEY,selected TEXT);
    CREATE TABLE IF NOT EXISTS payments(charge TEXT PRIMARY KEY,user INTEGER,refunded INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS attempts(user INTEGER PRIMARY KEY,start INTEGER,tries INTEGER);
    CREATE TABLE IF NOT EXISTS delivery(id TEXT PRIMARY KEY,created INTEGER);
    CREATE TABLE IF NOT EXISTS cursor(offset INTEGER);`)
  const get=(sql,...args)=>db.prepare(sql).get(...args)
  const run=(sql,...args)=>db.prepare(sql).run(...args)
  const live=new Map()
  function once(key) {
    run('DELETE FROM delivery WHERE created<?',now()-172800000)
    return run('INSERT OR IGNORE INTO delivery VALUES(?,?)',key,now()).changes
  }
  const paid=user=>!!get('SELECT 1 FROM payments WHERE user=? AND refunded=0',user)
  const list=user=>db.prepare('SELECT id,name FROM devices WHERE owner=? ORDER BY rowid DESC').all(user)
  const current=user=>get('SELECT selected FROM accounts WHERE user=?',user)?.selected
  const send=(chat_id,text)=>call('sendMessage',{chat_id,text})
  function unlink(id) {
    run('DELETE FROM devices WHERE id=?',id)
    live.delete(id)
  }
  function pair({name}) {
    check(typeof name==='string' && name.trim() && name.length<=80,'Имя компьютера',400)
    run('DELETE FROM devices WHERE owner IS NULL AND expires<=?',now())
    const id=secret(), token=secret(), code=String(randomInt(1000000000,10000000000)), expires=now()+300000
    run('INSERT INTO devices VALUES(?,?,?,NULL,?,?)',id,digest(token),name,expires,digest(code))
    return {protocol:2,id,token,code,expires}
  }
  function bind(user,code,replace=false) {
    check(userId(user))
    const time=now()
    run('DELETE FROM attempts WHERE start<=?',time-300000)
    const limit=get('INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(user) DO UPDATE SET tries=tries+1 RETURNING tries',user,time)
    check(limit.tries<=5,'Повторите через пять минут')
    const row=get('SELECT id FROM devices WHERE code=? AND owner IS NULL AND expires>?',digest(code),now())
    check(row,'Код неверный или устарел')
    const old=list(user)
    if (old.length && !paid(user) && !replace) return false
    db.exec('BEGIN IMMEDIATE')
    try {
      if (!paid(user)) for(const item of old) unlink(item.id)
      run('UPDATE devices SET owner=?,code=NULL WHERE id=?',user,row.id)
      run('INSERT OR REPLACE INTO accounts VALUES(?,?)',user,row.id)
      db.exec('COMMIT')
    } catch(e) { db.exec('ROLLBACK');throw e }
    return true
  }
  async function poll({id,token,state,result},remove=false) {
    const device=get('SELECT * FROM devices WHERE id=?',id)
    check(device && typeof token==='string' && device.hash===digest(token) && (device.owner || device.expires>now()),'Привязка недействительна',401)
    if(remove){ unlink(id);return {} }
    const {answer,active}=paired(id,device.owner,state)
    if(!active) return answer
    const item=live.get(id)?.state?.session===state.session?live.get(id):{}
    live.set(id,item)
    item.state=state
    item.seen=now()
    if (item.pending && item.sent && state?.busy) {
      item.deadline=now()+30000
      item.last=state.waiting?'Нужно подтверждение в Free Code на ПК':'Выполняется…'
    }
    if(result && result.id===item.pending?.id && item.sent) {
      const action=item.pending.action
      delete item.pending
      item.last=String(result.text||'Готово').slice(0,4000)
      if(action==='screenshot' && result.image) {
        const form=new FormData()
        form.set('chat_id',String(device.owner))
        form.set('photo',new Blob([Buffer.from(result.image,'base64')],{type:'image/png'}),'screen.png')
        try {
          await call('sendPhoto',form)
        } catch {
          item.last='Telegram не принял снимок. Файл сохранён в чате Free Code на ПК.'
          await send(device.owner,item.last)
        }
      } else if(['task','screenshot'].includes(action)) await send(device.owner,item.last)
    }
    const response=answer
    if(item.pending && !item.sent) {
      if(item.deadline>now() && current(device.owner)===id) response.command=item.pending
      else delete item.pending
      item.sent=true
    }
    return response
  }
  function act(user,action='status',value='',source) {
    check(userId(user))
    const premium=paid(user)
    const devices=list(user).map(d=>({...d,online:now()-(live.get(d.id)?.seen||0)<30000 && live.has(d.id)}))
    const selected=devices.find(d=>d.id===current(user))?.id||devices[0]?.id
    const device=action==='device'?value:selected
    const chosen=devices.find(d=>d.id===device)
    if(action==='device') {
      check(chosen && (!source || source.device===selected))
      const previous=live.get(selected)
      if(previous && !previous.sent) delete previous.pending
      run('UPDATE accounts SET selected=? WHERE user=?',device,user)
    } else if(action!=='status') {
      check(chosen?.online,'Компьютер отключён')
      const item=live.get(device)
      check(!item.state?.busy && (!item.pending || item.deadline<=now()),'Дождитесь завершения задачи')
      item.pending=envelope(secret(),user,device,item.state,action,value,now(),source)
      item.sent=false
      item.deadline=now()+30000
      item.last='Запрос отправлен'
    }
    const item=chosen && live.get(device)
    return {devices,device,state:item?.state||{},premium,last:item?.last||''}
  }
  const valid=(payment,user)=>payment.currency==='XTR' && payment.total_amount===100 && payment.invoice_payload==='lifetime-'+user
  async function update(update) {
    if(update.pre_checkout_query) {
      const q=update.pre_checkout_query
      return call('answerPreCheckoutQuery',{pre_checkout_query_id:q.id,ok:valid(q,q.from.id),error_message:'Проверьте счёт'})
    }
    const cb=update.callback_query, msg=cb?.message||update.message
    const user=(cb||msg)?.from?.id
    if(!userId(user) || msg?.chat?.type!=='private' || msg.chat.id!==user)return
    const text=msg.text?.trim()||''
    const payment=msg.successful_payment
    if(payment) {
      check(valid(payment,user) && payment.telegram_payment_charge_id)
      if(run('INSERT OR IGNORE INTO payments(charge,user) VALUES(?,?)',payment.telegram_payment_charge_id,user).changes)
        await send(user,'Оплачено. Mini App и несколько компьютеров доступны навсегда. /start')
      return
    }
    if(msg.refunded_payment) {
      run('UPDATE payments SET refunded=1 WHERE charge=?',msg.refunded_payment.telegram_payment_charge_id)
      if(!paid(user))for(const d of list(user))if(d.id!==current(user))unlink(d.id)
      return
    }
    if(!cb && !fresh(msg.date*1000,now())) return
    if(!Number.isSafeInteger(update.update_id) || !once('tg-'+update.update_id)) return
    if(text==='/buy' || cb?.data==='buy') {
      if(cb)await call('answerCallbackQuery',{callback_query_id:cb.id})
      if(paid(user))return send(user,'Доступ уже активен.')
      return call('sendInvoice',{chat_id:user,title:'Free Code навсегда',description:'Mini App и несколько компьютеров',payload:'lifetime-'+user,currency:'XTR',provider_token:'',prices:[{label:'Навсегда',amount:100}]})
    }
    if (/^\d+$/.test(text) && text.length!==10 && !list(user).length)
      return send(user,'Введите 10 цифр из настроек Free Code.')
    const code=/^(?:\/pair )?(\d{10})$/.exec(text)
    if(code) {
      if(!bind(user,code[1]))return send(user,'Чтобы бесплатно заменить текущий ПК, введите /replace '+code[1]+'. Для нескольких ПК используйте /buy.')
      return send(user,'Ваш ID '+user+'. Подтвердите его в Free Code на ПК, затем отправьте /start.')
    }
    if(/^\/replace \d{10}$/.test(text)) {
      bind(user,text.slice(9),true)
      return send(user,'Ваш ID '+user+'. Подтвердите его в Free Code на ПК, затем отправьте /start.')
    }
    await bot(update,{call,user,url,act:(action,value,source)=>act(user,action,value,source)})
  }
  async function request(route,input) {
    if(route==='/pair')return pair(input)
    if(route==='/poll'||route==='/unpair')return poll(input,route==='/unpair')
    check(route==='/mini','Маршрут не найден',404)
    const user=identify(input.initData,token,now())
    check(paid(user),'Мини-приложение доступно за 100 ⭐ навсегда. /buy')
    const source=fromMini(input,user,now())
    if(source) check(once(source.id),'Запрос уже обработан')
    return act(user,input.action,input.value,source)
  }
  return {request,update,act,bind,pair,poll,close:()=>db.close(),
    offset:()=>get('SELECT offset FROM cursor')?.offset||0,
    advance:offset=>run('INSERT OR REPLACE INTO cursor(rowid,offset) VALUES(1,?)',offset)}
}

async function start() {
  const {handleBot}=await import('./bot.mjs')
  const {BOT_TOKEN:token,MINI_URL:url,TELEGRAM_DB:file,PORT=8080}=process.env
  check(token && url?.startsWith('https://') && file,'Set BOT_TOKEN, MINI_URL, TELEGRAM_DB')
  const call=async(method,args)=>{
    const upload=args instanceof FormData
    const response=await fetch('https://api.telegram.org/bot'+token+'/'+method,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
      headers:upload?{}:{'content-type':'application/json'},
      body:upload?args:JSON.stringify(args)
    })
    const answer=await response.json()
    if (!answer.ok && method==='editMessageText') {
      if (answer.description?.includes('message is not modified')) return true
      if (response.status===400) throw Error('message to edit not found')
    }
    check(answer.ok,'Telegram '+method+' '+response.status,502)
    return answer.result
  }
  const service=relay({file,token,url,call,bot:handleBot})
  const assets=new Map([['/','text/html'],['/index.html','text/html'],['/style.css','text/css'],['/app.mjs','text/javascript']])
  const server=createServer(async(req,res)=>{
    const route=req.url.split('?')[0]
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    try {
      if(req.method==='GET' && assets.has(route)){
        res.setHeader('Content-Type',assets.get(route)+'; charset=utf-8')
        return res.end(await readFile(new URL('public/'+(route==='/'?'index.html':route.slice(1)),import.meta.url)))
      }
      check(req.method==='POST' && req.headers['content-type']?.startsWith('application/json'),'JSON',400)
      const chunks=[]
      let size=0
      for await(const chunk of req){
        size+=chunk.length
        check(size<=32000000,'Слишком большой запрос',413)
        chunks.push(chunk)
      }
      const result=await service.request(route,JSON.parse(Buffer.concat(chunks).toString()))
      res.setHeader('Content-Type','application/json')
      res.end(JSON.stringify(result))
    } catch(e) {
      res.writeHead(e.status||400,{'Content-Type':'application/json'})
      res.end(JSON.stringify({error:e.status?e.message:'Ошибка запроса'}))
    }
  })
  server.listen(Number(PORT),'127.0.0.1')
  while(true) {
    try {
      const updates=await call('getUpdates',{timeout:25,offset:service.offset(),allowed_updates:['message','callback_query','pre_checkout_query']})
      for(const update of updates) {
        try { await service.update(update) }
        catch(e) {
          if(e.status===502) throw e
          const msg=update.message||update.callback_query?.message
          if(msg?.chat.type==='private')await call('sendMessage',{chat_id:msg.chat.id,text:e.status?e.message:'Ошибка. Повторите /start'}).catch(()=>{})
        }
        service.advance(update.update_id+1)
      }
    } catch {
      console.error('Ошибка связи с Telegram. Повтор через 3 с.')
      await new Promise(resolve=>setTimeout(resolve,3000))
    }
  }
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await start()
