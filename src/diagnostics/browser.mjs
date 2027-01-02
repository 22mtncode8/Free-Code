import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { page, shutdownWorkbench } from '../plugins/workbench/browser.mjs'
import { serveGame } from './local.mjs'
import { probeSwitches } from './page-switch.mjs'
import { probeCanvasLight } from './page-light.mjs'
import { inspectVisitor } from './page-visitor.mjs'
import { inspectSvg } from './page-svg.mjs'

// Sent as a fixed function to a CDP isolated world. Configuration is passed as values.
function inspectGame(start,expect) {
  const box=el=>{
    if (!el) return null
    const {left,top,width,height}=el.getBoundingClientRect()
    const x=left+width/2,y=top+height/2
    if (!width || !height || x<0 || y<0 || x>=innerWidth || y>=innerHeight) return null
    const hit=document.elementFromPoint(x,y)
    return hit && el.contains(hit) ? {x,y} : null
  }
  const body=(document.body?.innerText||'').trim()
  const canvas=[...document.querySelectorAll('canvas')].find(el=>box(el))
  const play=/^(?:▶\s*)?(?:играть|начать(?: игру)?|старт|вперёд|play(?: now)?|start(?: game)?|begin|spielen|jugar|jouer)[! ▶]*$/i
  const button=start ? document.querySelector(start) : document.querySelector('[data-playtest-start]') ||
    [...document.querySelectorAll('button,[role="button"]')].find(el=>box(el) && play.test((el.innerText||el.getAttribute('aria-label')||'').trim()))
  return {ready:document.readyState==='complete',button:box(button),canvas:box(canvas),text:body.slice(0,300),
    matches:!expect||body.includes(expect),game:!!(canvas||button||document.querySelector('[data-game]')||
      /(?:score|нажмите пробел|счёт|press space|use arrow keys)/i.test(body))}
}

