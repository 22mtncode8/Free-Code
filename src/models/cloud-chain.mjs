import { randomUUID } from 'node:crypto'
import { check } from '../validate.mjs'
import { parseCall } from '../skills.mjs'
import { cloudChatConfig, cloudKeySupports, cloudProviders, cloudSpec } from '../../public/cloud-catalog.mjs'
import { profileId } from './remote-config.mjs'
import { streamRemote } from './remote-transport.mjs'

const changed='Облачное подключение изменилось. Выберите модели заново.'
const cooling=60000
const maxRoutes=cloudProviders.reduce((n,p)=>n+p.models.length,0)

// The saved plan contains IDs only. Neither endpoint, tier, context nor an
// arbitrary model name may be supplied by a tool or taken from a saved chat.
export function cloudPlan({routes,consent,freeTier},profiles) {
  check(consent===true,'Подтвердите передачу запросов выбранным облачным сервисам')
  check(Array.isArray(routes) && routes.length>0 && routes.length<=maxRoutes,'Выберите облачные модели')
  const seen=new Set(),pools=new Map()
  const plan=routes.map(({service,model,keyIds})=>{
    check(cloudSpec(service,model),'Модель не входит в бесплатный облачный каталог')
    const provider=cloudProviders.find(p=>p.id===service)
    check(!provider.freeTierRequired || freeTier===true,'Подтвердите бесплатный тариф '+provider.name)
    const pair=service+'/'+model
    check(!seen.has(pair),'Удалите повторяющуюся модель')
    seen.add(pair)
    check(Array.isArray(keyIds) && keyIds.length && keyIds.length<=8 && new Set(keyIds).size===keyIds.length,
      'Выберите от одного до восьми разных ключей для провайдера')
    const pool=pools.get(service)||new Set()
    for(const id of keyIds) {
      profileId(id)
      check(profiles.some(p=>p.id===id && cloudKeySupports(p,service,model)),
        'Ключ не проверен для этой модели. Добавьте его заново в разделе «Облако».')
      pool.add(id)
    }
    check(pool.size<=8,'Выберите до восьми ключей для провайдера')
    pools.set(service,pool)
    return {service,model,keyIds:keyIds.slice()}
  })
  return {id:randomUUID(),routes:plan}
}

export function cloudModel(plan) {
  const {model,keyIds}=plan.routes[0]
  const specs=plan.routes.map(r=>cloudSpec(r.service,r.model))
  check(specs.every(Boolean),changed)
  // These are capabilities of the approved chain. Each actual request is
  // constrained again to the selected route's vision and token limits.
  return {provider:'remote',model,profileId:keyIds[0],cloudId:plan.id,context:Math.max(...specs.map(s=>s.context)),
    capability:'medium',vision:specs.some(s=>s.vision),temperature:.3}
}

export function cloudStatus(store) {
  const plan=store.get('cloudPlan')
  if(!plan)return null
  return {id:plan.id,routes:plan.routes.map(({service,model,keyIds})=>({service,model,keyIds})),choices:plan.choices||{},
    active:store.config().model.cloudId===plan.id}
}

export function selectCloudService(store,{chat,cloudId,service,previous}) {
  const row=store.chat(chat)
  const plan=store.get('cloudPlan')
  check(plan && plan.id===cloudId && store.projectConfig(row.project).model.cloudId===plan.id,changed)
  const choices={...plan.choices}
  check((choices[row.id]||'auto')===previous,changed)
  if(service==='auto')delete choices[row.id]
  else {
    check(plan.routes.some(r=>r.service===service && cloudSpec(service,r.model)),changed)
    choices[row.id]=service
  }
  store.set('cloudPlan',{...plan,choices})
  return true
}

// One byte per possible text token is deliberately conservative across BPE
// vocabularies, source code and Cyrillic. Account for message wrappers and
// image tokens separately, without treating a data URL as ordinary text.
function tokens(message) {
  const bytes=s=>Buffer.byteLength(s||'','utf8')
  return 16+(Array.isArray(message.content)?
    message.content.reduce((n,p)=>n+(p.type==='text'?bytes(p.text):8192),0):
    bytes(message.content))+bytes(message.tool_calls?JSON.stringify(message.tool_calls):'')
}

function actionResult(previous,current) {
  if(previous?.role!=='assistant') return false
  if(previous.tool_calls?.length || current.role==='tool')return true
  return typeof previous.content==='string' && !!parseCall(previous.content)
}

