import { Script } from 'node:vm'
import { checkSyntax } from '../diagnostics/syntax.mjs'
import { readSmall } from '../paths.mjs'
import { check, string } from '../validate.mjs'

const kindOf = path => /\.html?$/i.test(path) ? 'html' : /\.[cm]?js$/i.test(path) ? 'javascript'
  : /\.json$/i.test(path) ? 'json' : null
const template = /<%|<\?php|\{%|\{\{/
const external = /^(?:https?:)?\/\//i
const remoteStyle = /(?:url\(\s*|@import\s+)["']?(?:https?:)?\/\//i
const maxIssues = 16
const maxScripts = 64
const maxModules = 8
const templateWarning='Проверьте JavaScript после подстановки переменных шаблона.'

function templateAt(source,line,column) {
  if (!template.test(source)) return false
  const text=source.split('\n')[line-1] || ''
  return template.test(column ? text.slice(Math.max(0,column-3),column+4) : text)
}

function syntaxMessage(column,offset) {
  return 'Ошибка синтаксиса JavaScript.'+(column?' Столбец '+(column+offset)+'.':'')
}

// Compilation checks syntax only. Never run the script or copy source text
// (including V8's code frame and potentially sensitive values) into the report.
function javascript(source,line,report,mode,offset=0) {
  const inline=mode==='inline' || mode==='module'
  const format=mode==='module' || mode==='mjs'?'module':mode==='cjs'?'commonjs':null
  const defer=type=>{
    if (report.pending.length<maxModules) report.pending.push({source,line,type,inline,offset})
    else if (!report.skipped) {
      report.skipped=true
      report.warn('script-limit',line,'Проверены только первые '+maxModules+' модулей JavaScript.')
    }
  }
  if (report.pending && format) return defer(format)
  try { new Script(source,{filename:'check.js',lineOffset:line-1}) }
  catch (error) {
    const position=/^check\.js:(\d+)(?:\r?\n[^\n]*\n([ \t]*)\^)?/.exec(error.stack)
    const at=Number(position?.[1]) || line
    const column=position?.[2]===undefined ? undefined : position[2].length+1
    // Native vm.Script parses classic scripts only. A module or a CommonJS
    // wrapper may be perfectly valid where classic script syntax is rejected.
    if (inline && templateAt(source,at-line+1,column)) {
      report.warn('template-unchecked',at,templateWarning)
    } else if (mode!=='inline' && /outside a module|token 'export'|await is only valid|Illegal return statement/.test(error.message)) {
      if (report.pending) return defer(/Illegal return statement/.test(error.message)?'commonjs':'module')
      report.warn('module-unchecked',at,'Проверьте синтаксис модуля в его среде сборки.')
    } else {
      report.error('js-syntax',at,syntaxMessage(column,at===line?offset:0))
    }
  }
}

function attributes(text) {
  const attrs=Object.create(null)
  const pattern=/([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  for (const [,name,a,b,c] of text.matchAll(pattern)) attrs[name.toLowerCase()]=(a??b??c??'').trim()
  return attrs
}

// Walk the document once. Skip comments, raw-text elements and templates so a
// string containing a tag cannot masquerade as an actual control or end tag.
export function* htmlTags(source) {
  const tags=/<(?:!--|(\/?)([a-z][\w:-]*)(?=[\s/>]|$))/gi
  const endTag=/(?:[^"'>]|"[^"]*"|'[^']*')*>/y
  const raw={script:/<\/script\s*>/gi,style:/<\/style\s*>/gi,textarea:/<\/textarea\s*>/gi,title:/<\/title\s*>/gi}
  let match,depth=0
  while ((match=tags.exec(source))) {
    if (!match[2]) {
      const end=source.indexOf('-->',tags.lastIndex)
      if (end===-1) break
      tags.lastIndex=end+3
      continue
    }
    const name=match[2].toLowerCase()
    endTag.lastIndex=tags.lastIndex
    const tag=endTag.exec(source)
    if (!tag) break
    tags.lastIndex=endTag.lastIndex
    if (name==='template') {
      depth=Math.max(0,depth+(match[1]?-1:1))
      continue
    }
    if (match[1]) {
      if (!depth) yield {name,start:match.index,end:endTag.lastIndex,closing:true}
      continue
    }
    let body=''
    if (Object.hasOwn(raw,name)) {
      const close=raw[name]
      close.lastIndex=tags.lastIndex
      const end=close.exec(source)
      if (!end) {
        if (!depth) yield {name,start:match.index,unclosed:true}
        break
      }
      body=source.slice(tags.lastIndex,end.index)
      tags.lastIndex=close.lastIndex
    }
    if (depth) continue
    yield {name,start:match.index,end:endTag.lastIndex,attributes:attributes(tag[0]),body,raw:Object.hasOwn(raw,name)}
  }
}

function html(source,{document,standalone,linkedIds},report) {
  const {warn,error}=report
  const ids=new Set(), anchors=new Set(), links=[], inactive=[]
  let line=1, cursor=0, lineStart=0, root=0, closed=false, viewport=false
  let scripted=false, scripts=0, inForm=false
  const lineAt=offset=>{
    for (;cursor<offset;cursor++) if (source[cursor]==='\n') { line++; lineStart=cursor+1 }
    return line
  }
  for (const tag of htmlTags(source)) {
    const {name,start,end,attributes:a,body}=tag
    const at=lineAt(start)
    if (tag.unclosed) {
      error('unclosed-tag',at,'Закройте элемент <'+name+'>.')
      break
    }
    if (tag.closing) {
      if (name==='html' && root) closed=true
      if (name==='form') inForm=false
      continue
    }
    if (name==='html') { root=at; closed=false }
    if (name==='form') inForm=true
    if (name==='meta' && a.name?.toLowerCase()==='viewport') viewport=true
    if (a.id && !template.test(a.id)) {
      if (ids.has(a.id)) warn('duplicate-id',at,'Этот id уже занят. Задайте уникальный идентификатор.')
      ids.add(a.id)
    }
    if (name==='script') {
      const type=a.type?.toLowerCase().split(';')[0].trim()
      if (!type || type==='module' || /^(?:application|text)\/(?:java|ecma)script$/.test(type)) {
        scripted=true
        if (!a.src && body.trim() && report.errors.length<maxIssues) {
          if (++scripts<=maxScripts) {
            const scriptLine=lineAt(end)
            javascript(body,scriptLine,report,type==='module'?'module':'inline',end-lineStart)
          } else if (scripts===maxScripts+1) warn('script-limit',at,'Проверены только первые '+maxScripts+' встроенных скрипта.')
        }
      }
    }
    if (standalone && (external.test(a.src) || external.test(a.poster) ||
      name==='link' && external.test(a.href) && /(?:^|\s)(?:stylesheet|icon|preload|modulepreload)(?:\s|$)/i.test(a.rel) ||
      remoteStyle.test(a.style) || name==='style' && remoteStyle.test(body)))
      warn('external-resource',at,'Внешний ресурс может не загрузиться в локальном просмотре. Встройте его в страницу.')
    if (name==='img' && a.alt===undefined) warn('missing-alt',at,'Добавьте alt для изображения. Для декоративного изображения задайте alt="".')
    if (name==='a') {
      if (a.name) anchors.add(a.name)
      if (!a.onclick && a.href===undefined && (a.role==='button' || /(?:^|\s)(?:btn|button|cta)(?:\s|$)/i.test(a.class)))
        inactive.push(at)
      if (!a.onclick && a.href!==undefined && !template.test(a.href)) {
        if (/^(?:#?|javascript:\s*(?:void\s*\(\s*0\s*\))?;?)$/i.test(a.href))
          warn('placeholder-link',at,'Ссылка-заглушка. Укажите адрес или свяжите кнопку с действием.')
        else if (/^#[^/!]/.test(a.href) && !a.href.startsWith('#:~:text=')) {
          let id=a.href.slice(1)
          try { id=decodeURIComponent(id) } catch { /* Check the literal fragment. */ }
          links.push({at,id})
        }
      }
    }
    if (name==='button' && !a.onclick && !a.popovertarget && !a.commandfor &&
      (a.disabled!==undefined || a['aria-disabled']==='true' || a.type?.toLowerCase()==='button' || !inForm && !a.form))
      inactive.push(at)
    if (!tag.raw) {
      const next=source.indexOf('<',end)
      const text=source.slice(end,next<0?undefined:next).trim()
      if (/(?:ул(?:ица|\.)\s*Примерная|123 Main St(?:reet)?\b)/iu.test(text))
        warn('placeholder-address',at,'Проверьте адрес. Похоже, в тексте остался пример.')
      if (/\blorem ipsum\b/i.test(text)) warn('placeholder-copy',at,'Замените текст-заполнитель содержанием по теме.')
      if (/(?:^|[\s_-])(?:img|image|photo|picture|illustration)(?:$|[\s_-])/i.test(a.class) &&
          /^\p{Extended_Pictographic}[\p{Extended_Pictographic}\uFE0F\u200D\s]*$/u.test(text))
        warn('emoji-image',at,'В блоке изображения только эмодзи. Добавьте тематическую иллюстрацию.')
    }
  }
  if ((document || root) && !closed) error('incomplete-document',lineAt(source.length),'Нужен целый документ от <html> до </html>.')
  if (root && !viewport) warn('missing-viewport',root,'Добавьте метатег viewport для мобильных экранов.')
  for (const {at,id} of links) {
    if (id.toLowerCase()!=='top' && !ids.has(id) && !anchors.has(id))
      warn('missing-fragment',at,'У ссылки нет соответствующей цели. Проверьте href и id на странице.')
    else linkedIds?.add(id)
  }
  if (!scripted) for (const at of inactive)
    warn('inactive-control',at,'Проверьте кнопку. Она отключена либо не имеет видимого обработчика.')
}

function inspect(path,content,{document=false,standalone=false,linkedIds}={},pending) {
  const kind=kindOf(path)
  const errors=[], warnings=[]
  const add=items=>(code,line,message)=>{
    if (items.length<maxIssues) items.push({code,line,message})
  }
  const report={errors,error:add(errors),warn:add(warnings),pending}
  const source=content.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
  if (kind==='html') html(source,{document,standalone,linkedIds},report)
  if (kind==='javascript') javascript(source,1,report,path.split('.').at(-1).toLowerCase())
  if (kind==='json') {
    try { JSON.parse(source) }
    catch (error) {
      const line=Number(/\(line (\d+) column \d+\)/.exec(error.message)?.[1]) || source.split('\n').length
      report.error('json-syntax',line,'Некорректный JSON. Проверьте кавычки, запятые и парные скобки.')
    }
  }
  return {kind,errors,warnings}
}

export function inspectSource(path,content,options) {
  return inspect(path,content,options)
}

// Keep classic scripts, ordinary HTML and JSON in-process. Check each module
// separately so duplicate names in different module scopes remain valid.
export async function inspectSourceAsync(path,content,options={}) {
  options.signal?.throwIfAborted()
  const pending=[]
  const result=inspect(path,content,options,pending)
  if (!pending.length) return result
  const deadline=AbortSignal.timeout(10000)
  const signal=options.signal ? AbortSignal.any([options.signal,deadline]) : deadline
  for (const script of pending) {
    if (result.errors.length>=maxIssues) break
    const problem=await checkSyntax(script.source,script.type,signal)
    if (!problem) continue
    const line=script.line+problem.line-1
    if (script.inline && templateAt(script.source,problem.line,problem.column)) {
      if (result.warnings.length<maxIssues)
        result.warnings.push({code:'template-unchecked',line,message:templateWarning})
      continue
    }
    result.errors.push({code:'js-syntax',line,message:syntaxMessage(problem.column,problem.line===1?script.offset:0)})
  }
  result.errors.sort((a,b)=>a.line-b.line)
  return result
}

export const qualityPlugin={
  id:'quality',name:'Проверка кода и страниц',icon:'shield',category:'Разработка',
  description:'Найдите ошибки в HTML, JavaScript и JSON, пустые ссылки и пропущенные атрибуты без запуска кода.',
  instructions:'Use quality.check for a named HTML, JavaScript or JSON file. Report errors and warnings separately with file and line. This static check does not run code or verify visual layout.',
  tools:[{
    name:'quality.check',description:'Проверить HTML, JavaScript или JSON без запуска',permissions:['read'],
    args:{path:'путь к .html, .htm, .js, .cjs, .mjs или .json в проекте'},
    async run({path},ctx) {
      ctx.signal?.throwIfAborted()
      check(kindOf(string(path,'Файл',2048)),'Выберите HTML, JavaScript или JSON.')
      const bytes=await readSmall(await ctx.input(path),1024*1024)
      ctx.signal?.throwIfAborted()
      check(!bytes.includes(0),'Выберите текстовый файл UTF-8.')
      const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
      return {path,...await inspectSourceAsync(path,source,{standalone:true,signal:ctx.signal})}
    }
  }]
}
