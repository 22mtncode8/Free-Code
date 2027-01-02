import { repos } from './design-sources-licenses.mjs'
import { icons, bits, references } from './design-sources-index.mjs'

const source=(id,name,author,license='MIT')=>({id,name,author,license,...repos[id]})
export const sources={
  lucide:source('lucide','Lucide','Lucide Icons & Contributors','ISC + MIT (Feather)'),
  reactbits:source('reactbits','React Bits','David Haz (DavidHDev) & Contributors','MIT + Commons Clause 1.0'),
  awesome:source('awesome','Awesome Design MD','VoltAgent & Contributors'),
  motion:source('motion','Motion','Motion B.V. & Contributors'),
  shadcn:source('shadcn','shadcn/ui','shadcn & Contributors'),
  radix:source('radix','Radix Primitives','WorkOS & Contributors')
}
export const examples={lucide:'coffee',reactbits:'GradientText',awesome:'Apple',motion:'gesture',shadcn:'card',radix:'tabs'}
export const origin=(id,file='')=>'https://github.com/'+sources[id].repo+(file?'/blob/'+sources[id].rev+'/'+file:'/tree/'+sources[id].rev)
export const isReact=id=>['reactbits','motion','shadcn','radix'].includes(id)
export const items={
  lucide:Object.entries(icons).map(([name,[,tags]])=>({name,tags,file:'icons/'+name+'.svg'})),
  reactbits:bits.map(([name,type,digest,group,files])=>({name,type,digest,group,files,linkOnly:!digest,file:'public/r/'+name+'-JS-CSS.json'})),
  awesome:references.map(([name,palette,size,columns,type])=>({name,palette,size,columns,type,file:'design-md/'+name+'/DESIGN.md'})),
  motion:['transition','gesture','state'].map(name=>({name,group:'motion',file:'packages/motion/package.json'})),
  shadcn:['card','textarea','input','table','skeleton'].map(name=>({name,group:'react',file:'apps/v4/registry/new-york-v4/ui/'+name+'.tsx'})),
  radix:['dialog','dropdown-menu','tabs'].map(name=>({name,group:'radix',file:'packages/react/'+name+'/package.json'}))
}
export const count=id=>items[id].length
export const availableCount=id=>items[id].filter(item=>!item.linkOnly).length
export function findItem(id,name) {
  return items[id].find(i=>i.name.toLowerCase()===String(name).trim().toLowerCase())
}
const notes={
  hero:['Крупный объект в широком кадре, короткий заголовок, свободные поля.','One broad focal image, a short heading and generous margins.'],
  data:['Сравнимые данные по общим осям, акцент на главном показателе.','Align comparable values and emphasise the primary metric.'],
  editorial:['Контраст заголовков и текста, узкая колонка для чтения.','Contrasting headline and body scales, narrow reading measure.'],
  grid:['Единый ритм колонок и отступов, один цвет для основных действий.','Regular column rhythm and gutters, one accent for primary actions.'],
  apple:['Чередуйте светлые и тёмные поля. Дайте предмету больше места, чем тексту. Крупный полужирный гротеск, краткие подписи.','Alternate light and dark surfaces. Give the subject more room than the copy. Use large semibold sans headings and short captions.'],
  tesla:['Панорамный первый экран, минимум навигации. Заголовок на оси объекта, пара действий в общей строке. Нейтральный гротеск.','Panoramic opening, minimal navigation. Align the heading to the subject and pair actions in a row. Neutral sans typography.']
}
export function reference(item,en=false) {
  const shape=(notes[item.name]||notes[item.type])[en?1:0]
  return [shape,item.size?(en?'Type up to ':'Кегль до ')+item.size+' px':'',
    item.columns?(en?'Columns ':'Колонки ')+item.columns:'',item.palette.map(x=>'#'+x).join(' ')].filter(Boolean).join(' · ')
}

