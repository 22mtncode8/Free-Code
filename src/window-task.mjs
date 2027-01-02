import { screenFrame } from './screen-capture.mjs'

const pointing=tool=>/^desktop\.(?:click|drag|move|scroll)$/.test(tool)

// An explicit visual task in one quoted window. This records evidence only.
// It cannot select controls, extract actions from prose or grant permissions.
export function pointerTask(text) {
  if(typeof text!=='string' || text.length>3000 || /[?？]|(?:^|\s)не\s+(?:нажим|кликай|щ[её]лкай|перетаскивай|трогай)|\b(?:without|never|do not|don't|how to)\b/iu.test(text))return
  if(!/^(?:(?:пожалуйста|сам|самостоятельно|сначала|please)[, ]+)*(?:в окне|найди|отыщи|определи|нажми|кликни|перетащи|in (?:the )?window|find|locate|click|drag)\s/iu.test(text.trim()))return
  const windows=[...text.matchAll(/(?:^|\s)(?:окн[ео]|window)\s+[«“"]([^»”"\r\n]{1,256})[»”"]/giu)]
  if(windows.length!==1 || !/найди|отыщи|определи|найти|\b(?:find|locate|identify)\b/iu.test(text) ||
     !/экране|скриншот|снимк|\b(?:screen|screenshot|visually)\b/iu.test(text))return
  const click=/нажми|кликни|щ[её]лкни|\bclick\b/iu.test(text)
  const drag=/перетащи|\bdrag\b/iu.test(text)
  if(!click && !drag)return
  const title=windows[0][1]
  const shortMove=drag && /за заголовок|\btitle ?bar\b/iu.test(text) && /немного|чуть|слегка|\b(?:slightly|a little|a bit)\b/iu.test(text)
  const verify=/проверь|убедись|\b(?:check|verify|confirm the result)\b/iu.test(text)
  let region,frame,inspected=false,clicked=false,dragged=false,checked=false,observations=0
  const pending=()=>click&&!clicked || drag&&!dragged
  const captureLimit='Two observations already obtained. No more screenshots until a requested click or drag succeeds. Use only a clearly observed target. If it is not visible, return blocked.'
  return {
    next() {
      const target=' Exact window title: '+JSON.stringify(title)+'.'
      if(!inspected)return 'Inspect desktop.windows with args {}. Use desktop.focus if needed. Then use desktop.screenshot with the exact title and a new output .png. Never capture other windows.'+target
      if(!region && (pending() || verify && !checked))return 'Use desktop.screenshot with title and a NEW .png output path. Never repeat a completed click or drag.'+target
      if(pending())return 'For every mouse action include "space":"image" inside args. Use the observed IMAGE PIXELS directly for x, y and if dragging toX, toY. Free Code will add the window origin. Do not add it yourself. Image size '+region.width+' x '+region.height+'.'+target+
        ' Pending:'+(click&&!clicked?' desktop.click with x,y':'')+(drag&&!dragged?' desktop.drag with x,y,toX,toY':'')+'. Do not guess missing positions.'+
        (shortMove && !dragged?' For a small move, use a short drag along the title bar (about a tenth of the window width). Keep both endpoints away from the window buttons.':'')+
        (observations>=2?' '+captureLimit:'')
      return 'Describe only what the observed results confirm. Do not repeat completed actions.'
    },
    advice({tool,args}) {
      if(!/^desktop\.(?:focus|screenshot|click|drag|move|scroll|type|key)$/.test(tool))return
      if(args?.title!==title)return 'Use the exact requested title. Do not switch windows or take a full desktop screenshot.'
      if(tool==='desktop.screenshot' && observations>=2)return pending()?captureLimit:'No more screenshots. Report only what the observed results confirm.'
      if(tool==='desktop.click' && clicked || tool==='desktop.drag' && dragged)return 'Do not repeat a completed click or drag.'
      if(!pointing(tool))return
      if(!region)return 'Obtain a window screenshot and a visual observation before using the mouse.'
      if(args.space!=='image' && args.space!=='desktop')return 'Missing coordinate system. Use "space":"image" inside args for the observed image pixels.'
      const x0=args.space==='image'?0:region.x,y0=args.space==='image'?0:region.y
      const inside=(x,y)=>Number.isSafeInteger(x) && Number.isSafeInteger(y) &&
        x>=x0 && y>=y0 && x<x0+region.width && y<y0+region.height
      if(!inside(args.x,args.y) || tool==='desktop.drag' && !inside(args.toX,args.toY))
        return 'Each point must be inside the observed window. Use image pixels with "space":"image".'
    },
    resolve(call) {
      if(!pointing(call.tool))return call
      const issue=this.advice(call)
      if(issue)throw Error(issue)
      // Only an explicit unit authorizes conversion. Never infer units or
      // clamp out-of-bounds model output into a different, valid target.
      const {space,...args}=call.args
      if(space==='image') {
        args.x+=region.x
        args.y+=region.y
        if(call.tool==='desktop.drag') {
          args.toX+=region.x
          args.toY+=region.y
        }
      }
      return {...call,args}
    },
    frame() { return region && frame },
    observe(result,note) {
      const r=result?.screenRegion
      if(r?.title!==title || typeof note!=='string' || !note.trim() ||
          ![r.x,r.y,r.width,r.height].every(Number.isSafeInteger) || r.width<1 || r.height<1)return
      observations++
      inspected=true
      region=r
      frame=screenFrame(result)
      if(!pending())checked=true
    },
    record(call,success) {
      if(call.tool==='desktop.screenshot')region=undefined
      if(!success || call.args?.title!==title)return
      if(call.tool==='desktop.click')clicked=true
      if(call.tool==='desktop.drag')dragged=true
      if(call.tool==='desktop.click' || call.tool==='desktop.drag') {
        observations=0
        checked=false
        if(verify || call.tool==='desktop.drag')region=undefined
      }
    },
    warning() {
      if(!inspected)return 'Анализ снимка указанного окна не подтверждён'
      if(click && !clicked)return 'Нажатие мышью в указанном окне не подтверждено'
      if(drag && !dragged)return 'Перетаскивание в указанном окне не подтверждено'
      if(verify && !checked)return 'После действия не удалось проверить результат по новому снимку окна'
    }
  }
}
