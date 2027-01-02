import { posix } from 'node:path'
import { pluginAllowed } from '../../public/capabilities.mjs'
import { paths } from '../paths.mjs'
import { previewDeclined } from '../routing/site.mjs'
import { buildSite } from '../site-build.mjs'
import { check, string } from '../validate.mjs'
import { visitBrowser } from './browser.mjs'
import { checkEntry } from './local.mjs'
import { interactive } from './page-switch.mjs'

// One comparison per local profile, in memory only. Do not copy screenshots
// into the chat, cloud model context, Telegram, project, journal or logs.
const comparisons=new WeakMap()
const widths=[320,390,768,1440]
const permitted=(store,mode,config=store.config())=>config.mode==='agent' &&
  store.get('installed').includes('layout') && pluginAllowed(config.model,'layout') &&
  ['read','browser','launch','web'].every(key=>config.permissions[key]==='allow' ||
    mode==='manual' && config.permissions[key]==='ask')

function snapshot(entry,sources,bundle){
  const files=new Map(bundle)
  const base=posix.dirname(entry)
  for(const [name,text] of sources){
    const key=name===entry?'/':posix.relative(base,name)
    if(!key.startsWith('..') && !files.has(key))files.set(key,Buffer.from(text))
  }
  return files
}

const complete=report=>report?.ok!==null && !report?.blocked && report?.widths?.length===widths.length &&
  widths.every((width,i)=>report.widths[i].width===width && !report.widths[i].limited)

export function regressions(before,after){
  if(!complete(before) || !complete(after))return []
  const problems=[]
  if(!before.errors.length && after.errors.length)problems.push('ошибка браузера')
  for(const [i,row] of after.widths.entries()){
    const prior=before.widths[i]
    const issues=[]
    if(row.overflow>prior.overflow+1)issues.push('выход за край')
    if(row.coveredControls>prior.coveredControls)issues.push('перекрытые кнопки')
    if(row.brokenImages>prior.brokenImages)issues.push('незагруженные изображения')
    if(row.unnamed>prior.unnamed)issues.push('управление без подписи')
    if(row.lowContrast>prior.lowContrast)issues.push('слабый контраст')
    if(row.blankSvg && !prior.blankSvg || prior.svgInk>10 && !row.svgInk && row.visibleImages<=prior.visibleImages)
      issues.push('исчезла SVG-иллюстрация')
    if((row.placeholderLinks||0)>(prior.placeholderLinks||0))issues.push('пустые ссылки')
    if((row.mouseOnly||0)>(prior.mouseOnly||0))issues.push('элементы без клавиатуры')
    if(row.topClip>prior.topClip+1 || row.textOverlap>prior.textOverlap+1)issues.push('обрезка текста')
    const a=prior.visitor,b=row.visitor
    if(a?.focused && b?.focused===false && b.available)issues.push('потерян фокус Tab')
    if(a?.changed && b?.clicked && !b.changed && a.target===b.target)issues.push('кнопка перестала отвечать')
    if(issues.length)problems.push(row.width+' px · '+issues.join(', '))
  }
  return problems
}

export async function visitorCheck(api,input,signal=new AbortController().signal){
  check(input.approved===true,'Подтвердите проверку интерактивных элементов в отдельном браузере.')
  const {store}=api
  const {id,root}=store.project(input.project)
  const settings=store.config().paths || {}
  const entry=checkEntry(input.path)
  const label=string(input.label??'','Текст кнопки',100,true).trim().replace(/\s+/g,' ')
  const assertSiteAccess=()=>{
    signal.throwIfAborted()
    check(!api.maintenance && store.project(id).root===root && store.config().paths?.browserPath===settings.browserPath && permitted(store,'manual'),
      'Проверьте режим агента, плагин вёрстки и разрешения чтения, сети, браузера и запуска.')
  }
  assertSiteAccess()
  const ctx={root,projectId:id,...paths(root),signal,settings,assertSiteAccess}
  await ctx.input(entry)
  const prior=comparisons.get(store)
  const hasHistory=prior?.root===root && prior.id===id && prior.entry===entry
  if(input.history===true){
    check(hasHistory && (input.comparison===undefined || input.comparison===prior.key),
      'Сравнение больше не доступно. Хранится только последняя пара снимков текущего сеанса.')
    assertSiteAccess()
    return prior.report
  }
  return api.agent.serialized(id,signal,async()=>{
    assertSiteAccess()
    // No installation hooks or npm. Only the application's verified esbuild
    // and dependencies already present in the project can be used here.
    const bundle=await buildSite(ctx,entry)
    assertSiteAccess()
    const result=await visitBrowser(entry,ctx,bundle,label)
    assertSiteAccess()
    return {...result,hasHistory}
  })
}

export async function guardSiteEdit(scope,{store,entry,changes,sources,bundle,text,progress,warn},commit){
  const config=store.config()
  if(scope.telegram || scope.journal?.resuming || !permitted(store,'auto',config) ||
    !['high','max'].includes(config.effort) ||
    [text,config.instructions||''].some(s=>previewDeclined(s)||!interactive(s)))return commit()
  const assertSiteAccess=()=>{
    scope.signal.throwIfAborted()
    scope.assertSiteAccess()
    check(store.project(scope.projectId).root===scope.root && permitted(store,'auto'),'Права браузера изменились.')
  }
  const ctx={root:scope.root,projectId:scope.projectId,...paths(scope.root),signal:scope.signal,settings:config.paths||{},assertSiteAccess}
  let comparison
  try {
    assertSiteAccess()
    progress?.('Проверяю сайт до правки')
    const original=bundle?await buildSite(ctx,entry,sources):null
    const before=await visitBrowser(entry,ctx,snapshot(entry,sources,original))
    if(complete(before)){
      const updated=new Map(sources)
      for(const change of changes)updated.set(change.path,change.after)
      progress?.('Проверяю сайт после правки')
      const after=await visitBrowser(entry,ctx,snapshot(entry,updated,bundle))
      assertSiteAccess()
      if(complete(after)){
        const problems=regressions(before,after)
        const snapshots=before.snapshots.map(({width,before},i)=>({width,before,after:after.snapshots[i].before}))
        comparison={...after,history:true,rejected:!!problems.length,problems,snapshots}
      }
    }
  } catch {
    // Lack of a browser is not proof of a regression. Propagate a real abort
    // or revoked write access, but let a valid edit proceed with a warning.
    scope.signal.throwIfAborted()
    scope.assertSiteAccess()
  }
  const record={root:scope.root,id:scope.projectId,entry,report:comparison,key:crypto.randomUUID()}
  if(!comparison)warn?.('Не удалось полностью сравнить сайт в браузере. Проверьте результат вручную.')
  if(comparison?.rejected){
    comparisons.set(store,record)
    const error=Error('Сохранена предыдущая версия сайта. '+comparison.problems.join(' · '))
    error.siteComparison={path:entry,id:record.key}
    throw error
  }
  scope.assertSiteAccess()
  const result=await commit()
  if(comparison)comparisons.set(store,record)
  else comparisons.delete(store)
  return result
}
