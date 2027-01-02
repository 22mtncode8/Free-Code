import { spawn, execFile } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import path from 'node:path'
import { check } from './validate.mjs'
import { readSmall } from './paths.mjs'
import { npmCli, processEnvironment, stop } from './diagnostics/commands.mjs'
import { openProjectServer } from './native.mjs'

const windows=process.platform==='win32'
const running=child=>child.exitCode===null && !child.signalCode

async function localFile(ctx,name) {
  try { return await ctx.input(name) }
  catch (error) { if (error.code==='ENOENT') return null; throw error }
}

export async function serverPlan(ctx,script) {
  check(!script || ['start','dev'].includes(script),'Неизвестная команда сервера.')
  const file=await localFile(ctx,'package.json')
  const manifest=file?JSON.parse((await readSmall(file,1024*1024)).toString().replace(/^\uFEFF/,'')):{}
  const has=name=>typeof manifest.scripts?.[name]==='string' && manifest.scripts[name].trim()
  const selected=script || (has('dev')?'dev':has('start')?'start':null)
  if (selected) {
    check(has(selected) || (selected==='start' && await localFile(ctx,'server.js')),
      'В package.json нет скрипта '+selected+'.')
    return {script:selected,label:selected==='dev'?'npm run dev':'npm start'}
  }
  for (const name of ['server.js','server.mjs','server.cjs','app.js','app.mjs','src/server.js','src/server.mjs']) {
    if (name.startsWith('app.') && await localFile(ctx,'index.html')) continue
    if (await localFile(ctx,name)) return {file:name,label:'node '+name}
  }
  return null
}

async function freePort() {
  const socket=createServer()
  socket.listen(0,'127.0.0.1')
  await once(socket,'listening')
  const port=socket.address().port
  await new Promise(resolve=>socket.close(resolve))
  return port
}

// Some Node servers ignore PORT and print no URL. Ask Windows only for
// listening ports owned by this process and its descendants.
async function ownedPorts(pid,signal) {
  const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const query='$ids=@('+Number(pid)+');for($i=0;$i -lt $ids.Count -and $i -lt 24;$i++){'+
    '$ids+=@(Get-CimInstance Win32_Process -Filter ("ParentProcessId="+$ids[$i]) | Select-Object -ExpandProperty ProcessId)};'+
    'Get-NetTCPConnection -State Listen -OwningProcess $ids -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort'
  const {stdout}=await promisify(execFile)(ps,['-NoProfile','-NonInteractive','-Command',query],
    {windowsHide:true,timeout:8000,signal})
  return stdout.trim().split(/\s+/).map(Number)
}

async function ready(item,port,signal) {
  const end=Date.now()+60000
  const ports=new Set([port])
  let nextCheck=Date.now()+1800
  while (Date.now()<end) {
    signal.throwIfAborted()
    check(running(item.child),'Сервер завершился до запуска. '+item.log.slice(-600))
    for (const m of item.log.matchAll(/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{1,5})\b|(?:port|порт)\s*[:=]?\s*(\d{2,5})\b/gi)) {
      if (ports.size<6) ports.add(Number(m[1]||m[2]))
    }
    if (windows && Date.now()>nextCheck) {
      nextCheck=Date.now()+10000
      for (const value of await ownedPorts(item.child.pid,signal).catch(()=>[])) ports.add(value)
    }
    for (const value of ports) {
      if (!(value>0 && value<=65535)) continue
      for (const host of ['127.0.0.1','[::1]']) {
        const url='http://'+host+':'+value+'/'
        try {
          const response=await fetch(url,{method:'HEAD',redirect:'manual',signal:AbortSignal.any([signal,AbortSignal.timeout(950)])})
          if (response.status<500 && running(item.child)) return url
        } catch { signal.throwIfAborted() }
      }
    }
    await delay(240,undefined,{signal})
  }
  throw Error('Сервер не ответил по HTTP за минуту. '+item.log.slice(-450))
}

export class ProjectServers {
  active=new Map()
  launch=openProjectServer
  closed=false

  async stop(project) {
    const item=this.active.get(project)
    if (!item) return false
    this.active.delete(project)
    item.controller.abort()
    await stop(item.child)
    return true
  }

  async close() {
    this.closed=true
    await Promise.all([...this.active.keys()].map(id=>this.stop(id)))
  }

  async start(ctx,plan,restart,access,progress) {
    const id=ctx.projectId
    const previous=this.active.get(id)
    const verify=()=>{
      ctx.signal.throwIfAborted()
      check(!this.closed,'Приложение закрывается.')
      access()
    }
    verify()
    if (previous && running(previous.child) && !restart && previous.label===plan.label && previous.url) {
      await this.launch(previous.url)
      return 'Сервер уже работает · '+previous.url
    }
    if (plan.script || await localFile(ctx,'package.json')) {
      ctx.serverScript=plan.script
      await ctx.prepareSite('.',new Map())
    }
    const args=plan.file?[await ctx.input(plan.file)]:[await npmCli(ctx.root),'--ignore-scripts',
      ...(plan.script==='dev'?['run','dev']:['start'])]
    verify()
    if (previous) await this.stop(id)
    const port=await freePort()
    const env={...processEnvironment(),PORT:String(port),HOST:'127.0.0.1',BROWSER:'none'}
    delete env.CI
    progress('Запускаю '+plan.label)
    verify()
    const child=spawn(process.execPath,args,{cwd:ctx.root,env,windowsHide:true,detached:!windows,stdio:['ignore','pipe','pipe']})
    const item={child,label:plan.label,script:plan.script,controller:new AbortController(),log:''}
    this.active.set(id,item)
    for (const stream of [child.stdout,child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data',data=>{item.log=(item.log+data).replace(/\u001b\[[\d;]*m/g,'').slice(-4000)})
    }
    child.once('close',()=>{if (this.active.get(id)===item) this.active.delete(id)})
    try {
      await once(child,'spawn')
      item.url=await ready(item,port,AbortSignal.any([ctx.signal,item.controller.signal]))
      verify()
      await this.launch(item.url)
      return plan.label+' · '+item.url
    } catch (error) {
      if (this.active.get(id)===item) await this.stop(id)
      throw error
    }
  }
}