// Only counts, plain color pairs and structural hints leave this isolated world. Never serialize
// page text, input values, URLs, element IDs or CSS classes into the report.
function inspectLayout(draft=false,prominentArt=false,visitor=false) {
  if (document.readyState!=='complete') return {ready:false}
  const root=document.documentElement
  let overflow=Math.max(0,root.scrollWidth-root.clientWidth)
  const clipped=draft && [root,document.body].some(el=>el && ['hidden','clip'].includes(getComputedStyle(el).overflowX))
  const visibility={checkOpacity:true,checkVisibilityCSS:true}
  const overflowHints=[]
  let topClip=0,textOverlap=0
  const checkTop=(el,box)=>{
    const lost=-(box.top+scrollY)
    if (lost<6 || box.width<24 || box.height<10 || box.right<=0 || box.left>=innerWidth ||
        el.closest('[aria-hidden="true"]')) return
    // Content before the document origin is unreachable by scrolling.
    // Ignore decorations, transformed items and nested scrolling regions.
    let depth=0
    for (let node=el;node && node!==root;node=node.parentElement) {
      if (++depth>20) return
      const style=getComputedStyle(node)
      if (!['static','relative'].includes(style.position) || style.transform!=='none' ||
          node!==el && node!==document.body && style.overflowY!=='visible') return
    }
    topClip=Math.max(topClip,Math.ceil(lost))
  }
  const outside=(el,box)=>{
    if (overflowHints.length>=4 || box.left>=innerWidth || box.right<=0 ||
        box.left>=-1 && box.right<=innerWidth+1) return
    // Keep only standard element types. No custom tag names or selectors.
    const tag=el.closest('h1,h2,h3,h4,h5,h6,button,a,input,select,img,p,time,li,header,nav')?.localName
    if (!tag || overflowHints.some(item=>item.tag===tag)) return
    overflowHints.push({tag,font:Math.round(parseFloat(getComputedStyle(el).fontSize)),width:Math.ceil(box.width)})
  }
  let visibleControls=0,visibleImages=0,artSide=0
  const controls=document.querySelectorAll('img,button,summary,a[href],input,textarea,select,[role="button"],[role="link"]')
  const examples=[]
  const counts=new Map()
  let brokenImages=0,unnamed=0
  const named=el=>el.getAttribute('aria-label')?.trim() || el.getAttribute('title')?.trim() ||
    el.getAttribute('aria-labelledby')?.split(/\s+/).some(id=>document.getElementById(id)?.textContent?.trim()) ||
    (el.labels && Array.from(el.labels).some(label=>label.textContent.trim())) ||
    (el.matches('button,summary,a,[role="button"],[role="link"]') &&
      (el.innerText?.trim() || el.querySelector('img[alt]:not([alt=""])') || el.querySelector('svg title')?.textContent?.trim())) ||
    el.matches('input[type="submit"],input[type="reset"],input[type="button"][value]:not([value=""]),input[type="image"][alt]:not([alt=""])')
  for (let i=0;i<Math.min(controls.length,2000);i++) {
    const el=controls[i]
    const tag=el.matches('img,button,a,input,textarea,select')?el.localName:'[role="'+el.getAttribute('role')+'"]'
    const index=(counts.get(tag)||0)+1
    counts.set(tag,index)
    if (!el.getClientRects().length || !el.checkVisibility(visibility)) continue
    const image=el.matches('img')
    if (draft) {
      const box=el.getBoundingClientRect()
      if (box.width>0 && box.height>0) {
        if (image) {
          visibleImages++
          if (prominentArt && el.naturalWidth===512 && el.naturalHeight===512)
            artSide=Math.max(1,Math.round(Math.min(box.width,box.height)))
        }
        else visibleControls++
        if (!image || el.alt?.trim()) checkTop(el,box)
        outside(el,box)
        // Negative edges do not necessarily increase scrollWidth. Only flag
        // partially cropped buttons, excluding nested scrollers and sliders.
        if (clipped && el.matches('button,[role="button"]') && box.right>0 && box.left<innerWidth &&
            (box.left<-1 || box.right>innerWidth+1)) {
          let parent=el.parentElement
          while (parent && parent!==document.body && parent!==root && getComputedStyle(parent).overflowX==='visible')
            parent=parent.parentElement
          if (parent===document.body || parent===root)
            overflow=Math.max(overflow,Math.ceil(-box.left),Math.ceil(box.right-innerWidth))
        }
      }
    }
    if (image) {
      if (!el.complete || el.naturalWidth) continue
      brokenImages++
    } else {
      if (named(el)) continue
      unnamed++
    }
    if (examples.length<5) examples.push(tag+' №'+index+(image?' не загружено':' без подписи'))
  }
  const report={ready:true,width:innerWidth,overflow,brokenImages,unnamed,examples,limited:controls.length>2000}
  if (draft) {
    // Passive signals only. Never activate a link to check its destination.
    // An event listener installed later may still handle an empty href.
    const candidates=document.querySelectorAll('a[href],div,span,li')
    let placeholderLinks=0,mouseOnly=0
    for(let i=0;i<Math.min(candidates.length,2000);i++){
      const el=candidates[i]
      if(el.closest('[hidden],[inert],[aria-disabled="true"],[aria-hidden="true"]') || !el.checkVisibility(visibility))continue
      if(el.localName==='a'){
        const href=el.getAttribute('href').trim()
        if((!href || href==='#') && !el.matches('[onclick],[download],[role=button],[data-action]'))placeholderLinks++
      }else if(el.tabIndex<0 && !el.closest('a,button,summary,label,[tabindex="0"]') &&
          (el.matches('[onclick],[role=button],[role=tab]') || !el.childElementCount &&
            el.textContent.trim() && getComputedStyle(el).cursor==='pointer' &&
            el.matches('[data-cat],[data-filter],[data-category],[data-tab],[data-day],[data-date],[class*="filter"],[class*="tab-"]')))mouseOnly++
    }
    if(candidates.length>2000)report.limited=true
    Object.assign(report,{placeholderLinks,mouseOnly})
    // A programmatic click can tunnel through another layer. Check the
    // actual pointer target at the center without activating any control.
    let coveredControls=0
    const targets=document.querySelectorAll('button,input[type="range"],[role="button"],[role="tab"],:is(div,span,li):is([onclick],[data-date],[data-filter],[data-day],[data-category],[data-tab])')
    const modal=document.querySelector(':modal,[aria-modal="true"]:not([hidden])')
    if (!modal) {
      let scrolls=0
      const covered=(el,x,y)=>{
        const hit=document.elementFromPoint(x,y)
        return hit && !el.contains(hit) && hit.closest('label')?.control!==el
      }
      for (let i=0;i<Math.min(160,targets.length);i++) {
        const el=targets[i]
        if (el.matches(':disabled') || el.closest('[aria-disabled="true"],[inert],[hidden],[aria-hidden="true"]') ||
            !el.checkVisibility(visibility) || !el.matches('button,input[type="range"],[role="button"],[role="tab"],[onclick]') &&
            getComputedStyle(el).cursor!=='pointer') continue
        const box=el.getBoundingClientRect()
        let collapsed=false
        for(let node=el.parentElement;node && node!==document.body;node=node.parentElement){
          if(node.clientHeight===0 && ['hidden','clip'].includes(getComputedStyle(node).overflowY)){collapsed=true;break}
        }
        if(collapsed)continue
        const x=box.left+box.width/2,y=box.top+box.height/2
        if (box.width<10 || box.height<(el.localName==='input'?2:10) || x<0 || y<0 || x>=root.clientWidth) continue
        if (y<innerHeight) {
          if (covered(el,x,y)) coveredControls++
          continue
        }
        // A stage above the controls can cover a slider below the fold.
        // Probe only the document, never a nested scroller. Restore the
        // viewport synchronously before taking measurements or screenshots.
        if (scrolls>=4 || y>innerHeight*3 || scrollY!==0) continue
        let parent=el.parentElement
        while (parent && parent!==document.body && parent!==root && getComputedStyle(parent).overflowY==='visible')
          parent=parent.parentElement
        if (parent!==document.body && parent!==root) continue
        scrolls++
        try {
          window.scrollTo({top:y-innerHeight/2,behavior:'instant'})
          const moved=el.getBoundingClientRect()
          const center=moved.top+moved.height/2
          if (center>=0 && center<innerHeight && covered(el,moved.left+moved.width/2,center)) coveredControls++
        } finally { window.scrollTo({top:0,behavior:'instant'}) }
      }
    }
    report.coveredControls=coveredControls
    let textLength=0,lowContrast=0,checked=0,contrastChecked=0
    const contrastPairs=[]
    if (document.body) {
      // Conservative draft hint, not a full accessibility audit. Resolve only
      // opaque sRGB text on an explicit solid background. Skip compositing.
      const layers=new Map(),colors=new Map()
      const color=value=>{
        if (colors.has(value)) return colors.get(value)
        const rgb=/^rgb\((\d+), (\d+), (\d+)\)$/.exec(value)
        if (!rgb) return
        const channels=rgb.slice(1).map(Number)
        // https://www.w3.org/TR/WCAG22/#dfn-relative-luminance
        const [r,g,b]=channels.map(channel=>{
          const v=channel/255
          return v<=.04045?v/12.92:((v+.055)/1.055)**2.4
        })
        const result={hex:'#'+channels.map(n=>n.toString(16).padStart(2,'0')).join(''),
          luminance:.2126*r+.7152*g+.0722*b}
        colors.set(value,result)
        return result
      }
      const layer=el=>{
        if (layers.has(el)) return layers.get(el)
        layers.set(el,null)
        if (!(el instanceof HTMLElement) || el.matches('canvas,select,textarea,:disabled,[aria-hidden="true"],[aria-disabled="true"]')) return
        const s=getComputedStyle(el)
        if (s.opacity!=='1' || s.filter!=='none' || s.backdropFilter!=='none' || s.mixBlendMode!=='normal' ||
            s.maskImage!=='none' || s.clipPath!=='none' || s.backgroundImage!=='none' || s.backgroundClip==='text' ||
            s.boxShadow.includes('inset') || s.textShadow!=='none' || s.transform!=='none' ||
            ['absolute','fixed','sticky'].includes(s.position) ||
            ['::before','::after'].some(p=>!['none','normal'].includes(getComputedStyle(el,p).content))) return
        const background=color(s.backgroundColor)
        if (!background && s.backgroundColor!=='rgba(0, 0, 0, 0)') return
        const foreground=s.webkitTextFillColor===s.color && s.webkitTextStrokeWidth==='0px' && color(s.color)
        const bounds=s.overflowX!=='visible' || s.overflowY!=='visible' ? el.getBoundingClientRect() : null
        const result={background,foreground,bounds}
        layers.set(el,result)
        return result
      }
      const graphics=document.body.querySelectorAll('img,svg,canvas,video')
      const art=graphics.length<=100 && Array.from(graphics,el=>el.getBoundingClientRect())
      const contrast=(el,box)=>{
        if (!art || box.right<=0 || box.left>=innerWidth || box.bottom<=0 ||
            art.some(r=>r.left<box.right && r.right>box.left && r.top<box.bottom && r.bottom>box.top)) return
        let fg,bg,depth=0
        for (let current=el;current;current=current.parentElement) {
          if (++depth>20) return
          const paint=layer(current)
          if (!paint) return
          if (current===el) fg=paint.foreground
          bg ||= paint.background
          const r=paint.bounds
          if (r && (r.left>=box.right || r.right<=box.left || r.top>=box.bottom || r.bottom<=box.top)) return
        }
        if (!fg || !bg) return
        const ratio=(Math.max(fg.luminance,bg.luminance)+.05)/(Math.min(fg.luminance,bg.luminance)+.05)
        contrastChecked++
        const style=getComputedStyle(el)
        const size=parseFloat(style.fontSize)
        const large=size>=24 || size>=18.67 && Number(style.fontWeight)>=700
        if (ratio>=(large?3:4.5)) return
        lowContrast++
        if (contrastPairs.length<5 && !contrastPairs.some(p=>p.foreground===fg.hex && p.background===bg.hex))
          contrastPairs.push({foreground:fg.hex,background:bg.hex})
      }
      const nodes=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
      const range=document.createRange()
      const lines=new Map()
      // Unlike adjacent headings, floating panels can cover the text of
      // an unrelated block. Only count an opaque panel hit over a line.
      const coveredLine=(el,box)=>{
        const x=box.left+box.width/2,y=box.top+box.height/2
        if (modal || box.width<15 || x<0 || y<0 || x>=root.clientWidth || y>=innerHeight ||
            getComputedStyle(el).pointerEvents==='none') return
        let hit=document.elementFromPoint(x,y)
        if (!hit || el.contains(hit)) return
        for (let n=0;hit && n<10 && !hit.contains(el);n++,hit=hit.parentElement) {
          const s=getComputedStyle(hit)
          if (s.opacity!=='1' || s.mixBlendMode!=='normal' || s.filter!=='none') return
          if (!['absolute','fixed'].includes(s.position) || !color(s.backgroundColor)) continue
          const panel=hit.getBoundingClientRect()
          const overlap=Math.min(box.bottom,panel.bottom)-Math.max(box.top,panel.top)
          if (overlap>=6) textOverlap=Math.max(textOverlap,Math.round(overlap))
          return
        }
      }
      let count=0
      while (nodes.nextNode()) {
        if (++count>4000) { report.limited=true; break }
        const node=nodes.currentNode
        if (!node.parentElement?.checkVisibility(visibility)) continue
        range.selectNodeContents(node)
        const box=range.getBoundingClientRect()
        if (box.width<=0 || box.height<=0) continue
        textLength+=node.data.replace(/\s+/g,'').length
        if (checked<256 && /[\p{L}\p{N}]/u.test(node.data)) {
          checked++
          if (overflow) outside(node.parentElement,box)
          const block=node.parentElement.closest('h1,h2,h3,p,button,a[href]')
          if (block && !block.closest('[aria-hidden="true"]')) {
            if (block.matches('h1,h2,h3')) checkTop(block,box)
            if (!lines.has(block)) lines.set(block,[])
            const rects=lines.get(block)
            if (rects.length<12) {
              const added=Array.from(range.getClientRects()).slice(0,12-rects.length)
              for (const rect of added) coveredLine(node.parentElement,rect)
              rects.push(...added)
            }
          }
          contrast(node.parentElement,box)
        }
      }
      // Check adjacent blocks only. Span fragments within one heading
      // often overlap intentionally, as do full line-height boxes.
      for (const [heading,rects] of lines) {
        const next=lines.get(heading.nextElementSibling)
        if (!next || !heading.matches('h1,h2,h3')) continue
        for (const a of rects) for (const b of next) {
          if (Math.min(a.right,b.right,innerWidth)-Math.max(a.left,b.left,0)<12) continue
          const overlap=Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)
          if (overlap>=Math.max(5,Math.min(a.height,b.height)*.35)) textOverlap=Math.max(textOverlap,Math.round(overlap))
        }
      }
    }
    Object.assign(report,{visibleControls,visibleImages,textLength,topClip,textOverlap,lowContrast,contrastPairs,overflowHints:overflow?overflowHints:[]})
    if(visitor)report.contrastChecked=contrastChecked
    // Reserve this check for one explicitly requested large studio image.
    // A small logo or a group of thumbnails should never force a new layout.
    if (visibleImages===1 && artSide && innerWidth<=390 && artSide<innerWidth*.45)
      report.smallArt=artSide
  }
  return report
}