// Drop complete old turns only. Keep the system/developer instructions at
// their original positions and the entire most recent interaction intact.
export function cloudWindow(messages,context,output,turnStart,historyTools=[]) {
  // The agent may append several synthetic user messages (tool receipts or
  // protocol corrections). Only the caller knows which user prompt began it.
  if(turnStart!==undefined) check(Number.isSafeInteger(turnStart) && turnStart>=0 && messages[turnStart]?.role==='user',
    'Не удалось определить границу текущей задачи')
  const budget=context-output-128
  const turns=[]
  let total=0
  for(let i=0;i<messages.length;i++) {
    const m=messages[i]
    const cost=tokens(m)
    total+=cost
    if(m.role==='system' || m.role==='developer') continue
    const earlier=turnStart===undefined || i<turnStart
    if(!turns.length || i===turnStart ||
      earlier && m.role==='user' && !historyTools.includes(i) && !actionResult(messages[i-1],m)) {
      turns.push({indices:[],cost:0})
    }
    const t=turns.at(-1)
    t.indices.push(i)
    t.cost+=cost
  }
  const gone=new Set()
  for(let t=0;t<turns.length-1 && total>budget;t++) {
    total-=turns[t].cost
    for(const i of turns[t].indices) gone.add(i)
  }
  if(total>budget) throw Object.assign(Error('Текущая задача не помещается в контекст модели. Сократите вложения или запрос.'),{cloudContext:true})
  return {messages:messages.filter((_,i)=>!gone.has(i)),trimmed:gone.size}
}

function verifyActive(store,config,id) {
  const plan=store.get('cloudPlan')
  const current=cloudChatConfig(store.config(),plan,config.cloudChatId).model
  check(id && config.cloudId===id && current.provider==='remote' && current.cloudId===id &&
    current.cloudService===config.cloudService && current.profileId===config.profileId && current.model===config.model && plan?.id===id,changed)
}

function activePlan(store,config) {
  const plan=store.get('cloudPlan')
  verifyActive(store,config,plan?.id)
  return config.cloudService ? {...plan,routes:plan.routes.filter(r=>r.service===config.cloudService)} : plan
}

// A text-only primary route must not be presented as the recipient of a
// screenshot. List every eligible fallback, including routes now on hold.
export function cloudVisionRecipients(store,config) {
  const plan=activePlan(store,config)
  const primary=cloudModel(plan)
  check(primary.vision && primary.profileId===config.profileId && primary.model===config.model,changed)
  return plan.routes.filter(r=>cloudSpec(r.service,r.model).vision).map(({service,model})=>({service,model}))
}

function nextKey(store,{service,keyIds}) {
  const name='cloudKeyOrder:'+service
  // Rotate across all eligible keys even when consecutive models have
  // different pools. Reserve the key before yielding for Windows DPAPI.
  const used=store.get(name)
  const recent=Array.isArray(used)?used:[]
  const id=keyIds.find(k=>!recent.includes(k)) || recent.find(k=>keyIds.includes(k))
  store.set(name,[...recent.filter(k=>k!==id),id].slice(-8))
  return id
}

function cooldownSlot(service,model='') { return 'cloudWait:'+service+':'+model }

function holdFor(store,{service,model}) {
  const read=id=>{
    const value=store.get(cooldownSlot(service,id))
    return typeof value==='number'?{until:value}:value||{until:0}
  }
  const global=read(''),local=read(model)
  return global.until>local.until?global:local
}

function holdMessage(service,code) {
  const name=cloudProviders.find(p=>p.id===service).name
  const label={
    402:'HTTP 402, проверьте доступ на бесплатном тарифе',
    429:'HTTP 429, достигнут лимит запросов',
    503:'HTTP 503, сервис временно недоступен',
    timeout:'истекло время ожидания'
  }
  return name+' — '+(Object.hasOwn(label,code)?label[code]:'временная пауза')
}

function putOnHold(store,route,error,now) {
  if(![402,429,503].includes(error.apiStatus) && error.name!=='TimeoutError') return false
  // Quotas may apply to an entire organization. Do not retry the same model
  // under another key, or continue through a provider-wide limit.
  const global=error.apiStatus===402 || error.apiStatus===429 &&
    (route.service==='groq' || error.sharedQuota || error.retryAfterMs>cooling)
  const slot=cooldownSlot(route.service,global?'':route.model)
  const wait=Number.isSafeInteger(error.retryAfterMs)?Math.max(cooling,error.retryAfterMs):cooling
  const previous=store.get(slot)
  const until=now+wait
  if(!(previous?.until>=until)) store.set(slot,{until,code:error.name==='TimeoutError'?'timeout':error.apiStatus})
  return true
}

