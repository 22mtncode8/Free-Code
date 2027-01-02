import { randomBytes, randomInt, createHash } from 'node:crypto'
import { requireValue, identify, userId, paired, envelope, fromMini, fresh } from './protocol.mjs'
import {handleBot} from './bot.mjs'

const key=()=>randomBytes(32).toString('hex')
const hash=s=>createHash('sha256').update(s).digest('hex')

const invoice=(p,user)=>p.currency==='XTR' && p.total_amount===100 && p.invoice_payload==='lifetime-'+user
const routes=new Set(['/pair','/poll','/unpair','/mini','/telegram'])



export async function telegramCall(token,method,args) {
  const file=args instanceof FormData
  const response=await fetch('https://api.telegram.org/bot'+token+'/'+method,{
    method:'POST',redirect:'error',headers:file?{}:{'content-type':'application/json'},
    body:file?args:JSON.stringify(args),signal:AbortSignal.timeout(18000)
  })
  const result=await response.json()
  if (!result.ok && method==='editMessageText' && response.status===400) {
    if(result.description?.includes('message is not modified')) return true
    throw Error('message to edit not found')
  }
  requireValue(result.ok,'Ошибка Telegram',502)
  return result.result
}

export function cloud(env,call=(method,args)=>telegramCall(env.BOT_TOKEN,method,args)) {
  const db=env.DB
  const sql=(q,...args)=>db.prepare(q).bind(...args)
  const first=(q,...args)=>sql(q,...args).first()
  const send=(chat_id,text)=>call('sendMessage',{chat_id,text})
  const paid=async user=>!!await first('SELECT 1 FROM payments WHERE user=? AND refunded=0 UNION ALL SELECT 1 FROM panel_owners WHERE user=? LIMIT 1',user,user)
  async function pair({name}) {
    requireValue(typeof name==='string' && name.trim() && name.length<=80,'Имя ПК',400)
    const id=key(),token=key(),code=String(randomInt(1000000000,10000000000)),expires=Date.now()+300000
    await sql('INSERT INTO devices(id,hash,name,expires,code) VALUES(?,?,?,?,?)',id,hash(token),name,expires,hash(code)).run()
    return {protocol:2,id,token,code,expires}
  }
  async function link(user,code,replace) {
    const now=Date.now()
    const limit=await first(`INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(user) DO UPDATE SET
      tries=CASE WHEN start<=? THEN 1 ELSE tries+1 END,start=CASE WHEN start<=? THEN excluded.start ELSE start END RETURNING tries`,user,now,now-300000,now-300000)
    requireValue(limit.tries<=5,'Повторите через пять минут')
    const row=await first('SELECT id FROM devices WHERE owner IS NULL AND code=? AND expires>?',hash(code),now)
    requireValue(row,'Код неверный или устарел')
    const exists=await first('SELECT 1 FROM devices WHERE owner=? LIMIT 1',user)
    if (exists && !replace && !await paid(user)) return send(user,'Бесплатная замена ПК — /replace '+code+'. Несколько ПК — /buy.')
    await db.batch([
      sql(`DELETE FROM devices WHERE owner=? AND ?=1 AND NOT EXISTS(SELECT 1 FROM payments WHERE user=? AND refunded=0)
        AND EXISTS(SELECT 1 FROM devices WHERE id=? AND owner IS NULL AND expires>?)`,user,Number(replace && !await paid(user)),user,row.id,now),
      sql('UPDATE devices SET owner=?,code=NULL WHERE id=? AND owner IS NULL AND expires>?',user,row.id,now),
      sql(`INSERT INTO accounts(user,selected) SELECT owner,id FROM devices WHERE id=? AND owner=?
        ON CONFLICT(user) DO UPDATE SET selected=excluded.selected,menu=NULL`,row.id,user)
    ])
    requireValue(await first('SELECT 1 FROM devices WHERE id=? AND owner=?',row.id,user),'Код уже использован')
    return send(user,'Ваш ID '+user+'. Подтвердите его в Free Code на ПК, затем отправьте /start.')
  }

  async function poll({id,token,state,result},remove,signal) {
    requireValue(typeof id==='string' && typeof token==='string','Ошибка подключения',401)
    const auth=await first('SELECT owner,expires FROM devices WHERE id=? AND hash=?',id,hash(token))
    requireValue(auth && (auth.owner || auth.expires>Date.now()),'Привязка недействительна',401)
    if(remove) {
      await sql('DELETE FROM devices WHERE id=?',id).run()
      return {}
    }
    const {answer,active}=paired(id,auth.owner,state)
    if(!active) return answer
    const user=auth.owner,now=Date.now()
    const json=JSON.stringify(state||{})
    requireValue(Buffer.byteLength(json)<1500000,'Слишком много данных',413)
    await sql(`UPDATE devices SET command=NULL,sent=0,deadline=0,last=''
      WHERE id=? AND owner=? AND json_extract(state,'$.session') IS NOT ?`,id,user,state.session).run()
    await sql(`UPDATE devices SET state=?,seen=?,deadline=CASE WHEN sent=1 AND ? THEN ? ELSE deadline END,
      last=CASE WHEN sent=1 AND ? THEN ? ELSE last END WHERE id=? AND owner=?`,
      json,now,Number(!!state?.busy),now+90000,Number(!!state?.busy),state?.waiting?'Нужно подтверждение на ПК':'Выполняется…',id,user).run()
    if(result?.id) {
      const text=String(result.text||'Готово').slice(0,3900)
      const ack=await first(`UPDATE devices SET last=?,sent=0,command=NULL,deadline=0
        WHERE id=? AND owner=? AND sent=1 AND json_extract(command,'$.id')=?
        AND json_extract(command,'$.session')=? AND json_extract(command,'$.action')=? RETURNING id`,text,id,user,result.id,state.session,result.action)
      if(ack && result.action==='screenshot' && result.image && result.image.length<13500000) {
        const form=new FormData()
        form.set('chat_id',String(user))
        form.set('photo',new Blob([Buffer.from(result.image,'base64')],{type:'image/png'}),'screen.png')
        await call('sendPhoto',form).catch(()=>send(user,'Telegram не принял снимок. Проверьте чат на ПК.'))
      } else if(ack && ['task','screenshot'].includes(result.action)) await send(user,text)
      return answer
    }
    const end=now+(state?.busy?8000:50000)
    do {
      signal.throwIfAborted()
      const item=await first('SELECT command,sent,deadline FROM devices WHERE id=? AND owner=?',id,user)
      requireValue(item,'Привязка отключена',401)
      if(item.command && !item.sent && item.deadline>Date.now()) {
        const claimed=await first(`UPDATE devices SET sent=1 WHERE id=? AND owner=? AND sent=0 AND command=?
          AND json_extract(command,'$.session')=? AND id=(SELECT selected FROM accounts WHERE user=?) RETURNING command`,id,user,item.command,state.session,user)
        if(claimed) return {...answer,command:JSON.parse(claimed.command)}
      }
      if(!state?.chat || !env.LONG_POLL || Date.now()>=end) break
      await new Promise(resolve=>setTimeout(resolve,4000))
    } while(true)
    return answer
  }

  async function act(user,action='status',value='',source) {
    requireValue(userId(user))
    const premium=await paid(user)
    const {results}=await sql('SELECT id,name,seen FROM devices WHERE owner=? ORDER BY rowid DESC',user).all()
    const devices=results.map(({id,name,seen})=>({id,name,online:Date.now()-seen<80000}))
    const account=await first('SELECT selected FROM accounts WHERE user=?',user)
    const previous=devices.find(d=>d.id===account?.selected)?.id||devices[0]?.id
    const device=action==='device'?value:previous
    const selected=devices.find(d=>d.id===device)
    if(action==='device') {
      requireValue(selected && (!source || source.device===previous))
      await db.batch([
        sql('UPDATE devices SET command=NULL,deadline=0 WHERE owner=? AND id<>? AND sent=0',user,device),
        sql('UPDATE accounts SET selected=? WHERE user=?',device,user)
      ])
    } else if(action!=='status') {
      requireValue(selected?.online,'Компьютер отключён')
      const row=await first('SELECT state FROM devices WHERE owner=? AND id=?',user,device)
      const command=envelope(key(),user,device,JSON.parse(row?.state||'{}'),action,value,Date.now(),source)
      const updated=await sql(`UPDATE devices SET command=?,sent=0,deadline=?,last='Запрос отправлен'
        WHERE owner=? AND id=? AND (command IS NULL OR deadline<=?) AND json_extract(state,'$.busy') IS NOT 1
        AND json_extract(state,'$.session')=? AND id=(SELECT selected FROM accounts WHERE user=?)`,
        JSON.stringify(command),command.expires,user,device,Date.now(),command.session,user).run()
      requireValue(updated.meta.changes,'Дождитесь завершения задачи')
    }
    const item=selected && await first('SELECT state,last FROM devices WHERE owner=? AND id=?',user,device)
    return {devices,device,state:JSON.parse(item?.state||'{}'),premium,last:item?.last||''}
  }

  async function update(input,url) {
    const valid=(p,user)=>p.currency==='XTR' && p.total_amount===100 && p.invoice_payload==='lifetime-'+user
    const q=input.pre_checkout_query
    if(q) return call('answerPreCheckoutQuery',{pre_checkout_query_id:q.id,ok:valid(q,q.from.id)&&!await paid(q.from.id),error_message:'Проверьте счёт и действующий доступ'})
    const cb=input.callback_query,msg=cb?.message||input.message,user=(cb||msg)?.from?.id
    if(!userId(user) || msg?.chat?.type!=='private'||msg.chat.id!==user) return
    const payment=msg.successful_payment,refund=msg.refunded_payment
    if(payment) {
      requireValue(valid(payment,user) && payment.telegram_payment_charge_id)
      const result=await sql('INSERT OR IGNORE INTO payments(charge,user) VALUES(?,?)',payment.telegram_payment_charge_id,user).run()
      if(result.meta.changes) await send(user,'Оплачено. Mini App и несколько ПК доступны навсегда. /start')
      return
    }
    if(refund) {
      await db.batch([
        sql('INSERT OR REPLACE INTO payments VALUES(?,?,1)',refund.telegram_payment_charge_id,user),
        sql(`DELETE FROM devices WHERE owner=? AND id IS NOT (SELECT selected FROM accounts WHERE user=?)
          AND NOT EXISTS(SELECT 1 FROM payments WHERE user=? AND refunded=0) AND NOT EXISTS(SELECT 1 FROM panel_owners WHERE user=?)`,user,user,user,user)
      ])
      return
    }
    if(!cb && !fresh(msg.date*1000,Date.now())) return
    requireValue(Number.isSafeInteger(input.update_id))
    const result=await sql('INSERT OR IGNORE INTO updates VALUES(?,?)',input.update_id,Date.now()).run()
    if (!result.meta.changes) return
    const text=msg.text?.trim()||''
    if(text==='/panel' && await paid(user)) {
      return call('sendMessage',{chat_id:user,text:'Free Code · Управление с телефона',reply_markup:{inline_keyboard:[[{text:'Открыть панель',web_app:{url}}]]}})
    }
    if(text==='/buy'||cb?.data==='buy') {
      if(cb) await call('answerCallbackQuery',{callback_query_id:cb.id}).catch(()=>{})
      if(await paid(user)) return send(user,'Доступ уже активен.')
      return call('sendInvoice',{chat_id:user,title:'Free Code навсегда',description:'Mini App и несколько компьютеров',payload:'lifetime-'+user,currency:'XTR',provider_token:'',prices:[{label:'Навсегда',amount:100}]})
    }
    const code=/^(?:\/(pair|replace) )?(\d{10})$/.exec(text)
    if(code) return link(user,code[2],code[1]==='replace')
    const menu=await first('SELECT menu FROM accounts WHERE user=?',user)
    const saved=JSON.parse(menu?.menu||'null')
    const cache=new Map()
    if(saved) cache.set(user,{...saved,choices:new Map(saved.choices)})
    await handleBot(input,{call,user,url,cache,act:(action,value,source)=>act(user,action,value,source)})
    const next=cache.get(user)
    if(next) await sql('INSERT INTO accounts(user,menu) VALUES(?,?) ON CONFLICT(user) DO UPDATE SET menu=excluded.menu',user,JSON.stringify({...next,choices:[...next.choices]})).run()
  }
  async function request(route,input,signal) {
    if(route==='/pair') return pair(input)
    if(route==='/poll'||route==='/unpair') return poll(input,route==='/unpair',signal)
    requireValue(route==='/mini')
    const user=identify(input.initData,env.BOT_TOKEN)
    requireValue(await paid(user),'Mini App доступно за 100 ⭐ навсегда. /buy')
    const source=fromMini(input,user,Date.now())
    if(source) {
      const result=await sql('INSERT OR IGNORE INTO mini_requests VALUES(?,?)',source.id,Date.now()).run()
      requireValue(result.meta.changes,'Запрос уже обработан')
    }
    return act(user,input.action,input.value,source)
  }
  return {request,update,act}
}

