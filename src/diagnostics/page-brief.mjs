import { designRequest } from '../website-design.mjs'
import { htmlTags } from '../plugins/quality.mjs'
import { changedCopy } from './page-copy.mjs'
import { wantsSwitchCheck } from './page-switch.mjs'

const blank=text=>text.replace(/[^\n]/g,' ')
const words=text=>' '+text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()+' '
const lineAt=(text,index)=>text.slice(0,index).split('\n').length

// Separate explicitly labelled controls from the possible site name.
// Other quotes stay ambiguous, even if one of them matches the title.
function quotedCopy(task) {
  const copy={names:[],slider:[],button:[]}
  for (const match of task.matchAll(/«[^«»\n]{1,60}»|„[^„“\n]{1,60}“|“[^“”\n]{1,60}”|"[^"\n]{1,60}"/g)) {
    const prefix=task.slice(Math.max(0,match.index-90),match.index)
    const role=/(?<!\p{L})(кнопк(?:а|и|у|ой|е)|ползун(?:ок|ка|ком|ке)|button|slider)(?:\s+(?:с (?:текстом|подписью)|labell?ed|named))?\s*$/iu.exec(prefix)
    if (role && /(?:без|вместо|не нужна?|не добавляй|\b(?:no|without|instead of|do not add)(?: an?)?)\s+$/iu.test(prefix.slice(0,role.index))) continue
    const kind=!role?'names':/^(?:кнопк|button)/iu.test(role[1])?'button':'slider'
    copy[kind].push(words(match[0].slice(1,-1)))
  }
  return copy
}

