import { exact, named, unquote } from './phrases.mjs'
import { checkEntry } from '../diagnostics/local.mjs'
import { polite } from './intent.mjs'
import { files } from '../paths.mjs'

export function sitePrompt(text) {
  return polite(text).replace(/\s+/g,' ').replace(/^(?:теперь|now),? /iu,'')
}

export function previewDeclined(text) {
  const task=sitePrompt(text)
  if (/(?:^|[\s,.:;!?])без (?:использования )?браузера(?!\p{L})|\b(?:no|without) (?:using )?(?:(?:a|the|any) )?browser\b/iu.test(task)) return true
  if (/(?:не (?:надо |нужно )?(?:обновляй|обновлять|перезагружай|перезагружать) страниц|без перезагрузки|\b(?:do not|don['’]t|never|without) (?:reload|refresh)(?:ing)?\b)/iu.test(task)) return true
  return /(?:^|[\s,.:;!?])(?:без (?:открытия|запуска|предпросмотра|превью)|не (?:надо |нужно |стоит )?(?:откры|запуска|запусти|показыва\p{L}* (?:мне )?(?:превью|предпросмотр)|покажи (?:превью|предпросмотр)))/iu.test(task)
    || /\b(?:(?:do not|don['’]t|never|no need to|without) (?:open(?:ing)?|launch(?:ing)?|preview(?:ing)?|show(?:ing)? (?:me )?(?:(?:a|the) )?preview)|(?:no|without) (?:a )?preview)\b/iu.test(task)
}

// In Russian the adjective before "site" describes a new page. An
// instrumental adjective after it often asks to restyle an existing one.
export function newPageDescription(description) {
  const rus=/^(?:(?:с нуля|без шаблон(?:а|ов)) )?(?:(?:ещ[её] один|совершенно нов(?:ый|ую)|[а-яё]{2,}(?:ый|ий|ой|ую|юю)|мини|html)(?:,? |-)){0,4}(?:(?:веб[- ]?)?сайт|лендинг|(?:веб[- ]?)?страницу)(?!\p{L})/iu.exec(description)
  if (!rus) {
    // Allow a short descriptive noun phrase, but not a different object
    // ("a logo for a website") or a reference to an existing page.
    const eng=/^((?:[a-z][a-z0-9-]* ){0,5})(?:web[- ]?(?:site|page)|site|landing page)\b/i.exec(description)
    return !!eng && !/\b(?:a|an|the|this|that|my|our|your|its|existing|current|old|previous|same|not|no|to|of|for|from|on|in|by|about|with|without|and|or|using|like|instead|as|into|is|how|template|example|sample|file|code|app|script)\b/i.test(eng[1])
  }
  if (/(?:^| )(?:текущ|существующ|предыдущ|стар|открыт|выбранн|прошл|последн)/iu.test(rus[0])) return false
  if (/^(?:с нуля|новый|новую|ещ[её] один) /iu.test(rus[0])) return true
  const tail=description.slice(rus[0].length).split(/[.!?;]/u,1)[0]
  const first=tail.replace(/^ (?:(?:более|менее|очень|чуть|немного) )?/iu,'').split(/[^\p{L}-]/u,1)[0]
  const restyle=/страницу$/iu.test(rus[0]) ? /(?:ой|ей)$/iu : /(?:ым|им)$/iu
  return !(first.length>3 && restyle.test(first)) &&
    !/(?:^| )(?:красивее|лучше|ярче|темнее|светлее|длиннее|короче|адаптивным|удобнее|современнее|шире|уже)(?!\p{L})/iu.test(tail)
}

// “Only show” limits the action, unlike a format for the reply after an edit.
export function showCodeOnly(task) {
  return /(?:^|[\s,.:;!?])(?:только покажи (?:мне )?(?:исходный )?код|only show (?:me )?(?:the )?(?:source )?code)[.!]?$/iu.test(task)
}

export function siteEditRequest(text,previous) {
  const task=sitePrompt(text).replace(/^ещ[её] /iu,'')
  if (!/^(?:доработай|доработать|улучши|переделай|исправь|обнови|измени|поменяй|добавь|убери|замени|сделай|поправь|редактируй|update|change|edit|improve|fix|add|remove|replace|redesign) /iu.test(task)
    || /(?:не (?:меняй|изменяй|трогай|сохраняй|записывай)|только (?:код|пример|план)|без (?:изменений|сохранения)|\b(?:example|without saving|do not edit)\b|https?:\/\/)/iu.test(task)
    || showCodeOnly(task) || /^сделай /iu.test(task) && newPageDescription(task.replace(/^сделай (?:мне )?/iu,''))) return false
  if (/(?:^|\s)(?:веб-?)?(?:сайт[аеу]?|страниц[уеы]|лендинг[ае]?|website|site|page)(?!\p{L})|\.html\b/iu.test(task)) return true
  if (/\breact\b|(?:^|\s)[\w./-]+\.(?:css|jsx|tsx)\b/iu.test(task) && !/^сделай (?:мне )?(?:новое )?(?:react[- ]?)?приложение/iu.test(task)) return true
  const last=previous.findLast(m=>m.role==='tool' && !m.detail.failed)
  return (last?.detail.tool==='site.open' || /\.html$/i.test(last?.detail.path)) &&
    /(?:кнопк|фон|заголов|шрифт|меню|футер|шапк|секци|цвет|дизайн|логотип|карточк|компонент|цену|стил[ьи]|\.[cm]?[jt]sx?\b|button|background|header|footer|font|heading)/iu.test(task)
}

export async function editEntry(ctx,store,text) {
  const names=[...text.matchAll(/["`«]([^"`»\r\n]+\.html)["`»]|(?:^|\s)([\p{L}\d_.\\/-]+\.html)(?=$|[\s,.!])/giu)]
  if (names.length>1) throw Error('Укажите одну HTML-страницу для правки.')
  if (names.length) return checkEntry(names[0][1] || names[0][2])
  if (/\.html\b/iu.test(text)) throw Error('Укажите путь в проекте в кавычках.')
  const last=store.lastSite(ctx.chatId)
  if (last) return checkEntry(last)
  const root=await files(ctx)
  const pages=root.filter(f=>!f.dir && /\.html$/i.test(f.name))
  const entry=pages.find(f=>/^index\.html$/i.test(f.name)) || (pages.length===1 && pages[0])
  if (entry) return checkEntry(entry.name)
  if (!pages.length) {
    const candidates=[]
    for (const dir of root.filter(f=>f.dir && /^(public|site|web|www|wwwroot|frontend|static)$/i.test(f.name))) {
      const index=(await files(ctx,dir.name)).find(f=>!f.dir && /^index\.html$/i.test(f.name))
      if (index) candidates.push(index.path)
    }
    if (candidates.length===1) return checkEntry(candidates[0])
    if (!candidates.length) {
      for (const dir of ['src','frontend/src','web/src','client/src']) {
        let list
        try { list=await files(ctx,dir) } catch (error) {
          if (error.code==='ENOENT') continue
          throw error
        }
        for (const f of list) if (!f.dir && /^(?:main|index)\.[jt]sx?$/i.test(f.name)) candidates.push(f.path)
      }
      if (candidates.length===1) return checkEntry(candidates[0])
    }
  }
  throw Error('Укажите путь к нужной HTML-странице в этом проекте.')
}

const site='(?:(?:этот |мой |наш )?(?:веб[- ]?)?сайт|(?:эту )?страницу|(?:this |the )?(?:website|site|page))'
const shot='(?:(?:сделай|пришли|покажи|отправь|скинь) (?:мне )?(?:скриншот|скрин|снимок)|(?:take|send|show) (?:me )?(?:a )?screenshot)'
const open=exact('(?:открой|запусти|open|launch) (?:мне |me )?(?:локально )?(?:'+site+'(?: '+named+')?|'+named+')(?: локально| в браузере| locally)?(?:,? (?:и |and )('+shot+')(?: сайта| страницы| работы)?)?')
const capture=exact(shot+' (?:этого сайта|сайта|страницы|результата работы|работы|of (?:this |the )?(?:site|page|website))(?: '+named+')?')

export function siteRequest(query) {
  const task=query.replace(/[.!]$/u,'')
  const script=/^(?:(?:запусти|выполни|перезапусти|run|restart) (?:проект (?:через|командой) )?)?npm (start|run dev)(?: в браузере)?$/iu.exec(task)
  if (script) return {tool:'server.run',args:{script:script[1].toLowerCase()==='start'?'start':'dev',restart:/^(?:перезапусти|restart)/iu.test(task)}}
  if (/^(?:останови|выключи|stop) (?:этот |текущий |the )?(?:проект|сервер|приложение|server|project)$/iu.test(task))
    return {tool:'server.stop',args:{}}
  if (/^(?:перезапусти|restart) (?:этот |текущий |the )?(?:проект|сервер|приложение|server|project)$/iu.test(task))
    return {tool:'server.run',args:{restart:true}}
  const projectTask=task.replace(/^(?:установи|поставь|скачай) (?:все )?(?:недостающие )?(?:зависимости|пакеты),? (?:и |затем )/iu,'')
    .replace(/ и установи (?:недостающие )?зависимости$/iu,'')
  if (/^(?:запусти|запустить|подними|стартуй|start|run) (?:мне |этот |the )?(?:сервер|серверное приложение|бэкенд|backend|server)(?: локально| в браузере)?$/iu.test(projectTask))
    return {tool:'server.run',args:{}}
  if (/^(?:запусти|открой|запустить|стартуй) (?:мне )?(?:этот |текущий |мой )?(?:react[- ]?)?(?:проект|приложение)(?: локально| в браузере)?$/iu.test(projectTask)
    || (projectTask!==task && /^(?:открой|запусти) (?:этот )?сайт(?: локально| в браузере)?$/iu.test(projectTask))
    || /^(?:install (?:missing )?dependencies and )?(?:run|start|launch) (?:the |this )?(?:react )?(?:project|app|website)(?: locally)?$/i.test(task)) {
    return {tool:'site.open',args:{capture:false,project:true}}
  }
  const match=open.exec(task), snapshot=capture.exec(task)
  if (!match && !snapshot) return null
  let path=match?.[1] || match?.[2] || snapshot?.[1]
  if (path && /^(локально|locally)$/iu.test(path) && match?.[1]) path=null
  if (path) {
    path=unquote(path)
    if (!/\.html$/i.test(path)) return null
  }
  return {tool:match?'site.open':'site.screenshot',args:{path,capture:!!(snapshot || match[3])}}
}

export function siteTarget(previous,path) {
  if (path) return {entry:checkEntry(path)}
  for (const {role,detail,content,seq} of previous.slice().reverse()) {
    if (role==='tool' && !detail.failed && ['files.create','code.edit','site.open','site.screenshot'].includes(detail.tool)
      && /\.html$/i.test(detail.path)) return {entry:checkEntry(detail.path)}
    if (role==='assistant') {
      const blocks=[...content.matchAll(/^`{3}html[ \t]*\r?\n([\s\S]*?)^`{3}[ \t]*\r?$/gim)]
      if (blocks.length===1 && /^\s*(?:<!doctype html[^>]*>\s*)?<html\b[\s\S]*<\/html>\s*$/i.test(blocks[0][1])) {
        return {entry:'site-'+seq+'/index.html',content:blocks[0][1]}
      }
    }
  }
  return {}
}
