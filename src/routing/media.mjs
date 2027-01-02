import { randomUUID } from 'node:crypto'
import { named, projectPath, unquote } from './phrases.mjs'

const outputSuffix = new RegExp('(?:^| )(?:и сохрани |сохрани |and save (?:it )?|save (?:it )?)?(?:в (?:файл |формате )?|как |as |to |into )'+named+'[.!]?$','iu')
function destination(task, prefix, formats) {
  const match=outputSuffix.exec(task)
  let ext=formats[0]
  if (match) {
    const name=unquote(match[1])
    const lower=name.toLowerCase().replace(/[.!]$/,'')
    if (formats.includes(lower)) ext=lower
    else if (formats.some(f=>lower.endsWith('.'+f))) {
      return {task:task.slice(0,match.index).trim(), output:projectPath(match[1].replace(/[.!]$/,''))}
    } else return {task,output:prefix+'-'+randomUUID().slice(0,8)+'.'+ext}
    task=task.slice(0,match.index).trim()
  }
  return {task,output:prefix+'-'+randomUUID().slice(0,8)+'.'+ext}
}

const seconds = /(?:^| )(?:(?:на|длиной|длительностью|продолжительностью|for|lasting) )?(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:с|сек|секунд[ыуа]?|s|sec|seconds?)[.]?$/iu

function duration(task,options,min) {
  const match=seconds.exec(task)
  if (!match) return task
  const n=Number(match[1].replace(',','.'))
  if (n<min || n>30) return null
  options.seconds=n
  return task.slice(0,match.index).trim()
}

