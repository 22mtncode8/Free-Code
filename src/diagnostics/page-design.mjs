// Advisory evidence for a model reviewing a complete, self-contained page.
// Ignore ambiguous markup and preserve offsets when masking strings and comments.
const blank=text=>text.replace(/[^\n]/g,' ')
const cssCode=body=>body.replace(/\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?/g,blank)
const rootRule=/(?:^|})\s*(?:html|body|:root)(?:\s*,\s*(?:html|body|:root))*\s*\{([^{}]*)/gi
const width=/(?:^|;)\s*((?:min-)?width)\s*:\s*([^;]+)/gi
const hexColor=/(?:^|[;{])\s*(?:color|background(?:-color)?|border-color|stroke|fill)\s*:\s*#([a-z0-9]{1,12})\s*(?:!important\s*)?(?=[;}])/gi

function fixedWidth(css) {
  const rules=[...css.matchAll(rootRule)].filter(rule=>/(?:^|;)\s*(?:(?:min|max)-)?width\s*:/i.test(rule[1]))
  if (rules.length!==1) return
  const rule=rules[0], declarations=[...rule[1].matchAll(width)]
  if (declarations.length!==1) return
  const value=declarations[0]
  if (/^width$/i.test(value[1]) && /max-width\s*:/i.test(rule[1])) return
  const pixels=/^(\d+(?:\.\d+)?)px\s*(?:!important\s*)?$/i.exec(value[2])
  if (pixels && Number(pixels[1])>480)
    return rule.index+rule[0].indexOf('{')+1+value.index+value[0].indexOf(value[1])
}

// Restrict this hint to one simple rule for the first actual page wrapper.
// Inner artwork and explicitly sized controls often overflow on purpose.
function paddedWidth(css,html) {
  const first=/<body\b[^<>]*>\s*<(main|header|div|section|article)\b([^<>]*)>/i.exec(html)
  if (!first || /\sstyle\s*=/i.test(first[0]) || /box-sizing\s*:|@(?:supports|container|layer)\b|\\/i.test(css)) return
  const classes=/\sclass\s*=\s*["']([^"']+)["']/i.exec(first[2])?.[1]||''
  const selectors=new Set([first[1].toLowerCase(),...classes.split(/\s+/).map(c=>'.'+c)])
  const rules=[...css.matchAll(/(?:^|[{}])\s*(\.?[\w-]+)\s*\{([^{}]*)/g)].filter(m=>selectors.has(m[1]))
  if (rules.length!==1 || /@media\b/i.test(css.slice(0,rules[0].index))) return
  const rule=rules[0], body=rule[2]
  const declarations=body.split(';').map(d=>d.trim())
  const widths=declarations.filter(d=>/^width\s*:/i.test(d))
  const padding=declarations.filter(d=>/^padding\b/i.test(d))
  if (widths.length!==1 || !/^width\s*:\s*100%$/i.test(widths[0]) || padding.length!==1 ||
      declarations.some(d=>/^margin\b/i.test(d) && d.slice(d.indexOf(':')+1).includes('-')) ||
      /transform\s*:|position\s*:\s*(?:absolute|fixed)|display\s*:\s*(?:inline|none)/i.test(body)) return
  const max=declarations.find(d=>/^max-width\s*:/i.test(d))
  if (max && !/^max-width\s*:\s*(?:100%|[5-9]\d\dpx|[1-9]\d{3,4}px)$/i.test(max)) return
  if (!/^padding\s*:/i.test(padding[0])) return
  const values=padding[0].slice(padding[0].indexOf(':')+1).trim().split(/\s+/)
  const side=values[1]||values[0]
  if (values.length<=3 && /^(?:\d*\.)?\d+(?:px|rem|em|%|vw)$/i.test(side) && parseFloat(side)>0)
    return rule.index+rule[0].indexOf('{')+1+body.indexOf(widths[0])
}

const literals=/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\[\s\S]|[^`\\])*`?/g
const phoneWidth=320

// Only connect a transform to a clickable object with the same class and
// variable. Ignore arbitrary expressions, breakpoints and repeated assignments.
function displacedControl({body,start},centered) {
  const contents=new Map()
  const code=body.replace(literals,(value,index)=>{
    if (value.startsWith('/')) return blank(value)
    contents.set(index,value.slice(1,-1))
    return '@'+blank(value.slice(1))
  })
  if (/matchMedia|if\s*\([^()]{0,256}(?:innerWidth|clientWidth)|\.style\.(?:left|position|overflow)/.test(code)) return
  const values=new Map(),items=new Map()
  for (const [,name,n] of code.matchAll(/\bconst\s+(\w+)\s*=\s*(\d+(?:\.\d+)?)\s*;/g))
    values.set(name,values.has(name)?undefined:Number(n))
  for (const m of code.matchAll(/\b(\w+)\.(className|style\.transform|addEventListener)\s*(?:=|\()\s*@/g)) {
    const [,name,property]=m
    const value=contents.get(m.index+m[0].length-1)
    if (!value) continue
    const item=items.get(name)||{}
    items.set(name,item)
    if (property==='addEventListener') {
      if (value==='click') item.click=true
    } else if (property==='className') item.cls=item.cls===undefined?value:null
    else {
      if (item.offset!==undefined) { item.offset=null; continue }
      item.offset=null
      const move=/\btranslateX?\(\s*(-?\d+(?:\.\d+)?|\$\{(\w+)\})px\s*[,)]/i.exec(value)
      if (move && Math.abs(move[2]?values.get(move[2]):Number(move[1]))>phoneWidth/2) item.offset=start+m.index
    }
  }
  for (const item of items.values())
    if (item.click && item.offset && centered.has('.'+item.cls)) return item.offset
}

function clippedControl(css,start,html,scripts) {
  const roots=[...css.matchAll(rootRule)].filter(m=>/(?:^|;)\s*overflow(?:-x)?\s*:/i.test(m[1]))
  if (roots.length!==1 || css.slice(0,roots[0].index).includes('@') ||
      /scroll-snap|overflow(?:-x)?\s*:\s*(?:auto|scroll)|@(?:container|supports|layer)|\\/i.test(css)) return
  const overflow=roots[0][1].split(';').filter(d=>/^\s*overflow(?:-x)?\s*:/i.test(d))
  if (overflow.length!==1 || !/:\s*hidden\s*$/i.test(overflow[0])) return
  const controls=new Set()
  for (const m of html.matchAll(/<(?:button|input|select|a)\b([^<>]*)>/gi)) {
    if (/\s(?:style\s*=|hidden\b|type\s*=\s*['"]?hidden\b|aria-hidden\s*=\s*['"]?true\b)/i.test(m[1])) continue
    const c=/\sclass\s*=\s*["']([\w-]+)["']/i.exec(m[1])
    if (c) controls.add('.'+c[1])
  }
  const rules=new Map(),centered=new Set()
  for (const m of css.matchAll(/(?:^|[{}])([^{}]+)\{([^{}]*)(?=\})/g)) {
    const selector=m[1].trim(),body=m[2]
    if (/:(?:hover|focus|active)$/i.test(selector)) continue
    if (!/(?:^|;)\s*(?:position|left|right|inset|transform|translate|visibility|display)\s*:/i.test(body)) continue
    for (const [cls] of selector.matchAll(/\.[\w-]+/g))
      rules.set(cls,selector===cls && !rules.has(cls)?m:null)
  }
  const firstMedia=css.search(/@media\b/i)
  for (const [selector,m] of rules) {
    if (!m || (firstMedia>=0 && m.index>firstMedia) || !/(?:^|;)\s*position\s*:\s*(?:fixed|absolute)\s*(?:;|$)/i.test(m[2]) ||
        /display\s*:\s*none|visibility\s*:\s*hidden|(?:transform|translate|inset)\s*:/i.test(m[2])) continue
    if ((m[2].match(/(?:^|;)\s*(?:left|right)\s*:/gi)||[]).length!==1) continue
    const edge=/(?:^|;)\s*(?:left|right)\s*:\s*(\d+)(px|%)\s*(?:;|$)/i.exec(m[2])
    if (!edge) continue
    if (edge[2]==='%' && Number(edge[1])===50) centered.add(selector)
    if (edge[2].toLowerCase()==='px' && Number(edge[1])>=phoneWidth && controls.has(selector))
      return start+m.index+m[0].indexOf('{')+1+edge.index+edge[0].search(/left|right/i)
  }
  if (centered.size) for (const script of scripts) {
    const offset=displacedControl(script,centered)
    if (offset!==undefined) return offset
  }
}

// Ignore comments and string contents. Calls, assignments and interpolations
// in the arguments may have real effects, so only accept simple log values.
function logOnlyHandler(script) {
  const code=script.replace(literals,value=>{
    if (value.startsWith('/')) return blank(value)
    if (/^["'](?:click|input|change|toggle)["']$/.test(value)) return value
    return (value.startsWith('`') && value.includes('${')?'!':'0')+blank(value.slice(1))
  })
  const listener=/\.(addEventListener\s*\(\s*["'](?:click|input|change|toggle)["']\s*,|on(?:click|input|change|toggle)\s*=)/g
  const callback=/\s*(?:function\s*\((?:\s*[\w$]+)?\s*\)|(?:[\w$]+|\((?:\s*[\w$]+)?\s*\))\s*=>)(?:\s*(\{))?\s*console\.(?:log|info|debug)\s*\(([^(){};]*)\)/y
  for (const match of code.matchAll(listener)) {
    callback.lastIndex=match.index+match[0].length
    const logged=callback.exec(code)
    if (!logged) continue
    const args=logged[2].trim()
    if (args && !args.split(',').every(arg=>/^(?:["']\w+["']|[\w$]+(?:\.[\w$]+)*)$/.test(arg.trim()))) continue
    const tail=code.slice(callback.lastIndex).trimStart()
    if (logged[1] ? /^(?:;\s*)?\}/.test(tail) :
        match[1].startsWith('add') ? tail.startsWith(')') : !tail || tail.startsWith(';')) return match.index
  }
}

// A single direct click binding to one button class cannot reach sibling
// buttons. Do not try to resolve delegation, arbitrary code or frameworks.
function unwiredButton(html,{body,start}) {
  if (body.length>32768 || (body.match(/addEventListener/g)||[]).length!==1 ||
      (body.match(/querySelector/g)||[]).length!==1 ||
      /\bon(?:click|pointer\w+|mouse\w+|touch\w+|key\w+)\b|\.on\s*\(|\bdataset\b(?!\.\w)|[\w$]\s*\[/.test(body) ||
      /\b(?:import|eval|Function|setAttribute|getAttribute|closest|matches|dispatchEvent)\b|\.classList\.replace\b/.test(body)) return
  const fragments=[{text:html,at:0}]
  const code=body.replace(literals,(value,index)=>{
    if (/^["'](?:click|\.[\w-]+)["']$/.test(value)) return value
    // Only inspect markup directly assigned to innerHTML, including a mapped
    // list. A quoted example or an unused template is not a visible control.
    if (value.startsWith('`') && /\.innerHTML\s*=\s*(?:\w+\.map\(\s*\(?\w+\)?\s*=>\s*)?$/.test(body.slice(Math.max(0,index-160),index)))
      fragments.push({text:value.slice(1,-1),at:start+index+1})
    return blank(value)
  })
  const list=/(?:\bconst\s+(\w+)\s*=\s*)?\bdocument\.querySelectorAll\(\s*['"]\.([\w-]+)['"]\s*\)/.exec(code)
  if (!list) return
  // Rendering a list may create wrappers and mark the active tab. Skip
  // dynamic classes or any change that could affect the binding selector.
  const mutations=body.replace(/document\.createElement\(\s*['"](?:div|li|article|section)['"]\s*\)/gi,'')
    .replace(/\.className\s*=\s*['"]([\w-]+)['"]|\.classList\.add\(\s*['"]([\w-]+)['"]\s*\)/g,
      (match,assigned,added)=>(assigned||added)===list[2]?match:'')
  if (/\b(?:createElement|className)\b|\.classList\.add\b/.test(mutations)) return
  const after=code.slice(list.index+list[0].length)
  if (list[1] && !/^\s*;/.test(after)) return
  const bound=/\b(\w+)\.forEach\(\s*\(?(\w+)\)?\s*=>\s*(?:\{\s*)?\2\.addEventListener\(\s*['"]click['"]\s*,/.exec(
    list[1]?after:'direct'+after)
  if (!bound || (list[1]?bound[1]!==list[1]:bound.index!==0)) return
  const data=new Set([...code.matchAll(/\bdataset\.(\w+)/g)].map(m=>m[1]))
  let attached=false,offset
  for (const {text,at} of fragments) {
    if (/<!--|<(?:form|label|dialog|details|a|[\w]+-[\w-]+)\b|\son\w+\s*=/i.test(text)) return
    for (const tag of text.matchAll(/<([a-z][\w-]*)\b([^<>]*)>/gi)) {
      const attrs=tag[2],cls=/\sclass\s*=\s*['"]([^'"]+)['"]/i.exec(attrs)
      if (!cls) {
        if (/\sclass\s*=/i.test(attrs)) return
        continue
      }
      if (cls[1].includes('${')) return
      const button=tag[1].toLowerCase()==='button'
      if (cls[1].split(/\s+/).includes(list[2])) {
        if (!button) return
        attached=true
      } else if (button && /^[\w-]+$/.test(cls[1]) && offset===undefined) {
        // Only a class, an optional button type and unrelated data keys.
        const rest=attrs.replace(cls[0],'').replace(/\stype\s*=\s*['"]button['"]/i,'')
          .replace(/\sdata-(\w+)\s*=\s*["'][^"']*["']/gi,(attribute,key)=>data.has(key)?attribute:'')
        if (!rest.trim()) offset=at+tag.index
      }
    }
  }
  if (attached) return offset
}

// Calling a draw function from input or resize can start another permanent
// animation. Only flag a single, unconditional self-schedule at function end.
function repeatedFrames(body) {
  if (!body.includes('requestAnimationFrame')) return
  const code=body.replace(literals,blank)
  if (!/\.addEventListener\s*\(/.test(code) || /\bcancelAnimationFrame\b/.test(code) ||
      code.match(/\brequestAnimationFrame\b/g)?.length!==1) return
  const tail=/(?:^|[;{}])\s*requestAnimationFrame\s*\(\s*([a-zA-Z_]\w{0,79})\s*\)\s*(?:;\s*)?\}/.exec(code)
  if (!tail) return
  const name=tail[1],at=code.indexOf('requestAnimationFrame',tail.index)
  const declaration=new RegExp('\\bfunction\\s+'+name+'\\s*\\([^(){}]*\\)\\s*\\{').exec(code)
  if (!declaration || declaration.index>=at) return
  const draw=code.slice(declaration.index+declaration[0].length,at)
  if (/\b(?:return|throw|if)\b/.test(draw)) return
  let depth=0
  for (const token of draw) {
    if (token==='{') depth++
    if (token==='}' && --depth<0) return
  }
  if (depth) return
  const calls=new RegExp('(?:^|[;{}])\\s*'+name+'\\s*\\(\\s*\\)\\s*(?=;|\\})','g')
  if (code.match(calls)?.length>=2) return at
}

// An existing DOM element can have only one parent. This hint needs a
// new node and consecutive statements, not two branches or copied strings.
function movedListItem(body) {
  const code=body.replace(literals,blank)
  const created=new Set()
  for (const match of code.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*document\.createElement\s*\(/g))
    created.add(match[1])
  if (!created.size) return
  const consecutive=/(?:^|[;{}])\s*([\w$]+)\.append(?:Child)?\(\s*([\w$]+)\s*\)\s*;\s*([\w$]+)\.append(?:Child)?\(\s*\2\s*\)/g
  for (const m of code.matchAll(consecutive)) {
    if (created.has(m[2]) && m[1]!==m[3]) return m.index+m[0].lastIndexOf(m[3]+'.')
  }
}

// Reassigning innerHTML reparses every child and loses its JS listeners.
// Follow only direct statements in one block. The rewrite may immediately
// follow a synchronous forEach, but never assume an arbitrary callback ran.
function resetListeners(body) {
  if (body.length>32768 || !body.includes('innerHTML') || !body.includes('addEventListener')) return
  const code=body.replace(literals,value=>value.startsWith('/')?blank(value):'0'+blank(value.slice(1)))
  if (code.includes('removeEventListener')) return
  const tokens=/[{}]|(?:^|(?<=[;{}]))\s*(?:const\s+([\w$]+)\s*=\s*document\.createElement\s*\(|([\w$]+)\.addEventListener\s*\(|([\w$]+)\.append(?:Child)?\(\s*([\w$]+)\s*\)|(?:const|let|var)\s+([\w$]+))/g
  const scopes=[{nodes:new Map()}]
  for (const token of code.matchAll(tokens)) {
    const [text,created,bound,parent,child,declared]=token
    const scope=scopes.at(-1)
    if (text==='{') {
      const each=/\.forEach\(\s*(?:function\s*\([\w$,\s]*\)|(?:\([\w$,\s]*\)|[\w$]+)\s*=>)\s*$/.exec(code.slice(Math.max(0,token.index-160),token.index))
      scopes.push({nodes:new Map(),locals:each && new Set(each[0].match(/[\w$]+/g))})
    } else if (text==='}') {
      if (scopes.length===1) return
      scopes.pop()
    } else if (created || declared) {
      if (created) scope.nodes.set(created,false)
      scope.locals?.add(created || declared)
    } else if (bound && scope.nodes.has(bound)) scope.nodes.set(bound,true)
    else if (parent && scope.nodes.get(child)) {
      const end=token.index+text.length
      const rewrite=/^\s*(?:;\s*)?(\}\s*\)\s*(?:;\s*)?)?([\w$]+)\.innerHTML\s*(?:\+=|=\s*\2\.innerHTML\s*\+)/.exec(code.slice(end,end+320))
      if (rewrite && rewrite[2]===parent && (!rewrite[1] || scope.locals && !scope.locals.has(parent)))
        return end+rewrite[0].indexOf(parent+'.innerHTML')
    }
  }
}

// A direct click on one static control can be a placeholder even when
// it has a handler. Keep notices with actual details or other work intact.
function emptyAction(html,body) {
  if (body.length>32768 || /<form\b|\son\w+\s*=/i.test(html)) return
  const notice=/^(?:спасибо за (?:ваш )?интерес(?: к (?:наш[а-я]+ )?[\p{L}-]+(?: [«"][\p{L} -]{1,60}[»"])?)?|thanks? for your interest|coming soon|здесь будет (?:подробная )?информация)[.!…]*$/iu
  const code=body.replace(literals,value=>{
    if (value.startsWith('/')) return blank(value)
    if (/^["']#?[\w-]+["']$/.test(value)) return value
    return notice.test(value.slice(1,-1).trim())?'@':'0'
  })
  if ((code.match(/addEventListener/g)||[]).length!==1 ||
      /\.onclick\b|\.on\s*\(|\b(?:import|setAttribute|dispatchEvent)\b/.test(code)) return
  const direct=/\bdocument\.(getElementById|querySelector)\(\s*["'](#?)([\w-]+)["']\s*\)\.addEventListener\(\s*["']click["']\s*,/
  const listener=direct.exec(code)
  if (!listener || (listener[1]==='querySelector')!==!!listener[2]) return
  const callback=code.slice(listener.index+listener[0].length).trimStart()
  const fn=/^(?:function\s*\(\s*([\w$]*)\s*\)|(?:\(\s*([\w$]*)\s*\)|([\w$]+))\s*=>)\s*/.exec(callback)
  if (!fn) return
  const action=callback.slice(fn[0].length)
  const block=/^\{\s*(?:([\w$]+)\.preventDefault\(\s*\)\s*;\s*)?(?:window\.)?alert\(\s*@\s*\)\s*;?\s*\}\s*\)/.exec(action)
  if (block?.[1] && block[1]!==(fn[1]||fn[2]||fn[3])) return
  if (!block && !/^(?:window\.)?alert\(\s*@\s*\)\s*\)/.test(action)) return
  const matches=[...html.matchAll(/<([\w-]+)\b([^<>]*\sid\s*=\s*["']([\w-]+)["'][^<>]*)>/gi)]
    .filter(tag=>tag[3]===listener[3])
  if (matches.length!==1) return
  const tag=matches[0],attrs=tag[2]
  if (/\s(?:disabled|hidden|form|commandfor|popovertarget|aria-hidden|download)\b/i.test(attrs)) return
  if (/^button$/i.test(tag[1]) || /^a$/i.test(tag[1]) && /\shref\s*=\s*["']#?["']/i.test(attrs)) return tag.index
}

// Only flag an immediate success alert as the first action of an inline
// click/submit callback. A form, a payment page or a real response can use
// the same words without being a simulated transaction.
function unverifiedTransaction(body) {
  const handler=/(?:\.addEventListener\(\s*['"](?:click|submit)['"]\s*,|\.on(?:click|submit)\s*=)\s*(?:(?:\([^)]{0,80}\)|[\w$]+)\s*=>|function\s*\([^)]{0,80}\))\s*\{?\s*(?:window\.)?alert\(\s*$/
  for (const {index,0:message} of body.matchAll(literals)) {
    if (message.startsWith('/') || message.length>480 ||
        !/(?:бронирован|забронирован|оплат|плат[её]ж|заказ|заявк|\b(?:booking|payment|order|reservation)\b)/iu.test(message) ||
        !/(?:успешн|подтвержд[её]н|принят|оформлен|отправлен|\b(?:success(?:ful|fully)?|confirmed|placed|accepted)\b)/iu.test(message) ||
        /(?:пример|образец|демо|имитац|тестов|не |без |\b(?:sample|example|not|test|mock|demo|simulated)\b)/iu.test(message)) continue
    if (handler.test(body.slice(Math.max(0,index-260),index))) return index
  }
}

export function pageDesignHints(source) {
  if (typeof source!=='string' || source.length>131072 || !/<html\b/i.test(source) ||
      !/<\/html\s*>/i.test(source) || /<template\b|<%|<\?php|\{%|\{\{/i.test(source) ||
      (source.match(/<!--|<(?:style|script|textarea|title)\b/gi)||[]).length>96) return []
  const text=source.replace(/\r\n?/g,'\n')
  const scripts=[]
  const markup=text.replace(/<!--[\s\S]*?-->|<(script|textarea|title)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi,
    (all,name,attrs,body,index)=>{
      if (name?.toLowerCase()==='script' && !/\ssrc\s*=/i.test(attrs) &&
          (!/\stype\s*=/i.test(attrs) || /\stype\s*=\s*["']?(?:module|(?:text|application)\/javascript)\b/i.test(attrs)))
        scripts.push({body,start:index+all.indexOf('>')+1})
      return blank(all)
    })
  const hints=[]
  function add(code,at,message) {
    if (hints.length<6) hints.push({code,line:text.slice(0,at).split('\n').length,message})
  }
  const styleBlock=/<style\b[^<>]*>([\s\S]*?)<\/style\s*>/gi
  const styles=[...markup.matchAll(styleBlock)]
  const html=markup.replace(styleBlock,blank)
  const linked=/<link\b[^<>]*\bstylesheet\b|@import\b|<script\b[^<>]*\ssrc\s*=/i.test(text)
  const dynamic=/\.style\b|\.setProperty\b|\.innerHTML\b|\.createElement|\.insertAdjacentHTML|\.write\(|\.adoptedStyleSheets/i.test(text)
  const script=/<script\b/i.test(text)
  // An empty SVG can be a mount point, a CSS decoration or a spacer.
  // Only warn for explicit placeholders without drawing code.
  if (!linked && !dynamic && !/\.(?:append|prepend|replaceChildren|replaceWith|insertBefore|outerHTML)/i.test(text)) {
    for (const empty of html.matchAll(/<svg\b[^<>]*>\s*<\/svg\s*>/gi)) {
      const raw=text.slice(empty.index,empty.index+empty[0].length)
      if (!/<!--\s*(?:svg content\b|placeholder\b|todo\b|(?:add|insert) (?:your )?(?:svg|artwork|drawing)|(?:здесь|сюда) (?:будет|добавить|вставить)|заглушка)/iu.test(raw)) continue
      add('empty-vector',empty.index,'This SVG contains only a placeholder. Draw the requested subject with visible shapes. Repair matching empty illustrations on the other views too.')
    }
  }
  if (!linked && scripts.length===1) {
    const {body,start}=scripts[0]
    const frames=/<canvas\b/i.test(html)?repeatedFrames(body):undefined
    if (frames!==undefined) add('multiple-frame-loops',start+frames,
      'Calling a self-scheduling animation from multiple handlers starts extra loops. Keep one pending frame. Save the returned frame ID and cancel it before scheduling another.')
    const moved=movedListItem(body)
    if (moved!==undefined) add('moved-list-item',start+moved,
      'Appending one DOM node to two lists removes it from the first. Use one responsive list or create a fresh element with its handler for each.')
    const reset=resetListeners(body)
    if (reset!==undefined) add('reset-listeners',start+reset,
      'Rewriting innerHTML destroys the listeners on inserted children. Build the wrapper first, append the bound nodes and remove the later innerHTML rewrite.')
    const confirmation=unverifiedTransaction(body)
    if (confirmation!==undefined) add('unverified-transaction',start+confirmation,
      'This button immediately claims a transaction succeeded. Remove the unrequested action or clearly label a local simulation without claiming anything was sent.')
    const empty=emptyAction(html,body)
    if (empty!==undefined) add('empty-cta',empty,
      'This click only shows a placeholder alert. Remove the unrequested control and its listener, or show the actual requested details.')
  }
  if (!linked && scripts.length===1 && (text.match(/<script\b/gi)||[]).length===1 &&
      !/:(?:has\(|focus-within|focus\s*[+~])/.test(markup)) {
    const offset=unwiredButton(html,scripts[0])
    if (offset!==undefined) add('unwired-button',offset,
      'The only click handler targets other buttons. Connect this button to a real action or remove it if unnecessary.')
  }
  if (script) {
    // Match explicit implementation notes at the start of a script line.
    // A word like "TODO" in an example or in the UI is not evidence.
    const stub=/^[ \t]*(?:\/\/|\/\*)[ \t]*(?:todo\s*:\s*implement|(?:insert|add) (?:your )?(?:logic|code|implementation) here|(?:здесь|сюда) (?:можно |нужно )?(?:добавить|вставить|реализовать|будет) (?:логику|код|реализаци))/imu
    for (const {body,start} of scripts) {
      const marker=stub.exec(body)
      const offset=marker?.index ?? logOnlyHandler(body)
      if (offset===undefined) continue
      add('script-stub',start+offset,marker
        ? 'Unfinished script stub. Implement the requested change to the actual content, not a log, comment or class change alone.'
        : 'This event handler only logs. Implement the requested action so the control changes the visible content.')
      break
    }
  }
  if (!linked && styles.length===1 && !/<style\b[^<>]*\smedia\s*=|<(?:body|html)\b[^<>]*\sstyle\s*=/i.test(markup)) {
    const style=styles[0]
    const css=cssCode(style[1])
    const offset=clippedControl(css,style.index+style[0].indexOf('>')+1,html,scripts)
    if (offset!==undefined) add('clipped-page-content',offset,
      'Root scrolling is disabled. A fixed pixel offset may clip controls at 320px. Let controls wrap in normal flow on small screens.')
  }
  if (!linked && !dynamic) {
    const heading=/<(?:h1|main|article)\b/i.exec(html)
    if (heading && !script && !styles.some(m=>m[1].trim()) &&
        !/\sstyle\s*=|<(?:svg|canvas|pre)\b/i.test(html))
      add('missing-page-style',heading.index,'No page styles found. Add responsive inline CSS if the brief calls for a designed page.')

    const definitions=new Set([...markup.matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)].map(m=>m[1]))
    const ambiguousVars=/@property\b|var\([^()]*,\s*var\(|\\/i.test(markup)
    for (const style of styles) {
      const start=style.index+style[0].indexOf('>')+1
      const css=cssCode(style[1])
      if (styles.length===1 && !/<style\b[^<>]*\smedia\s*=/i.test(markup)) {
        const padded=paddedWidth(css,html)
        if (padded!==undefined)
          add('padded-page-width',start+padded,'At 100% width, horizontal padding may overflow a narrow viewport. Check at 320px and use box-sizing: border-box on the wrapper.')
      }
      if (styles.length===1 && !/[@\\]/.test(css) && !/<style\b[^<>]*\smedia\s*=|<(?:body|html)\b[^<>]*\sstyle\s*=/i.test(markup)) {
        const offset=fixedWidth(css)
        if (offset!==undefined)
          add('fixed-page-width',start+offset,'The page has a fixed desktop width. Allow the root to shrink at 320px and size content responsively.')
      }
      for (const color of css.matchAll(hexColor)) {
        if ([3,4,6,8].includes(color[1].length) && /^[a-f0-9]+$/i.test(color[1])) continue
        add('invalid-hex-color',start+color.index+color[0].indexOf('#'),'Invalid CSS color. Use 3, 4, 6 or 8 hexadecimal digits after #.')
        if (hints.length===6) break
      }
      if (ambiguousVars) continue
      for (const ref of css.matchAll(/\bvar\(\s*(--[\w-]+)\s*\)/gi)) {
        if (definitions.has(ref[1])) continue
        definitions.add(ref[1])
        add('missing-css-variable',start+ref.index,'A CSS variable here has no definition or fallback. Correct the name or supply its value.')
        if (hints.length===6) break
      }
    }
  }
  if (!linked && !dynamic && /<svg\b/i.test(html) && !/\.id\s*=|\.setAttribute\(/i.test(text)) {
    const ids=new Set([...html.matchAll(/\sid\s*=\s*["']?([\w.-]+)/gi)].map(m=>m[1]))
    for (const ref of html.matchAll(/(?<=\s)(?:fill|stroke|clip-path|filter|mask)\s*=\s*["']url\(\s*#([\w.-]+)\s*\)["']/gi)) {
      if (ids.has(ref[1])) continue
      ids.add(ref[1])
      add('missing-svg-target',ref.index,'This SVG url(#...) points to a missing id. Define the matching paint server, filter, mask or clip path.')
      if (hints.length===6) break
    }
  }
  if (!script && !/<picture\b/i.test(html)) {
    for (const img of html.matchAll(/<img\b[^<>]*>/gi)) {
      if (!/\ssrc\s*=\s*(["'])\s*(?:#|about:blank)?\s*\1/i.test(img[0]) ||
          /\s(?:srcset|data-[\w-]+|on\w+)\s*=/i.test(img[0])) continue
      add('empty-image',img.index,'This image has an empty source. Supply an embedded illustration or remove the empty image.')
      break
    }
  }
  return hints.sort((a,b)=>a.line-b.line)
}