// The index is local. Expand common Russian stems into English concepts/tags,
// keep exact names first, and accept camelCase, spaces and hyphens interchangeably.
const terms={
  коф:'coffee',чаш:'cup coffee',мастерск:'wrench hammer',ремонт:'wrench',молот:'hammer',инструмент:'wrench tools',авто:'car',машин:'car',велос:'bike',календар:'calendar',дат:'calendar',врем:'clock',час:'clock',карт:'map',адрес:'map-pin',локац:'map-pin',метк:'map-pin',дом:'house home',поиск:'search',луп:'search',письм:'mail',почт:'mail',контакт:'contact phone',телефон:'phone',звон:'phone',меню:'menu',корзин:'shopping-cart basket trash',покуп:'shopping-cart',товар:'package',звезд:'star',серд:'heart',любим:'heart',избран:'bookmark heart',человек:'user',профил:'user',пользоват:'user',защит:'shield',замок:'lock',ключ:'key wrench',парол:'key lock',настрой:'settings',музык:'music',аудио:'audio',звук:'volume',видео:'video',фото:'camera image',картин:'image',книг:'book',новост:'newspaper',тег:'tag',цен:'tag',подар:'gift',стрел:'arrow',вправ:'right',влев:'left',вверх:'up',вниз:'down',назад:'back left',плюс:'plus',добав:'plus add',скач:'download',загруз:'upload',сохран:'save',удал:'trash',закры:'x close',папк:'folder',файл:'file',глаз:'eye',показ:'eye',билет:'ticket',кино:'film',еда:'utensils food',пицц:'pizza',ресторан:'utensils',дерев:'tree',лист:'leaf',цветок:'flower',гор:'mountain',солнц:'sun',лун:'moon',дожд:'rain',облак:'cloud',огон:'flame',молни:'zap',ракета:'rocket',полет:'plane',
  эпл:'apple',эппл:'apple',яблок:'apple',тесл:'tesla',спотиф:'spotify',гугл:'google',микрософт:'microsoft',нетфликс:'netflix',фигм:'figma',линейн:'linear',магазин:'shopify',дашборд:'data',редакц:'editorial',облож:'hero',сетк:'grid',
  анимац:'animations',фон:'backgrounds',сия:'glow shiny',свеч:'glow',текст:'text',букв:'text',слов:'text',искаж:'glitch',глитч:'glitch',градиент:'gradient',размыт:'blur',смен:'rotating',частиц:'particles',курсор:'cursor',искр:'spark',пульс:'pulse',навед:'hover',магнит:'magnet',кноп:'button',рамк:'border',точк:'dot',северн:'aurora',переход:'transition',жест:'gesture',состоян:'state',диалог:'dialog',окно:'dialog',вклад:'tabs',спис:'menu list',карточ:'card',таблиц:'table',поле:'input textarea',ввод:'input',скелет:'skeleton'
}
const stems=Object.keys(terms).sort((a,b)=>b.length-a.length)
function normalize(s) {return s.toLowerCase().replaceAll('ё','е').replace(/[^a-zа-я0-9]+/g,' ').trim()}
export function search(id,query='',limit=40) {
  const q=normalize(String(query).slice(0,120)),flat=q.replaceAll(' ','')
  const words=q.split(' ').filter(k=>!/^(?:иконк.|значок|иконку|иконки|для|и|на|под|в|icons?|svg|the|of|for|a)$/.test(k)).slice(0,8)
    .map(k=>(terms[stems.find(stem=>k.startsWith(stem))]||k).split(' '))
  const scored=[]
  for (const item of items[id]) {
    const name=normalize(item.name),key=name.replaceAll(' ','')
    const all=normalize(name+' '+(item.tags||item.type||'')).split(' ')
    let total=0
    for (const choices of words) {
      let best=0
      for (const word of choices) {
        const v=normalize(word)
        const score=name===v?100:key.startsWith(v)?40:key.includes(v)?20:all.includes(v)?12:all.some(a=>a.startsWith(v))?4:0
        best=Math.max(score,best)
      }
      if (!best) { total=-1;break }
      total+=best
    }
    if (flat && flat===key) total=1000
    if (total>=0) scored.push({item,score:total+(item.linkOnly?0:1)})
  }
  return scored.sort((a,b)=>b.score-a.score).slice(0,limit).map(r=>r.item)
}

export function iconSvg(name,label='') {
  if (!Object.hasOwn(icons,name)) throw Error('Lucide')
  const safe=String(label).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
  const access=safe?'role="img" aria-label="'+safe+'"':'aria-hidden="true" focusable="false"'
  return '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" '+access+' data-lucide="'+name+'">'+
    (safe?'<title>'+safe+'</title>':'')+icons[name][0]+'</svg>'
}