function payload(service,spec,config,effort,messages) {
  const context=Math.min(config.context,spec.context)
  const cap=config.outputLimit || config.maxTokens || (config.benchmark?64:8192)
  const output=Math.min(spec.output,Math.max(1,Math.floor(context/3)),Math.max(1,Math.floor(cap)))
  const input=cloudWindow(messages,context,output,config.cloudTurnStart,config.cloudHistoryTools)
  const level=effort==='max'?'high':effort
  const json={model:spec.id,messages:input.messages,stream:true}
  if(spec.efforts.includes(level)) json.reasoning_effort=level
  if(spec.reasoningSwitch) json.reasoning={enabled:level==='high'}
  if(service==='groq') json.max_completion_tokens=output
  else json.max_tokens=output
  if(service==='openrouter') json.provider={max_price:{prompt:0,completion:0,request:0,image:0}}
  if(service==='nvidia') {
    json.temperature=0.3
    // Nemotron expects alternating user/assistant turns. Tool feedback can
    // follow a user message. Leave the original history intact for fallback.
    json.messages=[]
    for(const message of input.messages) {
      const last=json.messages.at(-1)
      if(last?.role===message.role && typeof last.content==='string' && typeof message.content==='string') {
        json.messages[json.messages.length-1]={...last,content:last.content+'\n\n'+message.content}
      } else json.messages.push(message)
    }
  }
  return {json,context,trimmed:input.trimmed}
}

// One inference has at most one attempt per approved model. The action
// parser receives only a complete successful attempt, including if a
// provider failed halfway through a streamed tool request.
export async function cloudChat({store,config,messages,onToken,onRuntime,signal,connect,stream=streamRemote,now=Date.now}) {
  const plan=activePlan(store,config)
  const primary=cloudModel(plan)
  check(primary.profileId===config.profileId && primary.model===config.model,changed)
  const images=messages.some(m=>Array.isArray(m.content) && m.content.some(p=>p.type==='image_url'))
  const effort=store.config().effort
  let sizeError
  const eligible=[]
  const waiting=route=>holdFor(store,route).until>now()
  for(const [index,route] of plan.routes.entries()) {
    signal?.throwIfAborted()
    verifyActive(store,config,plan.id)
    const {service,model}=route
    const spec=cloudSpec(service,model)
    check(spec,changed)
    if(images && !spec.vision)continue
    let request
    try { request=payload(service,spec,config,effort,messages) }
    catch(error) {
      if(!error.cloudContext)throw error
      sizeError=error
      continue
    }
    eligible.push(route)
    if(waiting(route))continue
    const {json,context,trimmed}=request
    const keyId=nextKey(store,route)
    const profile=await connect(keyId,signal)
    check(profile.id===keyId && cloudKeySupports(profile,service,model),changed)
    verifyActive(store,config,plan.id)
    signal?.throwIfAborted()
    if(waiting(route))continue
    const info={model,requestedModel:model,cloud:true,service,context,trimmed,cloudFallback:index>0,modelEffort:json.reasoning_effort,
      modelReasoning:json.reasoning?.enabled}
    onRuntime?.({...info})
    let reply
    try {
      reply=await stream(profile,json,()=>{},signal,{timeout:120000,onModel:actual=>{
        if(info.model!==actual) { info.model=actual;onRuntime?.({...info}) }
      }})
    } catch(error) {
      signal?.throwIfAborted()
      verifyActive(store,config,plan.id)
      if(!putOnHold(store,route,error,now())) throw error
      continue
    }
    signal?.throwIfAborted()
    verifyActive(store,config,plan.id)
    await onToken(reply)
    return reply
  }
  if(sizeError && !eligible.length)throw sizeError
  // A later account-wide limit can supersede an earlier model pause, or
  // another route may have become available while a long request timed out.
  const time=now(),reasons=new Set()
  let earliest=Infinity
  for(const route of eligible) {
    const hold=holdFor(store,route)
    earliest=Math.min(earliest,hold.until)
    if(hold.until>time)reasons.add(holdMessage(route.service,hold.code))
  }
  const why=reasons.size?' '+[...reasons].join('. ')+'.':''
  const retry=earliest<=time?' Повторите запрос.':
    Number.isFinite(earliest)?' Повторите через '+Math.ceil((earliest-time)/1000)+' с.':''
  throw Error('Нет доступной облачной модели для этого запроса.'+why+retry+
    (images && !primary.vision?' Требуется поддержка изображений.':''))
}
