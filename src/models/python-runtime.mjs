import { freemem, totalmem } from 'node:os'
import { diskTarget, diskOptionError, diskMemory } from '../../public/disk-targets.mjs'
import { check } from '../validate.mjs'
import { runEngine } from '../engines/isolate.mjs'
import { validateRegistered, verifyRegistered } from './local-registry.mjs'

const MiB=1024**2

// During BF16 -> FP32 loading Transformers can hold staging and destination
// storage concurrently. Windows Job Objects limit peak commit, not just RSS.
// Include scratch for the tokenizer, activations and CPU libraries.
export function transformersMemory(sourceBytes) {
  return Math.ceil(4.5*sourceBytes/MiB+1536)*MiB
}

export function diskSettings(input={},key) {
  const target=diskTarget(key)
  const {limitGiB=8,cacheMiB=target.cacheMiB,kvMiB=Math.max(64,target.kvMiB),prefetch=1,timeoutSeconds=target.timeoutSeconds}=input
  const opts={limitGiB,cacheMiB,kvMiB,prefetch,timeoutSeconds}
  const error=diskOptionError(opts)
  check(!error,error)
  return opts
}

export async function pythonStatus(config,signal) {
  const store=config.remoteStore
  const item=validateRegistered(config,store)
  await verifyRegistered(store,item,signal)
  const result=await runEngine(store,config.provider==='disk'?'disk':'heretic','verify',{}, {signal,timeout:120000})
  return [{name:item.name,device:'cpu',context:config.context,parameterCount:item.profile.parameterCount,limit:result.limit}]
}

export async function pythonChat(config,messages,onToken,signal,onRuntime) {
  const store=config.remoteStore
  const item=validateRegistered(config,store)
  await verifyRegistered(store,item,signal)
  check(messages.length && messages.every(m=>typeof m.content==='string' && !m.images?.length),
    'Эта модель принимает только текст. Выберите совместимую модель для зрения.')
  const isDisk=config.provider==='disk'
  const target=isDisk?diskTarget(item.source):null
  const options=diskSettings(item.options,target?.key)
  const sourceBytes=item.files.reduce((n,f)=>n+f.bytes,0)
  const memoryMiB=isDisk?options.limitGiB*1024:transformersMemory(sourceBytes)/MiB
  if(!isDisk) check(memoryMiB*MiB<=totalmem()*.88,'Для открытия исходных весов недостаточно оперативной памяти. Выберите более компактную модель.')
  const wanted=config.outputLimit??config.maxTokens??(isDisk?512:2048)
  check(Number.isSafeInteger(wanted) && wanted>=1 && wanted<=8192,'Проверьте лимит ответа')
  const maxTokens=config.benchmark?64:Math.min(wanted,2048)
  const input={model:item.root,context:config.context,maxTokens,messages:messages.map(({role,content})=>({role,content}))}
  if(isDisk) Object.assign(input,{...options,template:target.template})
  if (isDisk) check(freemem()>diskMemory(sourceBytes,options,target),
    'Недостаточно свободной памяти. Уменьшите кэш и длину контекста.')
  const started=performance.now()
  let first,pending=Promise.resolve(),failure
  const stats=await runEngine(store,isDisk?'disk':'heretic',isDisk?'disk':'inference',input,
    {signal,memoryMiB,modelKey:isDisk?undefined:item.id,timeout:options.timeoutSeconds*1000,onEvent:event=>{
      if(event.kind!=='token')return
      if(!first){first=performance.now();onRuntime?.({device:'cpu',acceleration:isDisk?'disk':'cpu'})}
      pending=pending.then(()=>onToken(event.text)).catch(e=>{failure??=e})
    }}).catch(error=>{
      if (signal?.aborted) throw signal.reason
      throw Error(error.message+' Можно выбрать другую локальную модель в «Загруженных».')
    })
  await pending
  if (failure) throw failure
  signal?.throwIfAborted()
  const main=stats.rounds?.[0]||stats
  const seconds=(performance.now()-started)/1000
  const usage={tokens:main.tokens,ttft:first?(first-started)/1000:null,seconds,tokensSec:main.tokensSec,
    peakRam:stats.peakRam,bytesPerToken:main.bytesPerToken,kvBytes:stats.kvBytes,cacheBytes:stats.cacheBytes,
    routed:main.routed,limit:stats.limit,reused:stats.reused,finishReason:main.finishReason,cpuSeconds:stats.cpuSeconds,at:Date.now()}
  store.set('measured:'+item.id,usage)
  if(main.tokens>1 && main.tokensSec>0) config.benchmark?.(main.tokens-1,(main.tokens-1)/main.tokensSec)
  if(main.finishReason==='length' && !config.benchmark) {
    throw Object.assign(Error('Ответ модели оборвался из-за лимита токенов. Сократите задание или увеличьте контекст модели.'),{code:'MODEL_TRUNCATED'})
  }
  check(stats.text?.trim(),'Модель вернула пустой ответ. Выберите другую локальную модель.')
  return stats.text
}
