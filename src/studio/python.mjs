import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { processEnvironment, stop } from '../diagnostics/commands.mjs'
import { pythonExecutable } from '../diagnostics/python.mjs'
import { contains, localPath, readSmall } from '../paths.mjs'
import { check, number, string } from '../validate.mjs'

const windows=process.platform==='win32'
const venvBinary=windows?'Scripts/python.exe':'bin/python'
const binaryName=windows?/^python(?:3(?:\.\d+)?)?\.exe$/i:/^python(?:3(?:\.\d+)?)?$/

async function interpreter(root,value) {
  const file=localPath(value)
  check(binaryName.test(path.basename(file))&&!/[\\/]WindowsApps[\\/]/i.test(file),'Укажите путь к интерпретатору Python.')
  const resolved=await realpath(file)
  check(path.isAbsolute(resolved) && !/^[\\/]{2}/.test(resolved) && binaryName.test(path.basename(resolved)) &&
    !/[\\/]WindowsApps[\\/]/i.test(resolved),'Нужен локальный Python.')
  const info=await stat(resolved)
  check(info.isFile() && info.size>0,'Интерпретатор Python недоступен.')
  if(contains(root,file)||contains(root,resolved)){
    const base=path.dirname(path.dirname(file))
    check(contains(root,base) && path.relative(file,path.join(base,venvBinary))==='' &&
      path.relative(base,await realpath(base))==='' &&
      (await stat(path.join(base,'pyvenv.cfg'))).isFile(),'В проекте выберите Python из виртуального окружения.')
  }
  // Do not invoke realpath(file) instead of file. A venv can point to the system Python.
  return {file,resolved,mtime:info.mtimeMs,ino:info.ino,size:info.size}
}

export async function pythonOptions(ctx) {
  const system=await pythonExecutable(ctx.root)
  const interpreters=[]
  for(const name of ['.venv','venv']){
    const file=path.join(ctx.root,name,venvBinary)
    if(await interpreter(ctx.root,file).catch(()=>null))interpreters.push(file)
  }
  if(system)interpreters.unshift(system)
  return {interpreters}
}

export async function pythonPlan(ctx,request) {
  const {input,interpreter:exe,args=[],timeout=60,cwd='.'}=request
  check(/\.py$/i.test(string(input,'Файл Python',2048)),'Выберите локальный файл .py')
  check(Array.isArray(args)&&args.length<=40,'Укажите аргументы в виде JSON-массива строк, до 40 элементов.')
  const parameters=args.map(value=>string(value,'Аргумент',1024,true))
  check(Number.isInteger(timeout),'Тайм-аут задаётся целыми секундами.')
  number(timeout,1,600)
  const script=await ctx.input(input)
  const folder=await ctx.folder(cwd)
  const binary=await interpreter(ctx.root,exe)
  const sha=createHash('sha256').update(await readSmall(script,1_000_000)).digest('hex')
  return {
    request:{input,interpreter:exe,args:parameters,timeout,cwd},
    binary,sha,cwd:folder,args:['-B','-u','-X','utf8',script,...parameters],timeout
  }
}

export async function runPython(ctx,plan,send) {
  ctx.assertSiteAccess()
  const env=processEnvironment()
  env.PYTHONUTF8='1'
  env.PATH=[path.dirname(plan.binary.file),env.PATH].join(path.delimiter)
  const child=spawn(plan.binary.file,plan.args,{cwd:plan.cwd,env,windowsHide:true,
    shell:false,detached:!windows,stdio:['ignore','pipe','pipe']})
  let reason='exit',failure,stopping,drain
  const finish=why=>{
    if(reason!=='exit')return
    reason=why
    stopping=stop(child)
  }
  const abort=()=>finish('cancel')
  const timer=setTimeout(()=>finish('timeout'),plan.timeout*1000)
  const guard=setInterval(()=>{
    try {ctx.assertSiteAccess()} catch {finish('permission')}
  },500)
  ctx.signal.addEventListener('abort',abort,{once:true})
  const max=128_000
  let length=0
  for(const type of ['stdout','stderr']){
    child[type].setEncoding('utf8').on('data',data=>{
      if(length>=max || reason!=='exit')return
      const text=data.slice(0,max-length)
      length+=text.length
      send({type,text})
      if(length===max)send({type:'stderr',text:'\n[Вывод ограничен 128 000 символами]\n'})
    })
  }
  try {
    const code=await new Promise(resolve=>{
      child.on('error',error=>{failure=error})
      child.once('exit',()=>{
        drain=setTimeout(()=>{
          child.stdout.destroy()
          child.stderr.destroy()
        },1000)
      })
      child.once('close',resolve)
    })
    await stopping
    if(failure)throw failure
    send({type:'exit',code,reason})
  } finally {
    clearTimeout(drain)
    clearTimeout(timer)
    clearInterval(guard)
    ctx.signal.removeEventListener('abort',abort)
  }
}