export default {
  async scheduled(_,env) {
    const now=Date.now()
    await env.DB.batch([
      env.DB.prepare('DELETE FROM devices WHERE owner IS NULL AND expires<=?').bind(now),
      env.DB.prepare('DELETE FROM attempts WHERE start<?').bind(now-300000),
      env.DB.prepare('DELETE FROM mini_requests WHERE created<?').bind(now-300000),
      env.DB.prepare('DELETE FROM updates WHERE created<?').bind(now-172800000)
    ])
  },
  async fetch(req,env) {
    const {pathname,origin}=new URL(req.url)
    try {
      requireValue(origin.startsWith('https://'))
      requireValue(routes.has(pathname) && req.method==='POST','Маршрут не найден',404)
      requireValue(env.BOT_TOKEN && env.WEBHOOK_SECRET,'Завершите настройку бота',503)
      if(pathname==='/telegram') requireValue(req.headers.get('X-Telegram-Bot-Api-Secret-Token')===env.WEBHOOK_SECRET)
      requireValue(req.headers.get('content-type')?.startsWith('application/json'),'Нужен JSON',400)
      const limit=pathname==='/poll'?16000000:128000
      requireValue(Number(req.headers.get('content-length'))<=limit,'Лимит размера',413)
      const body=await req.text()
      requireValue(body.length<=limit,'Лимит размера',413)
      const input=JSON.parse(body)
      const service=cloud(env)
      if(pathname==='/telegram') {
        requireValue(Number.isSafeInteger(input.update_id))
        try {await service.update(input,origin)}
        catch(error) {
          if(!error.status || error.status>=500) return new Response('Retry',{status:503})
          const msg=input.message||input.callback_query?.message
          if(msg?.chat?.type==='private') await telegramCall(env.BOT_TOKEN,'sendMessage',{chat_id:msg.chat.id,text:error.message}).catch(()=>{})
        }
        return Response.json({ok:true})
      }
      return Response.json(await service.request(pathname,input,req.signal),{headers:{'Cache-Control':'no-store'}})
    } catch(error) {
      return Response.json({error:error.status?error.message:'Ошибка запроса'},{status:error.status||400})
    }
  }
}
