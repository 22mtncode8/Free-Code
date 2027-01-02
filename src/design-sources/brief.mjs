import { htmlTags } from '../plugins/quality.mjs'
import { sources,findItem,search,reference,iconSvg,origin } from '../../public/design-sources-lib.mjs'
import { licenses } from '../../public/design-sources-licenses.mjs'

export function notice(id,item) {
  const {name,author,license,rev,licenseFile,repo}=sources[id]
  const files=[item.file,...(item.files||[])]
  if (id==='lucide') files.push('icons/'+item.name+'.json')
  return [name+' · '+item.name,author,'https://github.com/'+repo,rev,license,origin(id,licenseFile),...files,licenses[id]].join('\n')
}

const aliases={эпл:'apple',эппл:'apple',тесла:'tesla',спотифай:'spotify',гугл:'google',нетфликс:'netflix'}
function concept(text) {
  const tokens=text.toLowerCase().split(/[^a-zа-я0-9.-]+/u)
  for (const token of tokens) {
    const item=findItem('awesome',Object.hasOwn(aliases,token)?aliases[token]:token)
    if (item && token.length>=3) return item
  }
}

function chooseIcon(text) {
  const words=text.toLowerCase().split(/[^a-zа-яё0-9-]+/u)
  const pos=words.findIndex(w=>/^(?:иконк|знач[оа]к|lucide|icons?$)/.test(w))
  if (pos<0 || words.slice(Math.max(0,pos-3),pos).some(w=>/^(?:без|не|no|without)$/.test(w))) return
  const nearby=[...words.slice(pos+1,pos+6),...words.slice(Math.max(0,pos-4),pos).reverse()]
  for (const token of nearby) {
    if (token.length<3 || /^(?:lucide|иконк|заголов|для|сайт|шапк|рядом|icon|with|for|the|hero|title)/.test(token)) continue
    const exact=findItem('lucide',token)
    if (exact) return exact
    const match=search('lucide',token,1)[0]
    if (match) return match
  }
  if (/мастерск|ремонт|workshop|repair/iu.test(text)) return findItem('lucide','wrench')
  if (/афиш|билет|concert|ticket/iu.test(text)) return findItem('lucide','ticket')
  return findItem('lucide','sparkles')
}

// All instructions come from allow-listed local strings and numeric tokens.
// No README, design description or component code enters a model prompt.
export function designBrief(text,enabled) {
  const brief=[]
  const icon=enabled.includes('lucide') && chooseIcon(text)
  const style=enabled.includes('awesome') && /референс|стил[ея]|похож|вдохнов|awesome|like |inspir|style of|reference/iu.test(text) && concept(text)
  const animate=enabled.some(id=>id==='motion'||id==='reactbits') &&
    /анимац|плавн\w* появ|motion|animate|animation|fade[- ]?in|reveal/iu.test(text) &&
    !/(?:без|не надо|no|without)\s+(?:любой\s+)?(?:анимац|эффект|движен|motion|animation)/iu.test(text)
  if (icon) brief.push('Place an empty <span data-fc-icon="'+icon.name+'"></span> beside a relevant visible label. Free Code will insert an offline Lucide SVG. Do not import icon libraries.')
  const cues=style?'Design cues only: '+reference(style,true)+'. Compose an original design. Never copy brand assets, text or pages.':''
  if (cues) brief.push(cues)
  if (animate) brief.push('Native HTML/CSS only. Free Code adds a restrained entrance to the main heading; use prefers-reduced-motion for all other effects. No imports or JSX.')
  return {icon,style,animate,cues,brief:brief.length?brief.join('\n')+'\n':''}
}

const effect='<style data-fc-reveal>@media (prefers-reduced-motion:no-preference){@keyframes fcReveal{from{opacity:.22;translate:0 .28em}to{opacity:1;translate:0 0}}h1:first-of-type{animation:fcReveal .52s cubic-bezier(.2,.8,.2,1) both}}</style>'
export function embedDesignAssets(html,assets) {
  if (!assets?.brief || typeof html!=='string') return html
  const tags=[...htmlTags(html)]
  const heading=tags.find(t=>!t.closing && t.name==='h1')
  const head=tags.find(t=>t.closing && t.name==='head')
  const end=tags.find(t=>t.closing && t.name==='body')
  if (!end) return html
  const updates=[],notices=[]
  const {icon,style,animate}=assets
  if (icon && !tags.some(t=>t.attributes?.['data-lucide']===icon.name)) {
    const markers=tags.filter(t=>t.name==='span' && t.attributes?.['data-fc-icon']===icon.name && /^\s*<\/span\s*>/i.test(html.slice(t.end,t.end+48)))
    const svg=iconSvg(icon.name)
    if (markers.length) for (const tag of markers) updates.push([tag.end,svg])
    else if (heading) updates.push([heading.end,svg+' '])
    if (updates.length) notices.push(notice('lucide',icon))
  }
  if (style) notices.push(notice('awesome',style))
  if (animate && head && heading && !tags.some(t=>t.attributes?.['data-fc-reveal']!==undefined)) {
    updates.push([head.start,effect])
    notices.push('Free Code · original CSS entrance with reduced-motion support. No third-party animation code.')
  }
  if (notices.length && !html.includes('<template id="fc-design-notices">')) {
    const content=notices.join('\n\n').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    updates.push([end.start,'\n<template id="fc-design-notices">THIRD_PARTY_NOTICES\n'+content+'</template>\n'])
  }
  for (const [at,value] of updates.sort((a,b)=>b[0]-a[0])) html=html.slice(0,at)+value+html.slice(at)
  return html
}
