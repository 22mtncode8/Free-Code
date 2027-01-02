import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { processEnvironment, stop } from '../diagnostics/commands.mjs'
import { pythonExecutable } from '../diagnostics/python.mjs'
import { splitPath } from '../paths.mjs'
import { check } from '../validate.mjs'
import { pythonPlan } from './python.mjs'

// Inspect only the process we started. No window enumeration, screen capture,
// activation or title lookup. A live Python process alone is not GUI evidence.
const probe = String.raw`
$ErrorActionPreference = 'Stop'
$process = [Diagnostics.Process]::GetProcessById([int]$env:FREE_CODE_WINDOW_PID)
try {
  $previous = [IntPtr]::Zero
  for ($i = 0; $i -lt 32; $i++) {
    if ($process.HasExited) { exit 2 }
    $process.Refresh()
    $handle = $process.MainWindowHandle
    if ($handle -ne [IntPtr]::Zero -and $process.Responding) {
      if ($previous -eq $handle) { [Console]::Write('ready'); exit 0 }
      $previous = $handle
    } else {
      $previous = [IntPtr]::Zero
    }
    [Threading.Thread]::Sleep(250)
  }
  exit 3
} finally {
  $process.Dispose()
}`

function ready(pid,signal) {
  const system=process.env.SystemRoot
  check(Number.isSafeInteger(pid) && pid>0 && /^[a-z]:[\\/]/i.test(system),'Не удалось проверить окно Python.')
  const executable=path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe')
  return new Promise((resolve,reject)=>{
    execFile(executable,['-NoLogo','-NoProfile','-NonInteractive','-Command',probe],{
      windowsHide:true,shell:false,timeout:10000,maxBuffer:8192,signal,
      env:{SystemRoot:system,FREE_CODE_WINDOW_PID:String(pid)}
    },(error,stdout)=>{
      if(signal.aborted) reject(signal.reason)
      else if(error || stdout.trim()!=='ready') reject(Error('Не удалось подтвердить появление окна Python. Проверьте запуск скрипта и зависимости.'))
      else resolve()
    })
  })
}

export class PythonWindows {
  #items=new Map()
  #closed=false

  get active() { return this.#items.size>0 }

  status(projectId) {
    const item=this.#items.get(projectId)
    if(!item) return null
    return {path:item.path,started:item.started,windowVerified:item.windowVerified}
  }

  async plan(ctx,request) {
    check(process.platform==='win32','Открытие окна Python поддерживается только в Windows.')
    check(!this.#closed,'Приложение закрывается.')
    check(request && Object.keys(request).length===1 && Object.hasOwn(request,'path') &&
      typeof request.path==='string' && /\.py$/i.test(request.path),'Укажите только относительный путь к файлу .py в проекте.')
    splitPath(request.path)
    const interpreter=await pythonExecutable(ctx.root)
    check(interpreter,'Не найден локальный Python в PATH. Псевдонимы Microsoft Store пропущены.')
    try { return await pythonPlan(ctx,{input:request.path,interpreter}) }
    catch(error) {
      // Filesystem errors can include the user's absolute project path.
      if(error.code && error.path) throw Error('Файл программы или интерпретатор Python недоступен.')
      throw error
    }
  }

  #release(item) {
    clearInterval(item.guard)
    if(this.#items.get(item.id)===item) this.#items.delete(item.id)
  }

  async #halt(item,reason) {
    if(item.stopping) return item.stopping
    clearInterval(item.guard)
    item.controller.abort(reason)
    item.stopping=Promise.resolve().then(()=>item.child && stop(item.child)).finally(()=>this.#release(item))
    return item.stopping
  }

  async stop(projectId) {
    const item=this.#items.get(projectId)
    if(!item) return false
    await this.#halt(item)
    return true
  }

  async close() {
    this.#closed=true
    await Promise.all([...this.#items.values()].map(item=>this.#halt(item)))
  }

  async start(ctx,plan,assertAccess) {
    const id=ctx.projectId
    check(!this.#items.has(id),'Окно Python уже запущено в этом проекте. Сначала закройте его.')
    const item={id,path:plan?.request?.input,started:false,windowVerified:false,controller:new AbortController()}
    // Reserve the project before the first await to prevent two approved
    // requests from launching concurrent copies of the same script.
    const signal=AbortSignal.any([ctx.signal,item.controller.signal])
    this.#items.set(id,item)
    try {
      signal.throwIfAborted()
      assertAccess()
      const current=await this.plan(ctx,{path:item.path})
      check(isDeepStrictEqual(current,plan),'Скрипт или интерпретатор Python изменился. Подтвердите запуск заново.')
      signal.throwIfAborted()
      assertAccess()
      const env=processEnvironment()
      env.PYTHONUTF8='1'
      env.PATH=[path.dirname(current.binary.file),env.PATH].join(path.delimiter)
      // The assistant's signal governs startup only. The project owns the
      // window afterwards and keeps checking its independent access policy.
      const child=item.child=spawn(current.binary.file,current.args,{
        cwd:current.cwd,env,windowsHide:true,shell:false,detached:false,stdio:'ignore'
      })
      child.once('error',()=>item.controller.abort(Error('Не удалось запустить Python.')))
      child.once('exit',code=>{
        item.controller.abort(Error('Python завершился до подтверждения окна. Код выхода '+(code??'не получен')+'.'))
        this.#release(item)
      })
      await once(child,'spawn',{signal})
      item.started=true
      item.guard=setInterval(()=>{
        try { assertAccess() }
        catch(error) { void this.#halt(item,error) }
      },1000)
      await ready(child.pid,signal)
      signal.throwIfAborted()
      assertAccess()
      item.windowVerified=true
      return this.status(id)
    } catch(error) {
      const reason=signal.aborted?signal.reason:error
      await this.#halt(item,reason)
      throw reason
    }
  }
}
