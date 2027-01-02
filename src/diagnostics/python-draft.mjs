// Inspect a small, single-file draft without running Python,
// resolving imports or copying untrusted source into the correction.
const helper=/(?:^|[\\/])(?:tests?|examples?|demos?|fixtures?)(?:[\\/_.]|$)|_(?:test|demo|example)\.py$/i
const relatedWork=/(?:тесты?|картинку|иллюстрацию|рисунок|отрисовку)\s+(?:на|про|для)\s+|\b(?:tests?|illustration|artwork|drawing|screen|background)\s+(?:for|of)\s+/iu
const sketch=/демонстрац|демо|образец|пример|макет|статич|только\s+(?:код|исходник|отрисовк)|без\s+(?:ввода|управления|взаимодействия|интерактив)|\b(?:examples?|demos?|tutorial|mockup|static|non[- ]?interactive|source only|code only|(?:no|without)\s+(?:user\s+)?(?:interaction|input|controls))\b/iu
const game=/^(?:(?:пожалуйста|please)[, ]+)?(?:(?:сделай|создай|разработай|напиши)\s+(?:[\p{L}\d-]+\s+){0,6}игру(?!\p{L})|(?:make|create|build|develop|write)\s+(?:[\w-]+\s+){0,6}game\b(?!\s+(?:art|board|screen|asset|background|menu|test|sprite|illustration|mockup|renderer)\b))/iu
const control=/\b(?:bind(?:_all|_class)?|tag_bind|after(?:_idle)?|input|trace(?:_add)?|wait_variable|wait_window|askstring|askinteger|winfo_pointer\w*)\s*\(|\b(?:command|postcommand|validatecommand)\s*=/
const known=/^(?:tkinter|PIL|sys|os|pathlib|math|time|random|collections|dataclasses|typing|__future__|argparse|enum|itertools|functools|copy|json)(?:\.|$)/

// Treat only a single, directly named binding as a stub. A second input
// route, delegated call or state change is enough to decline this hint.
function unfinishedBinding(code) {
  const binding=/\.bind\([ \t]*,[ \t]*(?:self\.)?(\w+)\)/.exec(code)
  if(!binding || control.test(code.replace(binding[0],''))) return false
  const lines=code.split('\n')
  const defs=lines.filter(line=>/^\s*def\s+(\w+)\(/.exec(line)?.[1]===binding[1])
  if(defs.length!==1) return false
  const indent=defs[0].search(/\S/)
  let todo=false,printed=false
  for(const line of lines.slice(lines.indexOf(defs[0])+1)) {
    const body=line.trim()
    if(!body) continue
    if(line.search(/\S/)<=indent) break
    if(body==='@todo@') todo=true
    else if(/^print\([\w., \[\]]*\)$/.test(body)) printed=true
    else if(!/^(?:\w+\s*=\s*event\.[xy]\s*\/\/\s*\d+|if [\w.\[\] ]+:)$/.test(body)) return false
  }
  return printed && todo
}

function staticTk(code) {
  if(!/\b(?:import|from)\s+tkinter\b/.test(code) || !/\bmainloop\s*\(/.test(code) ||
     /\b(?:__import__|import_module|exec|eval)\s*\(/.test(code)) return false
  const canvas=/\bCanvas\s*\(/.test(code) && /\.create_\w+\s*\(/.test(code)
  // A button whose sole command prints a label can't update the game state.
  const controls=code.replace(/\bcommand[ \t]*=[ \t]*lambda[ \t]*:[ \t]*print\([\w, \t]*\)[ \t]*\)[ \t]*$/gm,'')
  const labels=/\bLabel\s*\([^\n)]{0,240}\bimage\s*=/.test(code) && /\.grid\s*\(/.test(code)
  if(!(canvas || labels || /\bButton\s*\(/.test(code))) return false
  if(control.test(controls) && !unfinishedBinding(controls)) return false
  // An imported controller can register all input outside this file.
  for(const line of code.split('\n')) {
    if(!/\bimport\b/.test(line)) continue
    const match=/^\s*(?:from\s+(\S+)\s+)?import\s+([^;\\]+)$/.exec(line)
    if(!match) return false
    const modules=match[1]?[match[1]]:match[2].split(',').map(item=>item.trim().split(/\s+/)[0])
    if(modules.some(name=>!known.test(name))) return false
  }
  return true
}

function draftCode(call) {
  const {path,content}=call?.args||{}
  if(call?.tool!=='files.create' ||
    typeof path!=='string' || path.length>2048 || !/\.py$/i.test(path) || helper.test(path) ||
    typeof content!=='string' || content.length>65536) return ''
  // Allow docstrings on their own lines. Decline ambiguous multiline quoting.
  const lines=content.split(/\r?\n/)
  if(lines.length>2048) return ''
  let doc=''
  const clean=[]
  for(const line of lines) {
    if(line.length>1024) return ''
    const token=line.trim()
    if(doc) {
      if(token===doc) doc=''
      else if(line.includes(doc)) return ''
    } else if(token==='"""' || token==="'''") doc=token
    else {
      if(/'''|"""|\\$/.test(line)) return ''
      clean.push(line.replace(/#.*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g,s=>{
        if(/^#\s*TODO\b/i.test(s)) return '@todo@'
        if(/^['"](?:start|open|xdg-open)['"]$/.test(s)) return '@viewer@'
        // A formatted label can evaluate a real callback before printing.
        return s[0]!=='#' && /\{[^{}]*\(/.test(s)?'@expression@':' '
      }))
    }
  }
  return doc?'':clean.join('\n')
}

const badImport=/^from[ \t]+PIL[ \t]+import[ \t]+(?:\w+,[ \t]*)*ImageResampling\b/m
const resampling={ANTIALIAS:'LANCZOS',CUBIC:'BICUBIC',LINEAR:'BILINEAR'}
function earlyImage(code) {
  // Only straight-line module-level initialization. A function, external
  // import, existing widget or explicit master can establish a root first.
  const image=/^\w+[ \t]*=[ \t]*ImageTk\.PhotoImage\([ \t]*\w+[ \t]*\)[ \t]*$/m.exec(code)
  if(!image || !/^\w+[ \t]*=[ \t]*(?:tk|tkinter)\.Tk\([ \t]*\)/m.test(code.slice(image.index))) return false
  const before=code.slice(0,image.index)
  if(!/^import tkinter(?: as tk)?[ \t]*$/m.test(before) ||
    !/^from PIL import (?:\w+,[ \t]*)*ImageTk(?=[ \t]*(?:,|$))/m.test(before)) return false
  return before.split('\n').every(line=>!line.trim() || /^import tkinter(?: as tk)?[ \t]*$/.test(line) ||
    /^from PIL import [\w, \t]+$/.test(line) ||
    /^\w+[ \t]*=[ \t]*(?:Image\.open|\w+\.resize)\([ \t.,()\w]*\)[ \t]*$/.test(line) &&
      !/\b\w+\s*\(/.test(line.slice(line.indexOf('(')+1)))
}

// Only these two unequivocal startup failures can stop a repeated correction.
// The installed Pillow version and game quality cannot be inferred here.
export function pythonDraftBlocker(call) {
  const code=draftCode(call)
  return badImport.test(code)?'pillow-import':earlyImage(code)?'tk-image-order':''
}

function unusedFrame(code) {
  const draw=/\bImageDraw\.Draw\([ \t]*(\w+)[ \t]*\)/.exec(code)
  const frame=/^[ \t]+(\w+)[ \t]*=[ \t]*Image\.new\([ \t]*,[ \t]*\(\w+,[ \t]*\w+\),[ \t]*\)[ \t]*$/m.exec(code)
  if(!draw || !frame || draw[1]===frame[1] || !/\bfor\s+\w+\s+in\s+range\(/.test(code)) return false
  const append=/\b(\w+)\.append\([ \t]*(\w+)[ \t]*\)/.exec(code.slice(frame.index))
  const saved=/\bappend_images\s*=\s*(\w+)\[/.exec(code)
  return append && append[2]===frame[1] && append[1]===saved?.[1] &&
    (code.match(/\w+/g)||[]).filter(name=>name===frame[1]).length===2
}

function staleBrush(code) {
  // A single brush, a fresh solid fill per iteration, and only four uses
  // of the surface: original, brush, replacement and the exported copy.
  const brush=/^\w+[ \t]*=[ \t]*ImageDraw\.Draw\([ \t]*(\w+)[ \t]*\)/m.exec(code)
  if(!brush || !/^[ \t]*from PIL import .*\bImageDraw\b/m.test(code)) return false
  const loop=/^for \w+ in range\(.+\):[ \t]*$/m.exec(code.slice(brush.index))
  if(!loop) return false
  const tail=code.slice(brush.index+loop.index)
  const body=tail.slice(loop[0].length).split(/^\S/m,1)[0]
  const fresh=/^[ \t]+(\w+)[ \t]*=[ \t]*Image\.new\([ \t]*,[ \t]*\(\w+,[ \t]*\w+\),[ \t]*\(\d+(?:,[ \t]*\d+){2,3}\)\)/m.exec(body)
  if(!fresh || fresh[1]!==brush[1]) return false
  const append=/^[ \t]+(\w+)\.append\((\w+)\.copy\(\)\)/m.exec(body.slice(fresh.index))
  return append && append[2]===brush[1] && append[1]===/\bappend_images\s*=\s*(\w+)\[/.exec(tail)?.[1] &&
    (code.match(/\w+/g)||[]).filter(name=>name===brush[1]).length===4
}

export function pythonDraftAdvice(text,call) {
  if(typeof text!=='string' || !text || text.length>8192) return ''
  const code=draftCode(call)
  if(!code) return ''
  const notes=[]
  if(game.test(text.trim()) && !sketch.test(text) && !relatedWork.test(text) && staticTk(code)) {
    notes.push('Static UI or print-only controls. Complete the game with real input, rules, visible state changes and an end condition.')
    if(/проверь|протестируй|\b(?:test|verify|check)\b/iu.test(text) && !/не\s+(?:проверяй|тестируй)|\b(?:no tests?|do not test|skip tests?)\b/iu.test(text))
      notes.push('Include a finite --self-test for logic and assets without a window.')
  }
  if(earlyImage(code)) notes.push('Create Tk() before ImageTk.PhotoImage and use the root as master.')
  if(badImport.test(code)) notes.push('PIL has no ImageResampling module. Import Image and use Image.Resampling.LANCZOS.')
  else if(/^[ \t]*from[ \t]+PIL[ \t]+import[ \t]+(?:\w+,[ \t]*)*Image(?=[ \t]*(?:,|$))/m.test(code) &&
    !/\b(?:Image\.(?:Resampling|LANCZOS|BICUBIC|BILINEAR)|(?:hasattr|getattr)\s*\(\s*Image\b|except\s+AttributeError\b|Image\s*=)/.test(code)) {
    const old=/\bImage\.(ANTIALIAS|CUBIC|LINEAR)\b(?!\s*=)/.exec(code)?.[1]
    if(old) notes.push('Use Image.Resampling.'+resampling[old]+' instead of Image.'+old+' in modern Pillow. Do not import ImageResampling.')
  }
  if(/анимаци|\banimation\b/iu.test(text) && /\bsave_all\s*=\s*True\b/.test(code)) {
    if(unusedFrame(code)) notes.push('Draw on each actual frame before appending it. The saved images appear blank. Check motion and total duration.')
    else if(staleBrush(code)) notes.push('ImageDraw.Draw still targets the old image. Create the brush inside the loop for each new frame, then verify the saved frames differ.')
    if(/\b(?:subprocess\.(?:Popen|run|call)\(\s*\[\s*@viewer@|os\.startfile\s*\()/.test(code))
      notes.push('Save the animation and exit. Free Code handles preview. Remove the external viewer launch.')
  }
  return notes.join(' ')
}

// A .show() loop in a generated offline renderer can launch dozens of
// external viewers. Limit this guard to a direct, repeated Pillow call.
export function opensFrameViewers(call) {
  const {path,content}=call?.args||{}
  if(call?.tool!=='files.create' || typeof path!=='string' || !/\.py$/i.test(path) ||
      typeof content!=='string' || content.length>65536 || !/^\s*(?:from\s+PIL\b|import\s+PIL\b)/m.test(content)) return false
  let indent
  for(const line of content.split('\n')) {
    if(!line.trim() || /^\s*#/.test(line))continue
    const start=line.search(/\S/)
    if(indent!==undefined && start<=indent)indent=undefined
    if(/^\s*(?:for\s+\w+\s+in\b|while\s+)/.test(line))indent=start
    if(indent!==undefined && /(?:^|:)\s*\w+(?:\[[^\]\n]{1,60}\])?\.show\s*\(\s*\)/.test(line))return true
  }
  return false
}
