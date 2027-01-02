import { lookup } from 'node:dns'
import { BlockList, isIP } from 'node:net'
import { check, string } from '../validate.mjs'
import { checkReplyPart, events, query } from './http.mjs'

const blocked=new BlockList()
for (const subnet of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
  '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']) {
  const [addr,len]=subnet.split('/')
  blocked.addSubnet(addr,Number(len),'ipv4')
}
const globalV6=new BlockList()
globalV6.addSubnet('2000::',3,'ipv6')
for (const [prefix,len] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])
  blocked.addSubnet(prefix,len,'ipv6')

function publicIP(address) {
  if(isIP(address)===4) return !blocked.check(address,'ipv4')
  return isIP(address)===6 && globalV6.check(address,'ipv6') && !blocked.check(address,'ipv6')
}

const addressError='Укажите публичный HTTPS-адрес API без логина, параметров и ключа'
export function apiBase(value) {
  const text=string(value,'Адрес API',500).trim()
  check(/^https:\/\//i.test(text) && !/[\\?#\s\x00-\x1f]/.test(text),addressError)
  let url
  try { url=new URL(text) } catch { throw Error(addressError) }
  const host=url.hostname.replace(/^\[|\]$/g,'').replace(/\.$/,'')
  check(!url.username && !url.password && (isIP(host)?publicIP(host):
    host.includes('.') && !/(?:^|\.)(?:localhost|local|internal|home|lan|arpa)$/i.test(host)),addressError)
  const prefix=url.pathname.replace(/\/+$/,'').replace(/\/(?:chat\/completions|models)$/i,'')
  return url.origin+(prefix || '/v1')
}

// Validate addresses in the socket's own lookup. A second DNS resolution after
// an independent preflight check could change the actual connection target.
export function externalLookup(hostname,options,callback) {
  lookup(hostname,{all:true,family:options.family||0},(error,rows)=>{
    if(error) return callback(error)
    if(!rows.length || !rows.every(row=>publicIP(row.address))) return callback(Error(addressError))
    if(options.all) return callback(null,rows)
    callback(null,rows[0].address,rows[0].family)
  })
}

function requestOptions({key},signal,timeout) {
  const timer=AbortSignal.timeout(timeout)
  return {signal:signal?AbortSignal.any([timer,signal]):timer,timeout,lookup:externalLookup,
    headers:{Authorization:'Bearer '+key}}
}

function failure(error,signal) {
  signal?.throwIfAborted()
  // Do not surface remote payloads, response headers, parser snippets or Node
  // request objects. Providers can echo parts of the Authorization header.
  const status=error.apiStatus
  const reason={
    401:'Проверьте ключ API',402:'Недостаточно средств на счёте API',
    403:'Проверьте доступ ключа API',404:'Проверьте адрес API и название модели',
    429:'Провайдер ограничил частоту запросов или исчерпана квота API'
  }[status] || (status>=300 && status<400 ? 'Перенаправление API запрещено' :
    error.name==='TimeoutError'?'Истекло время ожидания модели':'Проверьте адрес API и подключение')
  const safe=Error(reason+(status?' · HTTP '+status:''))
  if(status) safe.apiStatus=status
  if(error.name==='TimeoutError') safe.name='TimeoutError'
  if(Number.isSafeInteger(error.retryAfterMs)) safe.retryAfterMs=error.retryAfterMs
  if(error.sharedQuota) safe.sharedQuota=true
  return safe
}

export async function fetchModels(profile,signal) {
  const options=requestOptions(profile,signal,30000)
  try {
    // OpenRouter's model catalogue is public. Validate the token separately.
    if(profile.service==='openrouter') {
      const account=await query(profile.base+'/key',options)
      check(account.data && typeof account.data==='object','API')
    }
    const result=await query(profile.base+'/models',options)
    check(Array.isArray(result.data),'API')
    const names=new Set()
    for(const entry of result.data) {
      const id=entry?.id
      if(typeof id!=='string' || id.length>512 || /[\x00-\x1f\x7f]/.test(id) || id.includes(profile.key)) continue
      // Gemini's OpenAI model list can include the resource prefix, while
      // chat completions and the cloud allowlist use the bare model ID.
      const name=profile.service==='google'?id.trim().replace(/^models\//,''):id.trim()
      if(name && name===name.trim()) names.add(name)
    }
    return Array.from(names,name=>({name}))
  } catch(error) { throw failure(error,signal) }
}

async function* remoteEvents(profile,json,signal,timeout) {
  try {
    yield* events(profile.base+'/chat/completions',{...requestOptions(profile,signal,timeout),json})
  } catch(error) { throw failure(error,signal) }
}

// Never echo a bearer token into chat history, even if a server reflects it
// over several event frames. Hold back only a matching partial prefix.
export async function streamRemote(profile,json,onToken,signal,{onModel,timeout=300000}={}) {
  const {key}=profile
  let text='',pending='',done=false
  let actual,replyId
  const mixed='Сервер прислал части разных ответов. Повторите запрос.'
  for await (const event of remoteEvents(profile,json,signal,timeout)) {
    const choice=event.choices?.[0]
    // A provider can first identify the router and only then resolve the
    // model. Once text starts, never assemble a tool from distinct replies.
    if(event.id!=null) {
      check(typeof event.id==='string' && event.id.length<=512,mixed)
      if(event.id && (text || pending) && replyId)check(event.id===replyId,mixed)
      if(event.id)replyId=event.id
    }
    check((!event.choices || Array.isArray(event.choices) && event.choices.length<=1) &&
      (choice?.index==null || choice.index===0),mixed)
    if(event.model && actual && (text || pending))check(event.model===actual,mixed)
    if(choice?.finish_reason==='error')throw failure({apiStatus:503},signal)
    checkReplyPart(choice?.message,choice?.finish_reason)
    if(choice?.delta) checkReplyPart(choice.delta)
    if(typeof event.model==='string' && event.model!==actual && /^[\w./:@+-]{1,256}$/.test(event.model) &&
      !event.model.includes(key)) {
      actual=event.model
      onModel?.(actual)
    }
    const token=choice?.delta?.content ?? choice?.message?.content
    if(typeof token==='string' && token) {
      const safe=(pending+token).replaceAll(key,'[redacted]')
      let cut=safe.indexOf(key[0],Math.max(0,safe.length-key.length+1))
      while(cut!==-1 && !key.startsWith(safe.slice(cut))) cut=safe.indexOf(key[0],cut+1)
      if(cut===-1) cut=safe.length
      pending=safe.slice(cut)
      const part=safe.slice(0,cut)
      text+=part
      check(text.length+pending.length<=4*1024*1024,'Ответ модели превысил 4 млн символов')
      if(part) await onToken(part)
    }
    if(event.endOfStream || choice?.finish_reason!=null || choice?.message) { done=true; break }
  }
  signal?.throwIfAborted()
  check(done,'Поток модели оборвался до завершения ответа')
  check(text || pending,'Модель не вернула текст. Проверьте адрес API и название модели')
  if(pending) await onToken(pending)
  return text+pending
}
