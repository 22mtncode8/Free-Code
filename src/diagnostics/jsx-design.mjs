import { noPageArtwork } from '../site-art-intent.mjs'

const visual=/интерфейс|страниц|сайт|каталог|галере|витрин|лендинг|макет|дизайн|нарисуй|\b(?:ui|page|site|website|catalog(?:ue)?|gallery|storefront|layout|design|draw|illustrate)\b/iu
const reusable=/\.map\s*\(\s*(?:\([^()]{1,120}\)|[\w$]+)\s*=>\s*\(?\s*<([A-Z][\w$]*)\b/g
const component=/\b(?:function\s+|(?:const|let)\s+)([A-Z][\w$]*)\s*(?:\(|=)/g

export function visualFile(path,task) {
  return /\.[jt]sx$/i.test(path) && !/\.(?:test|spec|stories)\.[jt]sx$/i.test(path) && visual.test(task)
}

function itemArt(task) {
  return /\bSVG\b/i.test(task) && /кажд|для всех|\b(?:each|every|per item)\b/iu.test(task) &&
    !/одинаков|один и тот же|без SVG|не рисуй|\b(?:same|identical|without SVG|no SVG|do not draw)\b/iu.test(task) && !noPageArtwork(task)
}

export function jsxDirection(path,task) {
  if (!visualFile(path,task)) return ''
  return 'Choose a composition and typography specific to the subject. Check 320px and keyboard use. Style form fields explicitly when using standalone CSS. Utility classes require a loaded stylesheet. Wire controls to visible results and omit unrequested actions. Never invent checkout, stock, ratings or contact details. If the task is informational, keep it that way.'+
    (itemArt(task)?' Draw recognizable, distinct SVG silhouettes for each item. Use a single reusable drawing function with a few data-driven curves and primitives. Avoid long coordinate lists and repeated markup. Color alone is insufficient. Keep SVG IDs unique per instance. With no requested count use a small representative set covering every filter. Aim for under 6500 characters of complete source.':'')
}

// Only inspect a single text field and a flat, literal React style map.
// Ignore quoted examples and comments without shifting source positions.
function fieldAndStyleHints(source,hint) {
  if(!/<input\s|\bconst\s+styles\b/.test(source))return
  // Consume unfinished strings through EOF as well, so escaped quotes in
  // a truncated draft cannot restart a scan at each character.
  const code=source.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|(['"\x60])(?:\\[\s\S]|(?!\1)[^\\])*(?:\1|\\?$)/g,
    token=>/^(["'])(?:text|search|none|0)\1$/.test(token)?token:' '.repeat(token.length))
  const fields=[...code.matchAll(/<input\s(?:=>|[^<>]){0,1024}?\/>/g)]
  let inputStyle
  if(fields.length===1) {
    const field=fields[0][0]
    const text=!/\stype\s*=/.test(field) || /\stype\s*=\s*['"](?:text|search)['"]/.test(field)
    if(text && !/\.\.\.|\s(?:disabled|hidden|aria-hidden)\b/.test(field)) {
      if(/\splaceholder\s*=/.test(field) && !/\s(?:aria-label(?:ledby)?|title|id|ref)\s*=/.test(field) && !/<label\b/i.test(code))
        hint('jsx-input-label',fields[0].index,'A placeholder disappears during typing. Check for an accessible name and add a label or aria-label if missing.')
      if(!/\sclassName\s*=/.test(field) && !/:focus|onFocus|onBlur|\.(?:css|scss|less)\b/i.test(source))
        inputStyle=field.match(/\sstyle\s*=\s*\{\s*styles\.(\w+)\s*\}/)?.[1]
    }
  }
  const maps=[...code.matchAll(/\bconst\s+styles\s*=\s*\{/g)]
  if(maps.length!==1)return
  const used=new Set([...code.matchAll(/\sstyle\s*=\s*\{\s*styles\.(\w+)\s*\}/g)].map(m=>m[1]))
  const entry=/\s*(?:\}|(\w+)\s*:\s*\{([^{}]*)\}\s*(?:,|(?=\})))/y
  entry.lastIndex=maps[0].index+maps[0][0].length
  const seen=new Set()
  let duplicate,input
  for(;;) {
    const match=entry.exec(code)
    if(!match)return // Nested, computed or unfinished map, defer to the compiler.
    const key=match[1]
    if(!key)break
    if(!used.has(key))continue
    if(seen.has(key))duplicate??=match
    if(key===inputStyle)input=match
    seen.add(key)
  }
  if(input && /(?:^|,)\s*outline\s*:\s*(?:0|['"](?:none|0)['"])\s*(?:,|$)/.test(input[2]))
    hint('jsx-input-focus',input.index+input[0].indexOf('outline'),'The text field removes its focus outline. Keep the browser outline or supply an equally visible keyboard focus style.')
  if(duplicate)
    hint('jsx-style-key',duplicate.index+duplicate[0].indexOf(duplicate[1]),'The second styles.'+duplicate[1]+' overrides the first. Give distinct roles separate names and check their JSX references.')
}

// Advisory only. Never run or rewrite the JSX.
export function jsxDesignHints(path,task,source) {
  if (!visualFile(path,task) || source.length>65536) return []
  const issues=[]
  const hint=(code,at,message)=>issues.push({code,line:source.slice(0,at).split('\n').length,message})
  const start=source.search(/<svg\b/)
  const end=source.indexOf('</svg>',start)
  if (start>=0 && end>start && !/<svg\b/.test(source.slice(start+4))) {
    const before=source.slice(0,start)
    const owner=[...before.matchAll(component)].at(-1)?.[1]
    const repeated=owner && [...source.matchAll(reusable)].some(m=>m[1]===owner)
    const inline=/\.map\s*\([^;<>]{1,140}=>\s*\(?\s*(?:<[a-z]\w*\b[^<>]*>\s*){0,3}$/.test(before.slice(-480))
    if (repeated || inline) {
      const art=source.slice(start,end)
      // Gradient stops may be personalized even when every outline is fixed.
      const shapes=art.replace(/<stop\b[^<>]*>/g,'')
      if (itemArt(task) && /<(?:path|circle|rect|ellipse|polygon|line|polyline)\b/.test(shapes) &&
          !/\b(?:d|points|[xy][12]?|width|height|cx|cy|r[xy]?|transform|style|className|viewBox)\s*=\s*\{|\?|\.\.\.|>\s*\{|<[A-Z]|<use\b/.test(shapes)) {
        hint('jsx-static-art',start,'List items appear to share fixed SVG geometry. Check the requested subjects and vary the silhouette and details by item, beyond color.')
      }
      if (/\sid\s*=\s*['"][^'"]+['"]/.test(art)) {
        hint('jsx-repeated-id',start,'A literal SVG id may repeat in the list. Use a unique id per instance and update its references, or remove unused definitions.')
      }
    }
  }
  // A class shared by all instances is not a unique identifier for a
  // gradient. Only flag the concrete case where the prop is a literal in a loop.
  const id=source.search(/\sid\s*=\s*\{\s*\x60[^\x60$]{0,60}\$\{\s*className\s*\}[^\x60$]{0,60}\x60\s*\}/)
  if(id>=0 && source.includes('<svg') && /\.map\s*\([\s\S]{1,950}?<[A-Z][\w$]*\b[^<>]{0,300}\bclassName\s*=\s*['"]/.test(source))
    hint('jsx-shared-class',id,'An SVG id based on a constant class can collide across instances. Use React.useId inside each drawing and update its url references.')
  if(!/\b(?:alert|popup)\b|уведомлен|всплывающ|диалогов|сообщени/iu.test(task)) {
    const onlyNotice=source.search(/<button\b[^<>]{0,300}\sonClick\s*=\s*\{\s*\(\s*\)\s*=>\s*(?:window\.)?alert\([^()]{0,220}\)\s*\}/)
    if(onlyNotice>=0)hint('jsx-alert',onlyNotice,'The button only shows an alert. If the task requires a real action, implement it with visible state. Otherwise remove the extra control.')
  }
  if (!/<form\b|\.addEventListener\s*\(|\basChild\b|\.closest\s*\(/.test(source)) {
    for (const button of source.matchAll(/<button\b([^<>]{0,480})>[^<>{}]{1,100}<\/button\s*>/g)) {
      if (/\s(?:on[A-Z]\w*|ref|form\w*|disabled|aria-disabled|popoverTarget|commandFor)\b|\.\.\./.test(button[1])) continue
      hint('jsx-button',button.index,'A button has no apparent action. Check for delegation. Remove unrequested buttons. For requested actions implement visible state changes. A log or alert alone is insufficient.')
      break
    }
  }
  fieldAndStyleHints(source,hint)
  return issues
}