const sizes=[320,390,1280]
// A layout can fail between samples, including on narrow phones. Inspect
// the narrowest width of up to four additional pixel-based CSS ranges.
function draftSizes(source) {
  if (source.length>256000) return sizes
  const widths=new Set(sizes)
  const markup=source.replace(/<!--[\s\S]*?(?:-->|$)|<(script|textarea|title)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,' ')
  for (const [,body] of markup.matchAll(/<style\b[^<>]*>([\s\S]*?)(?:<\/style\s*>|$)/gi)) {
    const css=body.replace(/\/\*[\s\S]*?(?:\*\/|$)|"[^"\n]*"|'[^'\n]*'/g,' ')
    for (const [,query] of css.matchAll(/@media\b([^;{}]{1,256})\{/gi)) {
      for (const [,kind,n] of query.matchAll(/\(\s*(min|max)-width\s*:\s*(\d{3,4})px\s*\)/gi)) {
        const width=Number(n)+(kind.toLowerCase()==='max'?1:0)
        if (width>320 && width<1280) widths.add(width)
        if (widths.size===7) return [...widths].sort((a,b)=>a-b)
      }
    }
  }
  return [...widths].sort((a,b)=>a-b)
}

function layoutReport(path,widths,errors,blocked,interrupted,switches,lightResponse) {
  const failed=errors.size || switches?.distinct===1 || lightResponse===false ||
    widths.some(w=>w.overflow || w.topClip || w.textOverlap || w.coveredControls || w.smallArt || w.blankSvg || w.brokenImages || w.unnamed || w.lowContrast || w.placeholderLinks || w.mouseOnly)
  const limited=widths.some(w=>w.limited)
  const ok=failed?false:blocked || interrupted || limited?null:true
  const lines=widths.map(w=>w.width+' px — '+([
    w.overflow && 'выход за край на '+w.overflow+' px',
    w.topClip && 'сверху обрезано '+w.topClip+' px',
    w.textOverlap && 'текст перекрывается на '+w.textOverlap+' px',
    w.coveredControls && 'перекрытых элементов управления '+w.coveredControls,
    w.smallArt && 'мелкое главное изображение — '+w.smallArt+' px',
    w.blankSvg && 'крупная SVG-иллюстрация почти не видна',
    w.brokenImages && 'не загружено изображений '+w.brokenImages,
    w.unnamed && 'без подписи '+w.unnamed,
    w.placeholderLinks && 'возможных ссылок-заглушек — '+w.placeholderLinks,
    w.mouseOnly && 'элементов без фокуса клавиатуры — '+w.mouseOnly,
    w.lowContrast && 'фрагментов с низким контрастом — '+w.lowContrast
  ].filter(Boolean).join(', ') || 'замечаний к вёрстке нет'))
  if (switches) lines.push('Вариантов текста после переключения — '+switches.distinct+' из '+switches.tested+'.')
  if (typeof lightResponse==='boolean') lines.push(lightResponse?'При увеличении значения ползунка рисунок стал ярче.':'Рост яркости рисунка не обнаружен.')
  const summary=[...lines,...errors,blocked && 'Блокировок в изолированном браузере — '+blocked+'.',
    limited && 'На каждой ширине проверены первые 2000 элементов управления и изображений.',interrupted].filter(Boolean).join('\n')
  return {path,widths,errors:[...errors],blocked,ok,summary,...(switches && {switches}),
    ...(typeof lightResponse==='boolean' && {lightResponse})}
}

async function isolatedWorld(send,origin) {
  const {frameTree:{frame}}=await send('Page.getFrameTree')
  if (new URL(frame.url).origin!==origin || frame.unreachableUrl) throw Error('Страница игры не загрузилась в локальном профиле.')
  return send('Page.createIsolatedWorld',{frameId:frame.id,worldName:'free-code-playtest'})
}

async function inspect(send,origin,plan,layout) {
  const {executionContextId}=await isolatedWorld(send,origin)
  const result=await send('Runtime.callFunctionOn',{
    executionContextId, functionDeclaration:(layout?inspectLayout:inspectGame).toString(),
    arguments:layout?[{value:!!plan.draft||!!plan.visitor},{value:!!plan.prominentArt},{value:!!plan.visitor}]:[{value:plan.start},{value:plan.expect}],returnByValue:true
  })
  if (result.exceptionDetails || !result.result.value) throw Error('Проверьте селектор кнопки в free-code.playtest.json.')
  return result.result.value
}

// Only after every screenshot and passive measurement. No real mouse
// input, no user activation. Only two counts or one boolean leave the page.
async function checkInteraction(send,origin,checkDraft,probe) {
  const {executionContextId}=await isolatedWorld(send,origin)
  checkDraft()
  const result=await send('Runtime.callFunctionOn',{
    executionContextId,functionDeclaration:probe.toString(),awaitPromise:true,returnByValue:true
  })
  checkDraft()
  if (probe===probeCanvasLight) {
    if (!result.exceptionDetails && typeof result.result?.value==='boolean') return result.result.value
    return
  }
  const {tested,distinct}=result.result?.value||{}
  if (!result.exceptionDetails && Number.isInteger(tested) && tested>=2 && tested<=6 &&
      Number.isInteger(distinct) && distinct>=1 && distinct<=tested) return {tested,distinct}
}

async function click(send,point) {
  const params={...point,button:'left',clickCount:1}
  await send('Input.dispatchMouseEvent',{...point,type:'mouseMoved'})
  await send('Input.dispatchMouseEvent',{...params,type:'mousePressed',buttons:1})
  await send('Input.dispatchMouseEvent',{...params,type:'mouseReleased',buttons:0})
}

async function press(send,code,signal) {
  const virtual={ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40,Space:32,Enter:13,Escape:27}
  const letter=code.startsWith('Key') ? code.at(-1) : ''
  const key=letter?letter.toLowerCase():code==='Space'?' ':code
  const params={key,code,windowsVirtualKeyCode:virtual[code]||letter.charCodeAt(0)}
  await send('Input.dispatchKeyEvent',{type:'keyDown',...params})
  await sleep(145,null,{signal})
  await send('Input.dispatchKeyEvent',{type:'keyUp',...params})
  await sleep(60,null,{signal})
}

export function playBrowser(plan,ctx,captureOnly=false) {
  return runBrowser(plan,ctx,captureOnly?'capture':'play')
}

export function visitBrowser(entry,ctx,bundle,label='') {
  return runBrowser({entry,waitMs:320,viewports:[320,390,768,1440],visitor:true,bundle,label},ctx,'layout')
}

export async function layoutBrowser(entry,ctx) {
  const draft=typeof ctx.siteDraft==='string'
  if (draft) ctx.assertSiteAccess()
  // Frames live only for this check, outside the serializable layout report.
  const frames=draft && typeof ctx.onDraftPreview==='function'?[]:null
  const viewports=draft?draftSizes(ctx.siteDraft):sizes
  const result=await runBrowser({entry,waitMs:180,draft,viewports,prominentArt:draft && ctx.prominentArt===true},ctx,'layout',frames)
  if (draft) {
    ctx.signal.throwIfAborted()
    ctx.assertSiteAccess()
    if (frames?.length===2 && !result.blocked && !result.errors.length &&
        result.widths.length===viewports.length && !result.widths.some(w=>w.limited || w.brokenImages))
      await ctx.onDraftPreview(frames)
  }
  return result
}

async function runBrowser(plan,ctx,mode,frames) {
  const layout=mode==='layout',captureOnly=mode==='capture'
  const signal=AbortSignal.any([ctx.signal,AbortSignal.timeout(32000)])
  const local={...ctx,signal,chatId:'playtest-'+randomUUID(),visitor:plan.visitor}
  // Layout reports never trigger a build or npm. For drafts, access is
  // rechecked before navigation, between widths, and after browser shutdown.
  const draft=layout && plan.draft
  const site=await serveGame(local,plan.entry,layout?{bundle:plan.bundle??null,draft:draft?ctx.siteDraft:undefined}:undefined)
  let denied=false
  const checkDraft=()=>{
    if (!draft && !plan.visitor) return
    try { ctx.assertSiteAccess() }
    catch (error) { denied=true; throw error }
  }
  const widths=[],snapshots=[]
  let send,blocked=0,stopping=false,navigated=false
  const errors=new Set()
  const record=msg=>{
    if (!stopping && errors.size<5) errors.add(String(msg).replaceAll(site.origin,'').slice(0,320))
  }
  const fail=err=>record(layout?'Не удалось обработать запрос браузера.':err.message)
  function onEvent(method,data) {
    if (!send || stopping || signal.aborted) return
    if (method==='Fetch.requestPaused') {
      const {requestId,request}=data
      const document=layout && data.resourceType==='Document'
      if (!request.url.startsWith(site.origin+'/') || !['HEAD','GET'].includes(request.method) ||
          (document && (navigated || request.url!==site.origin+'/')) || (draft && !document)) {
        // Chromium may request its default icon even with no link in the
        // document. Block the request without penalizing a standalone page.
        if (!(draft && data.resourceType==='Other' && request.url===site.origin+'/favicon.ico')) blocked++
        send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'}).catch(fail)
      } else {
        if (document) navigated=true
        const headers=Object.entries({...request.headers,...site.headers}).map(([name,value])=>({name,value}))
        send('Fetch.continueRequest',{requestId,headers}).catch(fail)
      }
    } else if (method==='Runtime.exceptionThrown') {
      const e=data.exceptionDetails
      record(layout?'Ошибка JavaScript в строке '+(e.lineNumber+1):
        (e.exception?.description||e.text)+' '+(e.url||'')+':'+(e.lineNumber+1))
    } else if (method==='Runtime.consoleAPICalled' && ['error','assert'].includes(data.type)) {
      const frame=data.stackTrace?.callFrames?.[0]
      record(layout?'console.'+data.type+(frame?' в строке '+(frame.lineNumber+1):''):
        'console.'+data.type+' '+(frame?frame.url+':'+(frame.lineNumber+1)+' ':'')+
        data.args.slice(0,4).map(arg=>String(arg.value??arg.description??arg.type).slice(0,150)).join(' '))
    } else if (method==='Page.javascriptDialogOpening') {
      record('Блокирующее окно '+data.type)
      send('Page.handleJavaScriptDialog',{accept:false}).catch(fail)
    } else if (layout && method==='Audits.issueAdded' && data.issue.details.contentSecurityPolicyIssueDetails?.isReportOnly===false) {
      // Some fetches are rejected by CSP before a network request exists.
      if (!draft || data.issue.details.contentSecurityPolicyIssueDetails.blockedURL!==site.origin+'/favicon.ico') blocked++
    } else if (!layout && method==='Network.loadingFailed' && data.blockedReason==='csp') {
      blocked++
    } else if (method==='Network.responseReceived' && data.response.status>=400) {
      const file=new URL(data.response.url).pathname
      if (file!=='/favicon.ico') record('HTTP '+data.response.status+' '+(layout?data.type:file))
    }
  }
  try {
    checkDraft()
    send=await page(local,true,true,onEvent)
    await send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]})
    for (const domain of ['Network','Page','Runtime']) await send(domain+'.enable')
    if (layout) await send('Audits.enable')
    const resize=async width=>{
      const mobile=!!plan.visitor && width<768
      if(plan.visitor)await send('Emulation.setTouchEmulationEnabled',{enabled:mobile})
      await send('Emulation.setDeviceMetricsOverride',{width,height:mode==='play'?600:800,deviceScaleFactor:1,mobile})
    }
    await resize(layout?sizes[0]:captureOnly?1280:960)
    checkDraft()
    const {errorText}=await send('Page.navigate',{url:site.origin+'/'})
    if (errorText) throw Error(errorText)
    const snapshot=()=>inspect(send,site.origin,plan,layout)
    const capture=async()=> (await send('Page.captureScreenshot',{format:'jpeg',quality:45})).data
    let before
    for (let i=0;i<36;i++) {
      await sleep(115,null,{signal})
      before=await snapshot()
      if (before.ready) break
    }
    if (!before?.ready) throw Error('Не удалось дождаться загрузки игры.')
    if (layout) {
      for (const width of plan.viewports) {
        checkDraft()
        if (widths.length) await resize(width)
        if(plan.visitor && widths.length){
          // A click can open a panel or mutate the DOM. Start each viewport
          // from a fresh document, on the same restricted origin.
          navigated=false
          const next=await send('Page.navigate',{url:site.origin+'/'})
          if(next.errorText)throw Error(next.errorText)
        }
        await sleep(plan.waitMs,null,{signal})
        const {ready,...result}=await snapshot()
        if(plan.visitor && result.width>width){
          result.viewportWidth=result.width
          result.overflow=Math.max(result.overflow,result.width-width)
          result.width=width
        }
        if (!ready || result.width!==width) throw Error('Размер страницы не подтверждён.')
        checkDraft()
        const art=await send('Runtime.callFunctionOn',{
          ...await isolatedWorld(send,site.origin),functionDeclaration:inspectSvg.toString(),awaitPromise:true,returnByValue:true
        })
        if(!art.exceptionDetails && Number.isInteger(art.result.value?.svgInk))Object.assign(result,art.result.value)
        if(plan.visitor){
          const {visitor,snapshot:shot}=await inspectVisitor({send,isolatedWorld,origin:site.origin,check:checkDraft,
            signal,label:plan.label,width})
          result.visitor=visitor
          snapshots.push(shot)
        }
        widths.push(result)
        if (frames && (width===320 || width===1280) && !errors.size && !blocked) {
          checkDraft()
          try {
            const {data}=await send('Page.captureScreenshot',{format:'jpeg',quality:70,captureBeyondViewport:false})
            if (data?.startsWith('/9j/') && data.length<=1_500_000) frames.push(data)
          } catch {
            // Optional visual feedback must not invalidate completed measurements.
            signal.throwIfAborted()
            checkDraft()
          }
        }
      }
      const active=draft && !blocked && !errors.size && !widths.some(row=>row.limited || row.coveredControls)
      let switches,lightResponse
      if(active && ctx.probeDataSwitches===true)
        switches=await checkInteraction(send,site.origin,checkDraft,probeSwitches)
      else if(active && ctx.probeCanvasLight===true)
        lightResponse=await checkInteraction(send,site.origin,checkDraft,probeCanvasLight)
      const report=layoutReport(plan.entry,widths,errors,blocked,undefined,switches,lightResponse)
      if(plan.visitor)report.snapshots=snapshots
      return report
    }
    await sleep(plan.waitMs,null,{signal})
    before=await snapshot()
    if (captureOnly) {
      const {data}=await send('Page.captureScreenshot',{format:'jpeg',quality:86})
      if (!data || data.length>4_000_000) throw Error('Не удалось получить снимок страницы')
      return {screenshot:'data:image/jpeg;base64,'+data}
    }
    const frame=await capture()
    const point=before.button || (!plan.start && before.canvas)
    if (plan.start && !before.button) record('Не найдена кнопка старта '+plan.start)
    if (point) {
      await click(send,point)
      await sleep(260,null,{signal})
    }
    const keys=before.game||plan.expect||plan.explicitKeys ? plan.keys : []
    let frameChanged=false
    for (const key of keys) {
      await press(send,key,signal)
      if (!frameChanged) frameChanged=frame!==await capture()
    }
    await sleep(plan.waitMs,null,{signal})
    const after=await snapshot()
    frameChanged ||= frame!==await capture()
    if (!after.matches) record('Не появился ожидаемый текст «'+plan.expect+'»')
    const evidence=frameChanged || before.text!==after.text || !!(plan.expect && after.matches)
    const ok=errors.size ? false : blocked || !evidence ? null : true
    const lines=[
      'Браузерный плейтест '+plan.entry+'. '+(point?'Клик по '+(before.button?'старту.':'холсту.'):'Без клика.'),
      'Клавиши: '+(keys.join(', ')||'нет')+'. Кадр '+(frameChanged?'изменился.':'не изменился.'),
      blocked?'Отклонены запросы вне локального теста: '+blocked+'.':'',
      ...errors,
      'После действий: '+(after.text||'видимого текста нет.'),
      ok===null?'Результат не подтверждён. Уточните сценарий в free-code.playtest.json.':
        ok?'Проверка запуска пройдена. Полное прохождение не проверялось.':'Обнаружены ошибки при проверке.'
    ]
    return {ok,frameChanged,blocked,summary:lines.filter(Boolean).join('\n')}
  } catch (error) {
    ctx.signal.throwIfAborted()
    if (denied) throw error
    if (layout) return layoutReport(plan.entry,widths,errors,blocked,signal.aborted || error.name==='TimeoutError'?
      'Истекло время проверки вёрстки.':'Проверка не завершена. Проверьте запуск Chrome или Edge и загрузку локальной страницы.')
    const message=signal.aborted || error.name==='TimeoutError'?'Игра не отвечает в отведённое время.':error.message
    return {ok:errors.size||error.name==='TimeoutError'?false:null,summary:[message,...errors].join('\n')}
  } finally {
    stopping=true
    await Promise.all([shutdownWorkbench(local),site.close()])
  }
}
