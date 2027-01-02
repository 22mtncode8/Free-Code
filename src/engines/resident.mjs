// One local Transformers process at most. Only model weights and tokenizer
// survive requests. The regular local-runtime queue serializes chat requests.
import { createInterface } from 'node:readline'
import { check } from '../validate.mjs'

const MiB=1024**2
let active

export function engineExitMessage(code) {
  if(code===73) return 'Превышен бюджет памяти движка'
  if((code>>>0)===0xC0000005) return 'Сбой локальной библиотеки Windows (0xC0000005). Проверьте запас памяти и восстановите компоненты модели.'
  return 'Локальный процесс остановлен · '+code
}

export async function stopResident() {
  const prior=active
  active=null
  if(prior)await prior.close()
}

function session(owner,key,launch) {
  const child=launch()
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
  let idle,pending,ended=false,reason
  const exit=new Promise(resolve=>{
    child.once('close',code=>{
      ended=true
      clearTimeout(idle)
      lines.close()
      pending?.reject(reason||Error(engineExitMessage(code)))
      resolve()
    })
  })
  const fail=error=>{
    reason??=error
    if(child.exitCode===null && !child.killed)child.kill()
  }
  child.once('error',fail)
  child.stderr.resume()
  child.stdin.on('error',fail)
  lines.on('line',line=>{
    if(reason)return
    try {
      check(pending && line.length<8*MiB,'Неожиданный ответ локального движка')
      const msg=JSON.parse(line)
      if(msg.kind==='error')fail(Error(msg.message))
      else if(msg.kind==='done') {
        check(msg.result && typeof msg.result.text==='string','Некорректный ответ модели')
        pending.resolve(msg.result)
        pending=null
      } else if(msg.kind==='token')pending.onEvent(msg)
      else fail(Error('Неожиданное событие локального движка'))
    } catch(error) {fail(error instanceof SyntaxError?Error('Неожиданный формат ответа модели'):error)}
  })
  return {
    owner,key,
    get ready(){return !ended && !reason && !child.killed},
    async close(){clearTimeout(idle);fail(Error('Работа движка остановлена'));await exit},
    async request(data,{signal,timeout=600000,onEvent=()=>{}}) {
      check(!pending && this.ready,'Локальная модель занята')
      signal?.throwIfAborted()
      check(Buffer.byteLength(data)<16*MiB,'Слишком большой запрос для движка')
      clearTimeout(idle)
      const abort=()=>fail(signal.reason)
      signal?.addEventListener('abort',abort,{once:true})
      const timer=setTimeout(()=>fail(Error('Время ожидания локальной модели истекло')),timeout)
      try {
        return await new Promise((resolve,reject)=>{
          pending={resolve,reject,onEvent}
          child.stdin.write(data+'\n')
        })
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort',abort)
        pending=null
        if(this.ready)idle=setTimeout(()=>{if(active===this)void stopResident()},60000).unref()
      }
    }
  }
}

export async function residentInference(store,launch,job,options) {
  const key=JSON.stringify([job.input.model,job.groups,job.memoryMiB,options.modelKey])
  const reuse=active?.owner===store && active.key===key && active.ready
  if(!reuse) {
    await stopResident()
    options.signal?.throwIfAborted()
    active=session(store,key,launch)
  }
  const proc=active
  try {
    const data=JSON.stringify(reuse?job.input:{...job,resident:true})
    const result=await proc.request(data,options)
    return {...result,reused:!!reuse}
  } catch(error) {
    if(active===proc)await stopResident()
    options.signal?.throwIfAborted()
    throw error
  }
}
