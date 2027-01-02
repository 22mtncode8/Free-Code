import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { check } from '../validate.mjs'
import { engineExitMessage, residentInference } from './resident.mjs'
import { checksum, packageTools } from '../setup/download.mjs'
import { fileInfo, safeDirectory, subdirectory, diskSpace } from '../models/storage.mjs'

const lock=JSON.parse(readFileSync(new URL('./windows-312.json',import.meta.url),'utf8'))
const bootstrap=fileURLToPath(new URL('./bootstrap.py',import.meta.url))
const interpreter='cpython-31210-'+lock.python.sha.slice(0,8)
const digest=data=>createHash('sha256').update(data).digest('hex')
const core=new Set(['numpy','tokenizers'])
const groupNames={disk:['core'],heretic:['core','heretic'],media:['core','media']}
const tasks={disk:['disk','eager'],heretic:['heretic','reference','inference'],media:['media']}
const controller=new WeakSet()
const MiB=1024**2
const scratch={core:80*MiB,heretic:1100*MiB,media:240*MiB}

function group(key) {
  const members=lock.wheels.filter(item=>
    (item.group||(core.has(item.name)?'core':'heretic'))===key)
  check(members.length,'Компонент не включён в эту сборку')
  const folder=key+'-'+digest('inventory-v1:'+members.map(w=>w.sha).join('')).slice(0,16)
  const wheels=members.map(w=>({...w,name:w.name+' '+w.version,folder:'python312',
    file:w.name.replace(/[^a-z0-9._-]/ig,'-')+'-'+w.sha.slice(0,16)+'.whl'}))
  return {key,folder,wheels}
}

async function verifyPython(dir,signal) {
  const files=await readdir(dir)
  check(files.length===Object.keys(lock.files).length,'Изменён состав изолированной среды Python')
  for (const file of files) {
    const target=path.join(dir,file),info=await fileInfo(target)
    check(Object.hasOwn(lock.files,file) && info?.isFile() && !info.isSymbolicLink() && info.nlink===1 &&
      await checksum(target,signal)===lock.files[file],'Повреждён компонент Python · '+file)
  }
}

