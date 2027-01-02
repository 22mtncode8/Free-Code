import { htmlTags } from '../plugins/quality.mjs'

const service=/(?:google\s*fonts?|fonts\.googleapis\.com|fonts\.gstatic\.com|гугл[\s-]*фон[тс]|(?:внешн|сетев|онлайн)\p{L}* шрифт|\b(?:external|remote|hosted) (?:web )?fonts?\b)/iu
const systemOnly=/(?:без|никаких|не (?:подключай|загружай|используй)) (?:[\p{L}-]+ ){0,3}(?:шрифт|google fonts)|(?:только |используй )системн\p{L}* шрифт|\b(?:(?:system|local) fonts? only|(?:without|no|avoid|do not|don['’]t|never) (?:[\w-]+ ){0,4}fonts?\b)/iu
const connection=/^(?:https?:)?\/\/fonts\.(?:googleapis|gstatic)\.com\/?$/i
const plainLink=new Set(['href','rel','type','crossorigin','referrerpolicy','media','integrity'])
const leadingImport=/^(\s*)@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^'"\s)]+))\s*\)?\s*;/i
const words=text=>' '+text.toLowerCase().replace(/[^\p{L}\d]+/gu,' ').trim()+' '

// Keep the author's CSS font stack, including locally installed families.
// Only drop unsolicited Google Fonts stylesheets in a new standalone page.
// Icon fonts encode content and must never fall back to ordinary text.
export function offlineFonts(source,preferences,brand='') {
  if (!/fonts\.googleapis\.com\/css/i.test(source)) return source
  const local=systemOnly.test(preferences)
  if (!local && service.test(preferences)) return source
  const request=words(preferences+'\n'+brand)
  const imports=[],connections=[]
  const optional=href=>{
    if (!/^(?:https?:)?\/\/fonts\.googleapis\.com\/css2?\?/i.test(href)) return false
    const url=new URL(href.replaceAll('&amp;','&'),'https://fonts.googleapis.com')
    const families=url.searchParams.getAll('family').flatMap(value=>value.split('|'))
    return families.length && families.every(family=>{
      const name=family.split(':',1)[0].trim()
      return name && !/material|\b(?:icons?|symbols?)\b/i.test(name) && (local || !request.includes(words(name)))
    })
  }
  for (const tag of htmlTags(source)) {
    const {name,start,end,attributes:a,body}=tag
    if (name==='body' || name==='head' && tag.closing) break
    if (tag.closing || tag.unclosed) continue
    if (name==='link' && a.href && Object.keys(a).every(k=>plainLink.has(k))) {
      if (/^(?:preconnect|dns-prefetch)$/i.test(a.rel) && connection.test(a.href)) connections.push([start,end])
      if (/^stylesheet$/i.test(a.rel) && optional(a.href)) imports.push([start,end])
    }
    if (name==='style') {
      let offset=0
      while (offset<body.length) {
        const match=leadingImport.exec(body.slice(offset))
        if (!match) break
        if (optional(match[2]||match[3]||match[4])) imports.push([end+offset+match[1].length,end+offset+match[0].length])
        offset+=match[0].length
      }
    }
  }
  if (!imports.length) return source
  let result='',last=0
  for (const [start,end] of imports.concat(connections).sort((a,b)=>a[0]-b[0])) {
    result+=source.slice(last,start)
    last=end
  }
  return result+source.slice(last)
}
