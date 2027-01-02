// An explicit request for a new single-page React site, in an empty project.
// Existing apps and requests for a component stay in the normal agent loop.
import { lstat, mkdir, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { files } from './paths.mjs'
import { check } from './validate.mjs'
import { restore } from './plugins/development.mjs'
import { reactBundle } from './react-bundle.mjs'

const stack=/\breact(?:\.js|js)?\b|(?:^|\s)реакт(?:е|а)?(?!\p{L})/iu
const start=/^(?:(?:пожалуйста|please)[, ]+)?(?:сделай|создай|разработай|собери|напиши|придумай|сверстай|make|create|build|develop|write|design)\s/iu
const goal=/сайт|страниц[аыуе]|каталог|витрин|лендинг|галере|портфолио|афиш[ауые]|дашборд|веб-приложени|\b(?:site|website|webpage|web app|dashboard|landing page|page|catalog(?:ue)?|gallery|portfolio|storefront)\b/iu
const different=/\b(?:react[ -]?(?:native|bits)|next(?:\.js)?|preact|vite|electron|svelte|vue|express|server|backend|api|npm|pnpm|typescript|tsx|tailwind\w*|bootstrap|shadcn|radix|lucide|motion|native|component|existing|router|database|file|tutorial|only code|python|html only)\b|исправ|доработ|передел|измени|существующ|вместо|компонент|настро[йи]|сервер|б[эе]кенд|баз[аыу] данных|проекте|папк[еуи]|инструкци|пример кода|только код|без (?:использования )?(?:react|реакт)|не (?:используй|на|нужен|надо)|\b(?:no|without|avoid|instead of|do not use)\s+react|\.([cm]?[jt]sx?|html?|css)\b|https?:\/\/|[?？]/iu

export function reactSiteRequest(text,preferences='') {
  return typeof text==='string' && text.length<=3000 && start.test(text.trim()) &&
    stack.test(text) && goal.test(text) && !different.test((text+'\n'+preferences).replace(/\bReact\.js\b/gi,'React'))
}

export const reactFiles=Object.freeze(['main.jsx','index.html','package.json','package-lock.json','THIRD_PARTY_NOTICES','preview.html'])
export const reactPermissions=Object.freeze(['read','write','web','launch','shell'])

export async function freshReactTarget(ctx,config,plugins,text,seq) {
  if(ctx.telegram || ctx.journal?.resuming || config.taskMode!=='normal' || config.permissions.read!=='allow' ||
    !['files','code'].every(id=>plugins.some(p=>p.id===id)) ||
    reactPermissions.some(key=>config.permissions[key]==='deny') || !reactSiteRequest(text,config.instructions))return
  if((await files(ctx)).some(entry=>entry.dir || !/^readme(?:\.md|\.txt)?$/i.test(entry.name)))return
  return {path:'react-'+seq+'/main.jsx',task:text,reactProject:true}
}

async function identity(name,folder=false) {
  const stat=await lstat(name,{bigint:true})
  check(folder?stat.isDirectory():stat.isFile(),'Объект проекта изменился.')
  return stat.dev+'-'+stat.ino+'-'+stat.birthtimeNs
}

// The directory name is generated internally from the saved user message.
// Keep every revision in a single task. A later manual change always wins.
export async function saveReactBundle(ctx,folder,bundle,create) {
  ctx.assertSiteAccess()
  check(/^react-[1-9]\d*$/.test(folder) && bundle instanceof Map && bundle.size===reactFiles.length &&
    reactFiles.every(file=>typeof bundle.get(file)==='string' && bundle.get(file).length>0 && bundle.get(file).length<=512000),
    'Сборка React неполная или слишком велика для безопасной записи.')
  const root=await ctx.folder('.')
  const target=path.join(root,folder)
  ctx.assertSiteAccess()
  await mkdir(target)
  const directory=await identity(target,true)
  const sameFolder=async()=>await ctx.folder(folder)===target && await identity(target,true)===directory
  const verifyFolder=async()=>check(await sameFolder(),'Папка проекта изменилась.')
  const saved=[]
  try {
    for(const file of reactFiles) {
      await verifyFolder()
      ctx.assertSiteAccess()
      const item=await create({path:folder+'/'+file,content:bundle.get(file)},ctx)
      const record={...item,file:path.join(target,file)}
      saved.push(record)
      await verifyFolder()
      record.id=await identity(record.file)
    }
    await verifyFolder()
    ctx.assertSiteAccess()
    return {path:folder+'/preview.html',source:folder+'/main.jsx',files:saved.map(item=>item.path)}
  } catch(error) {
    const conflicts=[]
    for(const {revision,path:name,file,id} of saved.reverse()) {
      try {
        await verifyFolder()
        check(id && await identity(file)===id,'Файл проекта изменился.')
        await restore({...ctx,signal:undefined,taskRevision:undefined},revision)
        ctx.taskRevision?.detach(revision)
      } catch {conflicts.push(name)}
    }
    if(!conflicts.length && await sameFolder().catch(()=>false))await rmdir(target).catch(()=>{})
    if(conflicts.length)throw Error('Сборка прервана. Проверьте изменённые файлы: '+conflicts.join(', '),{cause:error})
    throw error
  }
}

export function reactBuildTool(text,create) {
  return {description:'Собираю проект React',permissions:reactPermissions,
    run:async({path:name,content},scope)=>{
      scope.assertSiteAccess()
      scope.authorizeInstall()
      const title=text.match(/[«“"]([^»”"\r\n]{1,100})[»”"]/)?.[1]||'React'
      const lang=/\p{Script=Cyrillic}/u.test(text)?'ru':'en'
      const bundle=await reactBundle({source:content,lang,title,signal:scope.signal,assertSiteAccess:scope.assertSiteAccess})
      return saveReactBundle(scope,path.posix.dirname(name),bundle,create)
    }}
}
