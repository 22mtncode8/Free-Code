import { randomUUID } from 'node:crypto'
import { exact, named, quoted, projectPath, unquote } from './phrases.mjs'

const list=/^(?:покажи (?:мне )?(?:список )?(?:открытые окна|открытых окон|окна)|какие окна открыты|(?:list|show) (?:me )?(?:the )?(?:open )?windows)[.!?]?$/iu
const screenshot=exact('(?:(?:сделай|сохрани|пришли|покажи|отправь|скинь) (?:мне )?(?:снимок экрана|скрин(?:шот)?(?: экрана| рабочего стола)?)|(?:take|save|send) (?:me )?(?:a )?screenshot)(?: (?:в (?:файл )?|как |to |as )'+named+')?')
const coords=/(-?\d{1,5})\s*[,;]\s*(-?\d{1,5})/.source
const at='(?:в (?:точк[еу] |позицию )?|по точке |to |at )?'
const windowTitle=' (?:в окне |in (?:the )?(?:window )?)'+quoted
const move='(?:перемести (?:курсор|мышь)|move (?:the )?(?:cursor|mouse))'
const click='(?:кликни|щ[её]лкни|нажми мышью|click)'
const actions=[
  [exact(move+' '+at+coords+windowTitle),'desktop.move',{}],
  [exact(click+' '+at+coords+windowTitle),'desktop.click',{}],
  [exact('(?:'+click+' правой кнопкой(?: мыши)?|right[- ]click) '+at+coords+windowTitle),'desktop.click',{button:'right'}],
  [exact('(?:дважды '+click+'|'+click+' дважды|double[- ]click) '+at+coords+windowTitle),'desktop.click',{count:2}]
]
const drag=exact('(?:перетащи(?: мышью)? из (?:точки )?|drag (?:the mouse )?from )'+coords+' (?:в (?:точку )?|to )'+coords+windowTitle)
const scroll=exact('(?:прокрути|scroll) (вверх|вниз|up|down) (?:на )?([1-9]|1[0-9]|20)(?: делени[еяй]| steps?)? '+at+coords+windowTitle)

const folderName = /("[^"\n]+"|«[^»\n]+»|'[^'\n]+'|“[^”\n]+”|(?:[A-Za-z]:[\\/])?[^\s"'«»“”:,;!?]+)/.source
const desktopLocation = '( на (?:мо[её]м )?рабочем столе| on (?:my |the )?desktop)?'
const desktopSource = '( на (?:мо[её]м )?рабочем столе| с (?:моего )?рабочего стола| (?:on|from) (?:my |the )?desktop)?'
const openFolder = exact('(?:открой (?:мне )?(?:папку|каталог)|open (?:the )?(?:folder|directory)) '+folderName+desktopLocation)
const moveFolder = exact('(?:(?:перемести|перетащи|перенеси) папку|(?:move|drag) (?:the )?folder) '+folderName+desktopSource+
  '(?: (?:на (?:мой )?рабочий стол|to (?:the |my )?desktop)| (?:в (?:папку )?|(?:in)?to (?:the )?(?:folder )?)'+folderName+desktopLocation+')')

function folderReference(name, desktop) {
  const value=unquote(name)
  return desktop ? '@desktop/'+value : value
}

// Direct requests still use the standard approval and desktop indicator.
export function desktopRequest(query) {
  if (list.test(query)) return {tool:'desktop.windows',args:{}}
  const task=query.replace(/[.!]$/u,'')
  const open=openFolder.exec(task)
  if (open) return {tool:'desktop.openFolder',args:{path:folderReference(open[1],open[2])}}
  const transfer=moveFolder.exec(task)
  if (transfer) return {tool:'desktop.moveFolder',args:{
    path:folderReference(transfer[1],transfer[2]),
    destination:transfer[3]?folderReference(transfer[3],transfer[4]):'@desktop'
  }}
  const capture=screenshot.exec(task)
  if (capture) {
    const output=capture[1]?projectPath(capture[1]):'screen-'+randomUUID().slice(0,8)+'.png'
    return output && /\.png$/iu.test(output)?{tool:'desktop.screenshot',args:{output}}:null
  }
  for (const [pattern,tool,extra] of actions) {
    const match=pattern.exec(task)
    if (match) return pointer(tool,match[1],match[2],match[3],extra)
  }
  const pull=drag.exec(task)
  if (pull) return pointer('desktop.drag',pull[1],pull[2],pull[5],{toX:Number(pull[3]),toY:Number(pull[4])})
  const wheel=scroll.exec(task)
  if (wheel) {
    const sign=/^(?:вверх|up)$/iu.test(wheel[1])?1:-1
    return pointer('desktop.scroll',wheel[3],wheel[4],wheel[5],{steps:sign*Number(wheel[2])})
  }
  return null
}

function pointer(tool,x,y,window,extra) {
  const title=unquote(window)
  if (!title.trim()) return null
  return {tool,args:{title,x:Number(x),y:Number(y),...extra}}
}
