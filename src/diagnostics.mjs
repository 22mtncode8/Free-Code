import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { paths, readSmall } from './paths.mjs'
import { unity } from './plugins/workbench/editors.mjs'
import { check, object, string } from './validate.mjs'
import { runScript, runUnity } from './diagnostics/commands.mjs'
import { pythonChecks } from './diagnostics/python.mjs'
import { checkEntry } from './diagnostics/local.mjs'
import { playBrowser } from './diagnostics/browser.mjs'

const configName='free-code.playtest.json'
const knownKeys=/^(?:Arrow(?:Left|Right|Up|Down)|Key[A-Z]|Space|Enter|Escape)$/
const unavailable=label=>({kind:'unavailable',label,permissions:['read']})
const prepare=ctx=>({signal:new AbortController().signal,settings:{},...paths(ctx.root),...ctx})
const scriptPlan=(kind,label,runner,extra={})=>({kind,label,permissions:['read','shell'],runner,...extra})

async function config(ctx,name,limit) {
  const data=await readSmall(await ctx.input(name),limit)
  return object(JSON.parse(data.toString('utf8').replace(/^\uFEFF/,'')))
}

function npmPlan(scripts,key) {
  const script=scripts?.[key]
  if (typeof script!=='string' || !script.trim() || /echo ["']?Error: no test specified/i.test(script)) return
  const commands={}
  for (const phase of ['pre'+key,key,'post'+key]) {
    if (typeof scripts[phase]==='string') commands[phase]=scripts[phase]
  }
  const fingerprint=createHash('sha256').update(JSON.stringify(commands)).digest('hex')
  for (const phase in commands) commands[phase]=commands[phase].slice(0,350)
  return scriptPlan(key,key==='test'?'npm test':'npm run '+key,'npm',{commands,fingerprint})
}

async function nodeTests(ctx,files,dirs) {
  const testName=name=>/^(?:test|test-.+|.+[.-]test)\.[cm]?js$/i.test(name)
  if (files.some(testName)) return true
  for (const dir of ['test','tests','src']) {
    if (!dirs.includes(dir)) continue
    const entries=await readdir(await ctx.folder(dir),{withFileTypes:true})
    if (entries.some(file=>file.isFile() && (testName(file.name) || (dir==='test' && /\.[cm]?js$/i.test(file.name))))) return true
  }
  return false
}

async function browserPlan(ctx,options={}) {
  const {entry='index.html',keys=['Space','ArrowRight','KeyW','ArrowLeft'],start='',expect='',waitMs=600}=options
  check(Object.keys(options).every(k=>['entry','keys','start','expect','waitMs'].includes(k)),'Неизвестный параметр в '+configName)
  check(Array.isArray(keys) && keys.length<=8 && keys.every(k=>typeof k==='string' && knownKeys.test(k)),'Недопустимые клавиши')
  check(Number.isInteger(waitMs) && waitMs>=100 && waitMs<=3000,'Допустимое ожидание от 100 до 3000 мс')
  string(start,'start',200,true)
  string(expect,'expect',250,true)
  const html=checkEntry(string(entry,'entry',260))
  await ctx.input(html)
  return {kind:'browser',label:'Проверка в отдельном браузере · '+html,permissions:['read','web','browser','launch'],
    entry:html,keys,start,expect,waitMs,explicitKeys:Object.hasOwn(options,'keys')}
}

async function gamePlan(ctx,files,dirs,scripts) {
  if (files.includes(configName)) {
    try { return await browserPlan(ctx,await config(ctx,configName,8192)) }
    catch (error) { return unavailable('Проверьте '+configName+'. '+error.message) }
  }
  const custom=npmPlan(scripts,'playtest')
  if (custom) return custom
  if (dirs.includes('ProjectSettings')) {
    const versionTool=unity.tools.find(t=>t.name==='unity.info')
    const info=await versionTool.run({},ctx).catch(()=>null)
    if (info) return {kind:'unity',label:'Unity '+info.version+' · PlayMode',permissions:['read','shell','launch','write'],version:info.version}
  }
  if (files.some(f=>/\.(rbxlx?|luau|project\.json|uproject|yyp|love)$/i.test(f) || f==='project.godot') || dirs.includes('roblox')) {
    return unavailable('Для этого движка не найден плейтест. Настройте npm run playtest в проекте.')
  }
  if (files.includes('index.html')) return browserPlan(ctx)
}

export async function detectChecks(context) {
  const ctx=prepare(context)
  ctx.signal.throwIfAborted()
  const entries=await readdir(await ctx.folder('.'),{withFileTypes:true})
  const files=entries.filter(item=>item.isFile()).map(item=>item.name)
  const dirs=entries.filter(item=>item.isDirectory()).map(item=>item.name)
  let scripts,invalid
  if (files.includes('package.json')) {
    try { scripts=(await config(ctx,'package.json',1024*1024)).scripts }
    catch { invalid=unavailable('Проверьте формат и размер package.json. Проверка npm недоступна.') }
  }
  let tests=npmPlan(scripts,'test')
  if (!tests && await nodeTests(ctx,files,dirs)) tests=scriptPlan('test','node --test','node')
  const python=await pythonChecks(ctx,files,dirs)
  const game=ctx.projectCheck ? npmPlan(scripts,'build') : await gamePlan(ctx,files,dirs,scripts)
  ctx.signal.throwIfAborted()
  return [tests||invalid,...python,game].filter(Boolean)
}

// The caller obtains permission for the entire plan, including script text, before this call.
// Re-discovery prevents switching the runner, arguments or project scripts after approval.
export async function runCheck(plan,context) {
  const ctx=prepare(context)
  ctx.signal.throwIfAborted()
  try {
    const current=(await detectChecks(ctx)).find(candidate=>isDeepStrictEqual(candidate,plan))
    if (!current) return {ok:null,summary:'Настройки проверки изменились. Нужно повторно согласовать запуск.'}
    let result
    if (current.kind==='unavailable') return {ok:null,summary:current.label}
    if (current.kind==='browser') result=await playBrowser(current,ctx)
    else if (current.kind==='unity') result=await runUnity(current,ctx)
    else result=await runScript(current,ctx)
    ctx.signal.throwIfAborted()
    while (Buffer.byteLength(JSON.stringify(result))>5900) result.summary=result.summary.slice(0,-201)+'…'
    return result
  } catch (error) {
    ctx.signal.throwIfAborted()
    return {ok:null,summary:'Проверка не завершена. '+String(error.message).slice(0,700)}
  }
}
