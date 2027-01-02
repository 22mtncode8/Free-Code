import { htmlTags } from '../plugins/quality.mjs'

const excluded=/^(?:head|svg|math|canvas|iframe|object|noscript|pre|code|samp)$/
const empty=/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/
const entities={amp:'&',lt:'<',gt:'>',nbsp:' ',quot:'"',apos:"'",laquo:'«',raquo:'»',mdash:'—',ndash:'–',euro:'€'}

function hidden(a) {
  return 'hidden' in a || a['aria-hidden']?.toLowerCase()==='true' ||
    /(?:^|\s)(?:hidden|sr-only|visually-hidden)(?:\s|$)/i.test(a.class) ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!\s*important\s*)?(?:;|$)/i.test(a.style)
}

function caption(text) {
  const value=text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi,(entity,key)=>{
    if (!key.startsWith('#')) return Object.hasOwn(entities,key)?entities[key]:entity
    const n=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):Number(key.slice(1))
    return n>=32 && n<=0x10ffff && !(n>=0xd800 && n<=0xdfff)?String.fromCodePoint(n):' '
  }).replace(/\s+/g,' ').trim()
  if (!value || /[<>{}\x60\\]|(?:data|javascript|file):|https?:\/\/|(?:^|\s)(?:\.\.?\/|\/\w|[a-z]:\/)|\b[\w.-]+\.(?:html?|css|js|mjs|svg|png|jpe?g|webp|gif)\b|[\w+/]{128}/i.test(value)) return
  return value
}

// Only static body text goes into the new brief. Do not copy markup, parse
// stylesheets or execute scripts. An excluded subtree stays excluded until
// its matching end tag, even when it contains more tags of the same name.
export function pageCopy(html,limit=1800) {
  if (typeof html!=='string' || html.length>262144) return ''
  const items=[]
  let inBody=false,skip='',depth=0,size=2
  for (const tag of htmlTags(html)) {
    const {name,closing,end,attributes}=tag
    if (tag.unclosed) break
    if (tag.raw) continue
    if (skip) {
      if (name!==skip) continue
      depth+=closing?-1:1
      if (depth) continue
      skip=''
    } else if (name==='body') {
      if (closing || hidden(attributes)) break
      inBody=true
    } else if (!inBody) continue
    else if (!closing && !empty.test(name) && (excluded.test(name) || hidden(attributes))) {
      if (name!=='svg' || html[end-2]!=='/') {
        skip=name
        depth=1
        continue
      }
    }
    const next=html.indexOf('<',end)
    const label=caption(html.slice(end,next<0?undefined:next))
    if (!label) continue
    const encoded=JSON.stringify(label)
    const length=encoded.length+(items.length?1:0)
    if (size+length>limit) continue
    items.push(encoded)
    size+=length
  }
  return items.length?'['+items.join(',')+']':''
}

// Only infer rows when every standalone price follows the same pattern:
// name, optional description, price. Leave mixed layouts to the label check.
function menuPrices(labels) {
  const amount=/^(?:[$€£₽]\s*\d[\d .,]*|\d[\d .,]*\s*(?:₽|€|£|\$|руб\.?|rub|usd|eur))$/
  const positions=[]
  labels.forEach((s,i)=>{ if (amount.test(s)) positions.push(i) })
  const width=positions[1]-positions[0]
  if (width!==2 && width!==3) return
  const prices=new Map()
  for (const [i,pos] of positions.entries()) {
    if (pos!==positions[0]+i*width) return
    const name=labels[pos-width+1]
    if (!name || name.length>52 || !/\p{L}/u.test(name) || /[.!?]$/.test(name) || prices.has(name)) return
    prices.set(name,labels[pos])
  }
  return prices
}

// Keep this comparison independent of the order or nesting of the new
// markup. A quoted label inside a longer description is not a product name.
// Count duplicated amounts separately. Dynamic data stays advisory.
export function changedCopy(copy,html) {
  if (!copy || typeof copy!=='string' || copy.length>1800) return false
  let items
  try { items=JSON.parse(copy) } catch { return false }
  if (!Array.isArray(items) || !items.every(s=>typeof s==='string')) return false
  const normalize=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim()
  const prior=items.map(normalize)
  const current=JSON.parse(pageCopy(html,16384)||'[]').map(normalize)
  const present=new Map()
  for (const label of current)
    present.set(label,(present.get(label)||0)+1)
  const scripts=normalize([...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(m=>m[1]).join(' '))
  for (const label of prior) {
    if (label.length<2 || label.length>52 || /[.!?]$/.test(label)) continue
    const count=present.get(label)||0
    if (count) present.set(label,count-1)
    else if (!scripts.includes(label)) return true
  }
  const before=menuPrices(prior),after=menuPrices(current)
  if (!before || !after || before.size!==after.size || [...before.keys()].some(name=>!after.has(name))) return false
  return [...before].some(([name,price])=>after.get(name)!==price)
}