// Require the client's actual words plus a stray instruction naming the
// control itself. A synonym, longer call to action or nested label may be intentional.
function captionHints(source,task,copy,hints) {
  if (copy.button.length!==1 && copy.slider.length!==1) return
  if (/[»“”"]\s*(?:или|либо|or|\/)\s*[«„“"]/iu.test(task)) return
  if (/<(?:template|dialog|details)\b|\s(?:hidden|inert)\b|aria-hidden\s*=\s*['"]?true|display\s*:\s*none|visibility\s*:\s*hidden|<link\b[^>]*\bstylesheet\b|@import\b/i.test(source) ||
      /\.(?:textContent|innerText|innerHTML|outerHTML)\s*\+?=|\.replaceChildren\s*\(/i.test(source)) return
  const tags=[...htmlTags(source)].filter(t=>!t.closing && t.attributes)
  if (tags.some(t=>/^(button|slider)$/i.test(t.attributes.role) ||
      t.name==='input' && /^(button|submit|reset|image)$/i.test(t.attributes.type))) return
  const buttons=tags.filter(t=>t.name==='button')
  const ranges=tags.filter(t=>t.name==='input' && t.attributes.type?.toLowerCase()==='range')
  const id=ranges.length===1 && !('disabled' in ranges[0].attributes) && ranges[0].attributes.id
  const labels=id && tags.filter(t=>t.attributes.id===id).length===1
    ?tags.filter(t=>t.name==='label' && t.attributes.for===id):[]
  for (const [kind,items,marker] of [['slider',labels,/ ползун(?:ком|ок|ка|ке) | slider /u],['button',buttons,/ кнопк(?:ой|а|у|е|и) | button /u]]) {
    if (items.length!==1 || copy[kind].length!==1 || 'disabled' in items[0].attributes) continue
    const {name,start,end}=items[0]
    const match=/^([^<>&{}]{1,100})<\/(button|label)\s*>/i.exec(source.slice(end,end+120))
    if (match?.[2].toLowerCase()!==name) continue
    const actual=words(match[1]),[wanted]=copy[kind]
    if (wanted.length>2 && actual.includes(wanted) && marker.test(actual) && !marker.test(wanted) && !copy.names.includes(actual))
      hints.push({code:'control-caption',line:lineAt(source,start),
        message:'The '+kind+' caption repeats instructions. Use only its quoted label from the brief, keeping the control and its handler.'})
  }
}

// Only flag a name the author already identified as the title. A heading
// can also be produced by a script, so skip uncertain dynamic cases.
function tabOnly(task,names,head,body) {
  if (names.length!==1 || /во вкладке|только (?:в )?title|без (?:заголовка|названия)|\b(?:title only|tab only|no heading|no visible name)\b/iu.test(task)) return false
  const [name]=names
  const title=head.match(/<title\b[^>]*>([^<]*)<\/title\s*>/i)?.[1]
  if (name.length<=2 || !title || !words(title).includes(name) || /document\s*\.\s*title\b/i.test(body)) return false
  return !words(body.replace(/<[^<>]*>/g,' ')).includes(name) && !words(body).includes(name)
}

// Recognize only two consecutive copies of the same single-level group,
// with a hidden variant that reappears while the other is still on screen.
function duplicatedGroup(markup,source) {
  if (/<link\b[^>]*\bstylesheet\b|@import\b/i.test(source)) return
  const styles=[...source.matchAll(/<style\s*>([\s\S]*?)<\/style\s*>/gi)]
  if (styles.length!==1) return
  const css=styles[0][1].replace(/\/\*[\s\S]*?\*\//g,' ')
  if (!/@media\b/i.test(css)) return
  const display=new Map()
  for (const [,name,rule] of css.matchAll(/(?:^|[{}])\s*\.([\w-]+)\s*\{([^{}]*)/g)) {
    const d=rule.match(/(?:^|;)\s*display\s*:\s*([\w-]+)/i)?.[1]?.toLowerCase()
    if (!d) continue
    if (!display.has(name)) display.set(name,new Set())
    display.get(name).add(d)
  }
  const appears=values=>values?.has('none') && ['grid','flex','block','inline-flex','inline-grid'].some(v=>values.has(v))
  let previous
  for (const match of markup.matchAll(/<(nav|aside|div|section)\s+class\s*=\s*["']([\w-]+)["']\s*>/gi)) {
    const start=match.index+match[0].length
    const end='</'+match[1].toLowerCase()+'>'
    const sample=markup.slice(start,start+2048)
    const stop=sample.indexOf(end)
    if (stop<0) continue
    const inner=sample.slice(0,stop).replace(/\s+/g,' ').trim()
    if (/<(?:div|nav|section|aside)\b/i.test(inner) || (inner.match(/<button\b/gi)||[]).length<2) continue
    const values=display.get(match[2])
    if (previous?.inner===inner && !markup.slice(previous.end,match.index).trim() &&
        (appears(values) && !previous.values?.has('none') || appears(previous.values) && !values?.has('none'))) return match.index
    previous={inner,values,end:start+stop+end.length}
  }
}

const factKinds=[
  /(?<!\p{L})дат[аыуе](?!\p{L})|\bdates?\b/iu,
  /(?<!\p{L})(?:час[ыа]|время)(?!\p{L})|\b(?:time|hours)\b/iu,
  /(?<!\p{L})адрес[ауы]?(?!\p{L})|\baddress\b/iu,
  /(?<!\p{L})(?:цен[аыуе]|стоимость)(?!\p{L})|\b(?:prices?|cost)\b/iu
]

// Only diagnose adjacent, explicitly labelled fields for two different
// requested facts. A quoted business name is not an instruction to add a form.
function editableFacts(task,markup,source) {
  const brief=task.replace(/«[^«»\n]*»|„[^„“\n]*“|“[^“”\n]*”|"[^"\n]*"/g,' ')
  if (!/\d/.test(brief) || !/покажи|укажи|отобрази|размести|\b(?:show|display|list|include)\b/iu.test(brief) ||
      /(?<!\p{L})форм(?:а|у|е|ы|ой)(?!\p{L})|запис|брони|заказ|выб[еио]|редакт|ввод|введ|фильтр|поиск|подпис|калькулят|интерактив|переключ|нажати|клик|регистрац/iu.test(brief) ||
      /\b(?:forms?|book\w*|reserv\w*|order\w*|select\w*|choos\w*|pick\w*|edit\w*|input\w*|enter|filter\w*|search\w*|subscr\w*|calculat\w*|interactive|switch\w*|click\w*|register\w*|sign up)\b/i.test(brief)) return
  const requested=factKinds.filter(kind=>kind.test(brief))
  if (requested.length<2 || /<(?:form|fieldset|button|textarea|template|dialog)\b|\shidden\b|aria-hidden\s*=\s*['"]?true/i.test(markup) ||
      /display\s*:\s*none|visibility\s*:\s*hidden|<link\b[^>]*\bstylesheet\b|@import\b/i.test(source)) return
  const body=markup.replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>|<option\b[^<>]*>[^<>]*<\/option\s*>|<\/select\s*>/gi,blank)
  if (/\d/.test(body.replace(/<[^<>]*>/g,' '))) return
  let prior
  for (const match of body.matchAll(/<label\b[^<>]*>\s*([^<>]{1,60})<\/label\s*>\s*(<(?:input|select)\b[^<>]*>)/gi)) {
    const [,label,field]=match
    const kind=requested.find(pattern=>pattern.test(label))
    const type=field.match(/\stype\s*=\s*["']?([\w-]+)/i)?.[1]
    if (!kind || /\s(?:readonly|disabled|hidden)\b/i.test(field) ||
        type && !/^(?:text|number|time|date|datetime-local)$/i.test(type)) continue
    if (prior && prior.kind!==kind && !body.slice(prior.end,match.index).trim()) return prior.offset
    const end=match.index+match[0].length
    prior={kind,end,offset:end-field.length}
  }
}

// A small author sometimes puts the brief itself under "About". Match
// long runs from the private implementation notes, never the subject,
// image descriptions or wording supplied by the user.
function copiedNotes(markup,task,notes) {
  if (!notes?.length) return
  const requested=words(task)
  const phrases=new Set()
  for (const note of notes) {
    const parts=words(note).trim().split(' ')
    for (let i=0;i+10<=parts.length;i++) {
      const phrase=' '+parts.slice(i,i+10).join(' ')+' '
      if (phrase.length>42 && !requested.includes(phrase)) phrases.add(phrase)
    }
  }
  if (!phrases.size) return
  for (const match of markup.matchAll(/>([^<>]{40,})</g)) {
    const text=words(match[1])
    for (const phrase of phrases) if (text.includes(phrase)) return match.index
  }
}

export function pageBriefHints(source,task,design) {
  if (source.length>131072 || !designRequest({path:'index.html'},task)) return []
  const clean=source.replace(/<!--[\s\S]*?(?:-->|$)/g,blank)
  const html=clean.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi,blank)
  const body=/<body\b[^>]*>/i.exec(html)
  if (!body || !/<\/body\s*>/i.test(html)) return []
  const hints=[]
  const copy=quotedCopy(task)
  if (tabOnly(task,copy.names,html.slice(0,body.index),html.slice(body.index+body[0].length))) {
    hints.push({code:'name-only-in-title',line:lineAt(source,body.index),
      message:'The requested site name appears only in the browser title. Show it verbatim in a visible heading on the first screen.'})
  }
  captionHints(clean,task,copy,hints)
  const markup=html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,blank)
  if (design?.copy && changedCopy(design.copy,clean)) {
    hints.push({code:'copy-changed',line:lineAt(source,body.index),
      message:'The new design is missing a previous label or amount. Compare the original copy in order. Keep the original item names and their prices verbatim.'})
  }
  // Avoid guessing about CSS tabs, native controls, linked subpages or
  // scripts. Multiple hash links alone cannot implement a data filter.
  if (wantsSwitchCheck(task) && !/<(?:script|input|select|details|form|dialog)\b|\son\w+\s*=|:(?:target|checked|has|focus)\b|\bpopover(?:target)?\b/i.test(clean)) {
    const links=[...markup.matchAll(/<a\b[^<>]*\shref\s*=\s*(["'])(.*?)\1/gi)]
    if (links.length>=2 && links.every(m=>m[2].trim().startsWith('#'))) {
      hints.push({code:'missing-switch',line:lineAt(source,links[0].index),
        message:'The requested data switch has only anchor links. Implement working buttons with a handler to change the displayed data for every choice and to restore the initial list.'})
    }
  }
  const copied=copiedNotes(markup,task,design?.authorNotes)
  if (copied!==undefined) {
    hints.push({code:'author-notes',line:lineAt(source,copied),
      message:'The page repeats private design instructions. Replace that passage with original visitor copy about the subject, without describing the layout.'})
  }
  const editor=editableFacts(task,markup,clean)
  if (editor!==undefined) {
    hints.push({code:'editable-facts',line:lineAt(source,editor),
      message:'The brief asks to display fixed details. Replace the unrequested editable fields with visible text showing the supplied values on load. Remove any scripts that depend on those fields.'})
  }
  const duplicate=duplicatedGroup(markup,clean)
  if (duplicate!==undefined) {
    hints.push({code:'duplicate-responsive-controls',line:lineAt(source,duplicate),
      message:'Adjacent copies of the same controls can appear together on mobile. Keep one responsive group with working handlers for all widths.'})
  }
  return hints
}