function environment(home) {
  const {SystemRoot,ComSpec,TEMP,TMP,LOCALAPPDATA,APPDATA,USERPROFILE,NUMBER_OF_PROCESSORS}=process.env
  return {SystemRoot,ComSpec,TEMP,TMP,LOCALAPPDATA,APPDATA,USERPROFILE,NUMBER_OF_PROCESSORS,
    PATH:path.join(SystemRoot,'System32')+';'+SystemRoot,HF_HOME:path.join(home,'runtime','private-hf'),
    HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',HF_DATASETS_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',
    TOKENIZERS_PARALLELISM:'false',HF_HUB_DISABLE_PROGRESS_BARS:'1',CUDA_VISIBLE_DEVICES:'-1',
    OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2',KMP_DUPLICATE_LIB_OK:'FALSE'}
}

function startWorker(home,python) {
  return spawn(path.join(python,'python.exe'),['-I','-S','-B','-u','-X','utf8',bootstrap],
    {cwd:python,windowsHide:true,stdio:'pipe',env:environment(home)})
}

async function invoke(home,python,job,{signal,timeout=600000,onEvent=()=>{},onProcess}={}) {
  signal?.throwIfAborted()
  const data=JSON.stringify(job)
  check(Buffer.byteLength(data)<16*MiB,'Слишком большой запрос для движка')
  const child=startWorker(home,python)
  let failure,result
  const stop=error=>{
    failure??=error
    if(child.exitCode===null && !child.killed) child.kill()
  }
  const abort=()=>stop(signal.reason)
  signal?.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(()=>stop(Error('Время ожидания локальной модели истекло')),timeout)
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
  lines.on('line',line=>{
    if (failure) return
    try {
      check(line.length<8*MiB,'Слишком большой ответ движка')
      const msg=JSON.parse(line)
      if (msg.kind==='done') result=msg.result
      else if (msg.kind==='error') failure=Error(msg.message)
      else onEvent(msg)
    } catch (e) { stop(e instanceof SyntaxError?Error('Неожиданный ответ локального движка'):e) }
  })
  // Third-party warnings may contain private paths. Do not copy them to user history.
  child.stderr.resume()
  child.stdin.on('error',e=>{if(e.code!=='EPIPE')stop(e)})
  const ended=new Promise(resolve=>{
    child.once('error',e=>{failure??=e})
    child.once('close',resolve)
  })
  try {
    if(child.pid && onProcess) {
      try { onProcess(child.pid) } catch(error) { stop(error) }
    }
    child.stdin.end(data+'\n')
    const code=await ended
    signal?.throwIfAborted()
    if(failure) throw failure
    check(code===0 && result,engineExitMessage(code))
    return result
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort',abort)
    lines.close()
  }
}

function manifest(store,key) {
  const {folder,wheels}=group(key)
  const dir=path.join(store.home,'runtime','libraries',folder)
  return {key,folder,wheels,path:dir,hash:store.get('python:'+folder)}
}

async function installed(item,signal) {
  if(typeof item.hash!=='string' || !/^[a-f0-9]{64}$/.test(item.hash)) return false
  if(!await safeDirectory(item.path).catch(()=>null))return false
  const manifest=path.join(item.path,'.fc-inventory.json')
  const info=await fileInfo(manifest)
  return info?.isFile() && !info.isSymbolicLink() && info.nlink===1 && info.size<32*MiB &&
    await checksum(manifest,signal)===item.hash
}

async function missing(home,spec) {
  const target=path.join(home,'runtime','packages',spec.folder||'',spec.file)
  const entry=await fileInfo(target)
  if (entry?.isFile() && !entry.isSymbolicLink() && entry.nlink===1 && entry.size===spec.bytes) return 0
  const partial=await fileInfo(target+'.part')
  return spec.bytes-(partial?.isFile() && partial.nlink===1 && partial.size<=spec.bytes?partial.size:0)
}

export async function enginePlan(store,kind,{repair=false,signal}={}) {
  check(Object.hasOwn(groupNames,kind),'Неизвестный движок')
  const groups=groupNames[kind].map(key=>manifest(store,key))
  const specs=[]
  let expanded=0
  const python=path.join(store.home,'runtime',interpreter)
  const usable=await safeDirectory(python).then(()=>verifyPython(python,signal)).then(()=>true).catch(error=>{
    signal?.throwIfAborted()
    return false
  })
  if (!usable) {
    specs.push(lock.python)
    expanded+=24*MiB
  }
  for(const item of groups) if(repair || !await installed(item,signal)) {
    specs.push(...item.wheels)
    expanded+=scratch[item.key]
  }
  const sizes=await Promise.all(specs.map(f=>missing(store.home,f)))
  const download=sizes.reduce((a,b)=>a+b,0)
  return {download,expanded,peak:download+expanded,files:specs.length,home:store.home}
}

async function installGroup(store,python,item,obtain,{signal,progress}) {
  const wheels=[]
  for(const spec of item.wheels) {
    signal?.throwIfAborted()
    wheels.push({file:await obtain(spec),name:spec.name,sha:spec.sha})
  }
  const root=await subdirectory(path.join(store.home,'runtime'),'libraries')
  const temp=await mkdtemp(path.join(root,'unpack-'))
  let backup
  try {
    const {hash}=await invoke(store.home,python,{task:'install',target:temp,wheels},
      {signal,onEvent:msg=>progress(msg),timeout:900000})
    signal?.throwIfAborted()
    if (await fileInfo(item.path)) {
      await safeDirectory(item.path)
      backup=path.join(root,'previous-'+randomUUID())
      await rename(item.path,backup)
    }
    try { await rename(temp,item.path) }
    catch (error) {
      if(backup) await rename(backup,item.path)
      throw error
    }
    store.set('python:'+item.folder,hash)
    if(backup) await rm(backup,{recursive:true,force:true,maxRetries:3})
  } finally { await rm(temp,{recursive:true,force:true,maxRetries:3}) }
}

// Setup is reached only from a local user action. A chat request can never
// download executables or choose a script, CLI arguments or a working directory.
export async function prepareEngine(store,kind,{signal,request,progress=()=>{},repair=false}={}) {
  check(process.platform==='win32' && process.arch==='x64','Для этого движка требуется Windows x64')
  check(!controller.has(store),'Дождитесь подготовки изолированной среды')
  controller.add(store)
  try {
    const {peak}=await enginePlan(store,kind,{repair,signal})
    check(peak===0 || await diskSpace(store.home)>=peak+256*MiB,'Недостаточно места для Python в профиле Free Code')
    const {obtain,unpack}=packageTools({home:store.home,signal,progress,request})
    const python=await unpack({archive:lock.python,folder:interpreter,component:lock.python.name,
      bytes:24*MiB,check:dir=>verifyPython(dir,signal)})
    for (const key of groupNames[kind]) {
      const item=manifest(store,key)
      if(repair || !await installed(item,signal)) await installGroup(store,python,item,obtain,{signal,progress})
    }
  } finally { controller.delete(store) }
}

export async function runEngine(store,kind,task,input,{memoryMiB=8192,...options}={}) {
  check(Object.hasOwn(tasks,kind) && (tasks[kind].includes(task) || task==='verify'),'Режим движка не поддерживается')
  check(Number.isSafeInteger(memoryMiB) && memoryMiB>=256 && memoryMiB<=1048576,'Проверьте бюджет памяти')
  const python=path.join(store.home,'runtime',interpreter)
  await safeDirectory(python)
  await verifyPython(python,options.signal)
  const groups=[]
  for(const key of groupNames[kind]) {
    const item=manifest(store,key)
    check(await installed(item,options.signal),'Сначала восстановите компоненты модели')
    groups.push({path:item.path,hash:item.hash})
  }
  const job={task,input,groups,memoryMiB}
  if(task==='inference' && options.modelKey) return residentInference(store,()=>startWorker(store.home,python),job,options)
  return invoke(store.home,python,job,options)
}
