import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { directMLModel, install, verifiedPaths } from './directml-runtime.mjs'

export { directMLModel }
const {name}=directMLModel
const model=Object.freeze({provider:'directml',model:name,context:4096,device:'gpu'})
const sourceDir=fileURLToPath(new URL('.',import.meta.url))
const runner=`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$source = [IO.File]::ReadAllText([IO.Path]::Combine([Environment]::CurrentDirectory,'DirectMLChat.cs'))
Add-Type -TypeDefinition $source -ReferencedAssemblies System,System.Core
[FreeCodeDirectML]::Serve()
`
const encode=text=>Buffer.from(text,'utf8').toString('base64')
const decode=text=>Buffer.from(text,'base64').toString('utf8')

function supported(home) {
  if (process.platform!=='win32' || process.arch!=='x64') throw Error('Для DirectML нужна Windows x64')
  if (typeof home!=='string' || !isAbsolute(home)) throw Error('Нужна папка данных Free Code')
}

function format(messages) {
  if (!Array.isArray(messages) || !messages.length) throw Error('Нет сообщений для отправки')
  return messages.map(({role,content,images})=>{
    if (!['system','assistant','user'].includes(role) || typeof content!=='string') throw Error('Некорректное сообщение')
    if (images?.length) throw Error('Phi-3 Mini поддерживает только текст')
    // Keep literal chat-template delimiters in source code from changing speaker roles.
    const text=content.replaceAll('\0','\uFFFD').replaceAll('<|','<\u200b|').replaceAll('</s>','<\u200b/s>')
    return '<|'+role+'|>\n'+text+'<|end|>\n'
  }).join('')+'<|assistant|>\n'
}

// The server serializes all local model calls. Keep one process for consecutive
// turns, but release VRAM on cancellation, provider switch or idle timeout.
let worker
let released=Promise.resolve()
function launch(home,paths,modelHome) {
  const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',runner],{
    cwd:sourceDir, windowsHide:true, stdio:['pipe','pipe','pipe']
  })
  const output=createInterface({input:child.stdout,crlfDelay:Infinity})
  const current={home,modelHome,child,lines:output[Symbol.asyncIterator](),ready:false,error:''}
  child.stderr.setEncoding('utf8').on('data',data=>{current.error=(current.error+data).slice(-1000)})
  child.once('error',error=>{current.error=error.message})
  child.stdin.on('error',()=>child.kill())
  current.closed=new Promise(resolve=>child.once('close',code=>{
    clearTimeout(current.idle)
    if (worker===current) worker=undefined
    resolve(code)
  }))
  child.stdin.write([paths.dml,paths.genai,paths.model].map(encode).join('\n')+'\n')
  return current
}

export async function stopDirectML() {
  const current=worker
  if (!current) return released
  worker=undefined
  clearTimeout(current.idle)
  // On Windows 10 the driver can still be releasing >4 GB of GPU memory for
  // ~1.6 s after a forced stop. Avoid racing the next model or image generator.
  const grace=delay(2000)
  if (current.busy) current.child.kill()
  else current.child.stdin.end()
  const timer=setTimeout(()=>current.child.kill(),3000)
  released=Promise.all([current.closed,grace]).then(()=>{}).finally(()=>clearTimeout(timer))
  return released
}

async function reply(current,end,onToken,signal) {
  let text='',timeout=false
  const timer=setTimeout(()=>{timeout=true; current.child.kill()},240000)
  try {
    for (;;) {
      const {done,value}=await current.lines.next()
      signal?.throwIfAborted()
      if (timeout) throw Error('Истекло время ожидания DirectML')
      if (done) {
        const code=await current.closed
        throw Error('DirectML · процесс завершился ('+code+') '+current.error.trim())
      }
      if (value===end) return text
      if (value.startsWith('FC.error ')) throw Error('DirectML · '+decode(value.slice(9)))
      if (value.startsWith('FC.token ')) {
        timer.refresh()
        const token=decode(value.slice(9))
        text+=token
        await onToken(token)
      }
    }
  } finally { clearTimeout(timer) }
}

async function run(home,signal,request,onToken,modelHome=home) {
  signal?.throwIfAborted()
  supported(home)
  if (worker?.busy) throw Error('DirectML уже выполняет запрос')
  if (worker && (worker.home!==home || worker.modelHome!==modelHome)) await stopDirectML()
  if (!worker) {
    await released
    signal?.throwIfAborted()
    const paths=await verifiedPaths(home,signal,modelHome).catch(error=>{
      if (error.code==='ENOENT') throw Error('Установите Phi-3 Mini и компоненты DirectML в настройках моделей')
      throw error
    })
    signal?.throwIfAborted()
    worker=launch(home,paths,modelHome)
  }
  const current=worker
  clearTimeout(current.idle)
  current.busy=true
  const abort=()=>{if (worker===current) void stopDirectML()}
  signal?.addEventListener('abort',abort,{once:true})
  try {
    if (!current.ready) {
      await reply(current,'FC.ready DirectML',()=>{},signal)
      current.ready=true
    }
    let text=''
    if (request) {
      current.child.stdin.write(request+'\n')
      text=await reply(current,'FC.done',onToken,signal)
      if (!text.trim()) throw Error('Phi-3 не вернула текст')
    }
    current.idle=setTimeout(()=>{if (worker===current) void stopDirectML()},120000)
    return text
  } catch (error) {
    if (worker===current) await stopDirectML()
    else await released
    signal?.throwIfAborted()
    throw error
  } finally {
    current.busy=false
    signal?.removeEventListener('abort',abort)
  }
}

export async function setupDirectML({home,modelHome=home,folderId='profile',signal,progress=()=>{},withDevice=work=>work()}) {
  signal?.throwIfAborted()
  supported(home)
  await install({home,modelHome,signal,progress})
  return withDevice(async()=>{
    await stopDirectML()
    progress({phase:'test',component:name})
    const prompt=format([{role:'user',content:'Reply with the single word OK.'}])
    await run(home,signal,'8 0 '+encode(prompt),()=>{},modelHome)
    return {...model,...(folderId!=='profile'?{folderId}:{})}
  })
}

export async function directMLStatus({home,modelHome,signal}) {
  await run(home,signal,undefined,undefined,modelHome)
  return {name,device:'gpu',context:4096}
}

export async function directMLChat(config,messages,onToken=()=>{},signal) {
  signal?.throwIfAborted()
  const {home,temperature=0.3,maxTokens=4096}=config
  if (!Number.isFinite(temperature) || temperature<0 || temperature>2) throw Error('Температура должна быть от 0 до 2')
  if (!Number.isInteger(maxTokens) || maxTokens<1 || maxTokens>4096) throw Error('Длина ответа Phi-3 должна быть от 1 до 4096 токенов')
  return run(home,signal,maxTokens+' '+temperature+' '+encode(format(messages)),onToken,config.modelHome)
}