function speech(q) {
  const transcription=/^(?:расшифруй(?: запись)?|распознай речь(?: в файле| из файла)?|transcribe(?: audio)?) +(.+)$/iu.exec(q)
  if (transcription) {
    const {task,output}=destination(transcription[1],'transcript',['txt'])
    if (!output || !new RegExp('^'+named+'$','iu').test(task)) return null
    const input=projectPath(task)
    if (!input || !/\.(?:wav|mp3|flac)$/iu.test(input)) return null
    return {tool:'speech.transcribe',args:{input,output,language:/^transcribe/iu.test(q)?'auto':'ru'}}
  }
  const request=/^(?:озвучь|озвучить|произнеси|прочитай вслух|read aloud|speak|narrate)(?: текст| фразу| the text)?[: ]+([^\n]+)$/iu.exec(q)
  if (!request) return null
  const {task,output}=destination(request[1].trim(),'voice',['wav'])
  if (!output || !task || task.length>5000 || /^(?:(?:из|в) файла? |(?:the )?file |from |содержимое |видео |ролик |клип |https?:)|\s(?:и (?:запусти|сохрани|отправь)|and (?:save|run|send))\s/iu.test(task)) return null
  const text=unquote(task)
  if (!text.trim() || (/^["«“']/u.test(task) && text===task)) return null
  return {tool:'speech.say',args:{output,text}}
}

const effects = {
  whoosh:/^(?:whoosh|свист|пролета|перехода|переход|swoosh|transition)$/u,
  hit:/^(?:hit|impact|удара?|стука?)$/u,
  ping:/^(?:ping|пинг|уведомлени[ея]|оповещения|notification|chime)$/u,
  laser:/^(?:laser|лазера?|лазерного выстрела)$/u,
  noise:/^(?:noise|white noise|шума?|белый шум|белого шума)$/u
}
function sound(q) {
  const action=/^(?:(?:создай|сгенерируй|сделай) (?:звук(?: эффект)?|звуковой эффект) |(?:generate|create|make) (?:a |an )?)(.+)$/iu.exec(q)
  if (!action) return null
  const {task,output}=destination(action[1],'effect',['wav'])
  if (!output) return null
  const args={output}
  const name=duration(task,args,.05)
  if (!name) return null
  if (/^(?:generate|create|make) /iu.test(q) && !/\bsound\b/iu.test(name)) return null
  const kind=name.toLowerCase().replace(/ё/g,'е').replace(/^sound(?: effect)? | sound(?: effect)?$/g,'')
  const effect=Object.keys(effects).find(k=>effects[k].test(kind))
  return effect ? {tool:'sound.effect',args:{...args,effect}} : null
}

const paints = {
  '#ffffff':/^(?:white|бел(?:ый|ым|ом|ого))$/u,
  '#000000':/^(?:black|черн(?:ый|ым|ом|ого))$/u,
  '#ef4444':/^(?:red|красн(?:ый|ым|ом|ого))$/u,
  '#2563eb':/^(?:blue|син(?:ий|им|ем|его))$/u,
  '#22c55e':/^(?:green|зелен(?:ый|ым|ом|ого))$/u,
  '#ffce47':/^(?:yellow|желт(?:ый|ым|ом|ого))$/u,
  '#ff873d':/^(?:orange|оранжев(?:ый|ым|ом|ого))$/u,
  '#f395bc':/^(?:pink|розов(?:ый|ым|ом|ого))$/u,
  '#919192':/^(?:gray|grey|сер(?:ый|ым|ом|ого))$/u,
  '#5dc2ff':/^(?:sky blue|голуб(?:ой|ым|ом|ого))$/u,
  '#9c6be8':/^(?:purple|фиолетов(?:ый|ым|ом|ого))$/u
}
const color = value => /^#[a-f0-9]{6}$/.test(value) ? value : Object.keys(paints).find(k=>paints[k].test(value))

function scene(text,args,animated) {
  if (/^(?:закат[а]?|sunset|a sunset)$/u.test(text) || (animated && !text)) return true
  if (animated && /^(?:с вращением фигур|вращающихся фигур|orbiting shapes)$/u.test(text)) {
    args.layers=['ellipse','rect','triangle'].map((shape,i)=>({
      shape,motion:'orbit',dx:20,dy:25,phase:i/3,color:['#ffffff','#ffbf67','#afdcff'][i]
    }))
    return true
  }
  const match=/^(?:с |a )?(?:(прыгающ\p{L}*|bouncing|пульсирующ\p{L}*|pulsing|orbiting|движущ\p{L}*) )?(\S+ )?(куб(?:а|ом|ик|ика|иком)?|cube|круг(?:а|ом)?|мяч(?:а|ом|ик|ика|иком)?|шар(?:а|ом|ик|ика|иком)?|ball|circle|квадрат(?:а|ом)?|square|треугольник(?:а|ом)?|triangle)(?: (?:на |on (?:a )?)(\S+) (?:фоне|background))?$/u.exec(text)
  if (!match || (match[1] && !animated)) return false
  const paint=match[2]?color(match[2].trim()):null
  const background=match[4]?color(match[4]):null
  if ((match[2] && !paint) || (match[4] && !background)) return false
  const shape=/куб|cube/.test(match[3])?'cube':/квадрат|square/.test(match[3])?'rect':/треугольник|triangle/.test(match[3])?'triangle':'ellipse'
  const motion=!animated?'still':/пульс|puls/.test(match[1])?'pulse':match[1]==='orbiting'?'orbit':/движ/.test(match[1])?'slide':'bounce'
  const width=args.width??(animated?480:1200), height=args.height??(animated?360:900)
  const size=Math.min(width,height)*(animated ? .24 : .56)
  args.top=background||'#17171e'
  args.bottom=background||'#37374a'
  args.layers=[{
    shape,motion,x:50,y:50,w:size/width*100,h:size/height*100,color:paint||(background==='#ffffff'?'#18181b':'#ffffff'),
    ...(motion==='bounce'?{y:72,dy:49}:motion==='slide'?{x:22,dx:56,dy:0}:{})
  }]
  return true
}


const dimensions = /(?:^|[\s,])(?:(?:в разрешении|с разрешением|разрешением|разрешение|размером|размер|в размере|at|with size|size|resolution)\s*:?\s*)?\(?(\d+)\s*(?:px\s*)?(?:[xх×*]|на|by)\s*(\d+)(?:\s*(?:пиксел(?:ей|я)?|пикс|pixels?|px))?\)?(?=\s|[,!]|$)/iu
const intro = /^(?:(?:сгенерируй|сгенерировать|создай|создать|сделай|нарисуй|нарисовать) (?:мне )?|(?:generate|create|draw|make) (?:me )?)(.+)$/iu
const pictorial = /^(?:an? )?(?:тестов(?:ый|ое|ую) |test )?((?:(?:фотореалистич\p{L}+|реалистич\p{L}+|красив\p{L}+|детализированн\p{L}+|кинематографич\p{L}+|ч[её]рно-бел\p{L}+|цветн\p{L}+|качественн\p{L}+|realistic|photorealistic|detailed|cinematic|beautiful|black and white) ){0,3})(изображение|картинку|иллюстрацию|рисунок|фото(?:графию)?|фотку|портрет|png|image|picture|illustration|photo(?:graph)?|portrait)(?:\s+по описанию)?(?:\s*:\s*|\s+(?:(?:с|of|with) )?|$)/iu
const otherTarget = /[?;]|https?:\/\/|\.[a-z0-9]{2,6}\b|\b(?:css|html|js|canvas|svg|python|unity|roblox|gif|webp|jpe?g|file|project|code|website|browser|animation)\b|(?:^|\s)(?:в проекте|в коде|на сайте|в браузере|в файле|из файла|по ссылке|по образцу|по фото|на питоне|анимацию|скриншот|интерфейс|приложение|сайт|схему|диаграмму)(?:\s|$)/iu
const moreActions = /(?:^|[\s,])(?:не|или|потом|затем|также|открой|перейди|объясни|сохрани|отправь|запусти|выполни|добавь|исправь|прочитай|покажи|создай|сделай|напиши|нарисуй|удали|or|then|also|open|run|save|send|create|draw|write|add|delete|explain)(?=\s|[,!]|$)/iu

// Match the localized starter prompt as a whole; the dimensions remain editable.
// The ordinary drawing parser below validates the size and creates the layer.
const blueCube = new Set([
  'намалюй синій куб #', 'намалюй сіні куб #', '# көк текше сал',
  'zeichne einen blauen würfel #', 'dibuja un cubo azul de #', 'dessine un cube bleu de #',
  'disegna un cubo blu #', 'narysuj niebieski sześcian #', 'desenhe um cubo azul de #',
  '# mavi bir küp çiz', 'ارسم مكعبًا أزرق #', '# का नीला घन बनाओ',
  '画一个 # 的蓝色立方体', '# の青い立方体を描いて', '# 파란색 정육면체 그려 줘'
])

function artwork(q) {
  const resolution=/\d{2,4}\s*[xх×]\s*\d{2,4}/iu.exec(q)
  if (resolution && blueCube.has(q.replace(resolution[0],'#').toLowerCase().replace(/[.!。]$/u,''))) {
    q='Draw a blue cube '+resolution[0]
  }
  const anim=/^(?:(?:сделай|создай|сгенерируй) (?:(тр[её]х|двух|пяти)секундную )?анимацию|анимируй|animate|(?:create|make|render|generate) (?:an? )?animation)(?: (?:of )?(.*))?$/iu.exec(q)
  const drawing=intro.exec(q)
  if (!anim && !drawing) return null
  const {task,output}=destination(anim?anim[2]||'':drawing[1],anim?'animation':'image',anim?['apng','mp4']:['png'])
  if (!output) return null
  const args={output}
  if (anim?.[1]) args.seconds=/двух/iu.test(anim[1])?2:/пяти/iu.test(anim[1])?5:3
  let subject=task.replace(/[.!]$/,'')
  const size=dimensions.exec(subject)
  if (size) {
    args.width=Number(size[1])
    args.height=Number(size[2])
    if (Math.min(args.width,args.height)<64 || Math.max(args.width,args.height)>1920) return null
    subject=subject.replace(size[0],' ').trim().replace(/^,|,$/g,'').trim().replace(/\s+/g,' ')
  }
  if (anim) {
    const text=duration(subject.toLowerCase().replace(/ё/g,'е'),args,.2)
    return text!=null && scene(text,args,true) ? {tool:'animation.render',args} : null
  }
  const prefix=pictorial.exec(subject)
  const description=unquote(subject.slice(prefix?.[0].length??0).trim())
  if (!description.trim()) return null
  const portrait=/^(?:портрет|portrait)$/iu.test(prefix?.[2]||'')
  const style=prefix?.[1]||''
  const prompt=style && /[а-яё]/iu.test(style)?style+prefix[2]+' '+description:
    portrait && /^portrait$/iu.test(prefix[2])?style+'portrait of '+description:
      style+(portrait?prefix[2]+' ':'')+(style?description.replace(/^an? /iu,''):description)
  if (prompt.length>4000) return null
  const text=prompt.toLowerCase().replace(/ё/g,'е').replace(/^an? /,'')
    .replace(/(^| )(?:3[dд]|трехмерн\p{L}+)[ -](?=.*(?:куб|cube))/u,'$1')
  const photo=portrait || /^(?:фото|фотку|photo)/iu.test(prefix?.[2]||'')
  if (!photo && scene(text,args,false)) return {tool:'image.draw',args}

  // Only a standalone visual description belongs in the local text-to-image API.
  if (!prefix && !/^(?:нарисуй|нарисовать|draw) /iu.test(q)) return null
  if (otherTarget.test(prompt) || moreActions.test(prompt) || dimensions.test(prompt)) return null
  if (size && [args.width,args.height].some(n=>n<128 || n>1536 || n%8)) return null
  return {tool:'image.generate',args:{...args,prompt}}
}

const movie = /\.(?:mp4|m4v|mov|webm|mkv|avi)$/iu
const videoSource = new RegExp('^(?:видео |ролик[а]? |video )?'+named+'(.*)$','iu')
const insertAd = new RegExp('^(?:(?:вставь|добавь) рекламу(?: из(?: файла)?)?|(?:insert|add) (?:an? )?(?:ad|advert)) '+named+' (в середину|в конец|в|into|to) (.+)$','iu')
const option = new RegExp('^(?:(?:с|и|with|and) )?(?:(?:вставь|добавь|insert|add) )?(рекламой|рекламу|ad|advert|озвучкой|озвучку|voiceover|voice|вторым видео|второй ролик|залипалкой|secondary) '+named+'(?= |,|$)','iu')
const clipRange = /^(?:с|from) (\d+(?:[.,]\d+)?)(?: ?(?:с|сек|секунды|s|seconds?))? (?:по|до|to) (\d+(?:[.,]\d+)?)(?: ?(?:с|сек|секунду|секунд[ыа]?|s|seconds?))?(?= |,|$)/iu
const clipCount = /^(?:(?:на|into) )?(\d{1,2}|два|три|четыре|пять|two|three|four|five) (?:ярких |лучших )?(?:клип[аы]?|клипов|момент[аы]?|моментов|ролик[аи]?|роликов|clips?|highlights?)(?: (?:по|of) (\d{1,3}) ?(?:секунд[ыуа]?|сек|с|s|seconds?)(?: each)?)?(?= |,|$)/iu
const counts={два:2,три:3,четыре:4,пять:5,two:2,three:3,four:4,five:5}

const adPosition=/^(?:(посередине|по середине|в середине|в середину|in the middle|halfway)|(в конце|в конец|at the end))(?: (?:ролика|монтажа|видео|нарезки|клипа|of the video))?(?= |,|$)/iu
const adRepeat=/^(?:(?:через каждые|каждые|с интервалом(?: в)?|раз в|every) (\d{1,3})\s*(секунд[ыуа]?|сек|с|минут[ыуа]?|мин|s|sec|seconds?|min|minutes?)|(каждую минуту|раз в минуту|every minute))(?= |,|$)/iu
function adTiming(tail,args) {
  const position=adPosition.exec(tail)
  const repeat=adRepeat.exec(tail)
  if (!position && !repeat) return tail
  if (args.adPlacement) return null
  if (position) args.adPlacement=position[1]?'middle':'end'
  else {
    const interval=repeat[3]?60:Number(repeat[1])*(/^(мин|min)/iu.test(repeat[2])?60:1)
    if (interval<1 || interval>300) return null
    args.adPlacement='interval'
    args.adInterval=interval
  }
  return tail.slice((position||repeat)[0].length).trim()
}

function video(q) {
  const analysis=/^(?:проанализируй видео|analy[sz]e video) +(.+?)[.!]?$/iu.exec(q)
  if(analysis){
    if(!new RegExp('^'+named+'$','iu').test(analysis[1]))return null
    const input=projectPath(analysis[1])
    return input && /\.(?:mp4|mov|webm|mkv|avi|m4v)$/iu.test(input) ? {tool:'video.analyze',args:{input}} : null
  }
  const generation=/^(?:сгенерируй видео|generate (?:a )?video)\s*:\s*(.+)$/iu.exec(q)
  if(generation){
    const {task,output}=destination(generation[1],'video',['mp4'])
    const prompt=unquote(task)
    if(!output || !/^[a-z][a-z0-9 ,.'!?()-]{1,999}$/iu.test(prompt) ||
      /\b(?:and|then) (?:send|run|save|upload|publish|share|open)\b/iu.test(prompt))return null
    return {tool:'video.generate',args:{prompt,output}}
  }
  const request=/^(?:(найди (?:яркие |лучшие )?моменты (?:в|из)|find highlights (?:in|from))|(вырежи (?:фрагмент )?из|обрежь|cut|trim)|(?:сделай нарезку из|нарежь|смонтируй|собери из|make a montage from|remix)) (.+)$/iu.exec(q)
  const insert=insertAd.exec(q)
  if (!request && !insert) return null
  const source=videoSource.exec((request||insert)[3].replace(/[.!]$/,''))
  if (!source) return null
  const input=projectPath(source[1])
  if (!input || !movie.test(input)) return null
  const args={input}
  let tail=source[2].trim()
  if (!request?.[1]) {
    const parsed=destination(tail,'clip',['mp4'])
    if (!parsed.output || parsed.output===input) return null
    args.output=parsed.output
    tail=parsed.task
  }
  if (insert) {
    args.ad=projectPath(insert[1])
    if (!args.ad || !movie.test(args.ad) || args.ad===args.output) return null
    args.duration=300
    args.format='source'
    if (/середину/iu.test(insert[2])) args.adPlacement='middle'
    if (/конец/iu.test(insert[2])) args.adPlacement='end'
    tail=adTiming(tail.replace(/^,\s*/,''),args)
    return tail===''?{tool:'video.clip',args}:null
  }
  if (request[2]) {
    const range=clipRange.exec(tail)
    if (!range) return null
    args.start=Number(range[1].replace(',','.'))
    args.duration=Number(range[2].replace(',','.'))-args.start
    if (args.duration<=0 || args.duration>300) return null
    tail=tail.slice(range[0].length).trim()
  }
  const clips=!request[2] && clipCount.exec(tail)
  if (clips) {
    args.count=counts[clips[1].toLowerCase()]??Number(clips[1])
    if (clips[2]) args.seconds=Number(clips[2])
    if (args.count<1 || args.count>12 || args.seconds<1 || args.seconds>120) return null
    tail=tail.slice(clips[0].length).trim()
  }
  if (request[1]) return tail?null:{tool:'video.highlights',args}
  while (tail) {
    tail=tail.replace(/^,\s*/,'')
    const extra=option.exec(tail)
    if (!extra) return null
    const key=/реклам|ad/iu.test(extra[1])?'ad':/озвуч|voice/iu.test(extra[1])?'voice':'secondary'
    const path=projectPath(extra[2])
    if (args[key] || !path || path===args.output || !(key==='voice'?/\.(?:wav|mp3)$/iu:movie).test(path)) return null
    args[key]=path
    tail=tail.slice(extra[0].length).trim()
    if (key==='ad') {
      tail=adTiming(tail.replace(/^,\s*/,''),args)
      if (tail===null) return null
    }
  }
  return {tool:request[2]?'video.clip':'video.remix',args}
}

export function mediaRequest(q) {
  if (q.length>6200 || /[\r\n]/u.test(q)) return null
  return speech(q) || sound(q.replace(/[.!]$/,'')) || artwork(q) || video(q)
}
