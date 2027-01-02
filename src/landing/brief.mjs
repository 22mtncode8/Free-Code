// A compact local model supplies copy and items. Layout, links and interactions
// are implemented locally. Fall back to normal code generation for custom work.
const food=/мексиканск|ресторан|кафе|кофейн|пекарн|пиццер|кондитерск|такери|\b(?:taqueria|restaurant|caf[eé]|coffee shop|bakery|bistro|pizzeria)\b/iu
const creative=/портфолио|\bportfolio\b/iu
const studio=/студии|студия|ателье|мастерск|бюро|агентств|\b(?:studio|atelier|agency|workshop)\b/iu
// Only accept vocabulary understood by the renderer. An unknown feature,
// constraint, currency, number, language or second quoted phrase goes to
// normal generation. The first quoted phrase is reserved for the brand.
const generic=new Set((
  'создай сделай сверстай напиши разработай сгенерируй подготовь собери пожалуйста теперь мне нужен для с и о по из под названием '+
  'сайт веб вебсайт страницу лендинг html в файл одним файлом главную '+
  'create make build design write generate please now new me a an the for with of and in called named '+
  'html web site website landing page webpage single one responsive modern beautiful clean simple small'
).split(' '))
const look=/^(?:нов|красив|стильн|современн|привлекательн|адаптивн|одностраничн|прост|небольш|лаконичн|готов|крут|профессиональн)(?:ый|ой|ий|ую|юю)$/iu
const topics={
  menu:/^(?:мексиканск(?:ий|ого|ой|ая|ую)|ресторан(?:а|ный|ного)?|кафе|кофейн[ияю]|пекарн[яию]|пиццери[яию]|кондитерск(?:ая|ой|ую)|такери[яию]|меню|цен(?:а|ы|ой|ами)|описани(?:е|я|ем|ями)|подробн(?:ое|ым|ыми|ые)|кажд(?:ого|ой)|блюд(?:о|а|ами)?|напитк(?:а|ов|ами)|вкусн(?:ое|ые|ых)|кухн(?:я|и|ей)|mexican|taqueria|restaurant|caf[eé]|coffee|shop|bakery|bistro|pizzeria|menu|prices?|each|detailed|descriptions?|dishes|dish|drinks?)$/iu,
  studio:/^(?:студи[яию]|ателье|мастерск(?:ая|ой|ую)|бюро|агентств[оа]|услуг(?:и|ами)?|studio|atelier|agency|workshop|services?)$/iu,
  portfolio:/^(?:портфолио|работ(?:ы|ами)?|проект(?:ы|ами)?|portfolio|projects?|work)$/iu
}
const craft=/^(?:дизайн(?:а|ер|ера)?|графическ(?:ий|ого)|веб|архитектор(?:а)?|архитектур[ыа]|керамики|художник(?:а)?|иллюстратор(?:а)?|фотограф(?:а|ии)?|интерьер(?:а|ов)|разработчик(?:а)?|программист(?:а)?|designer|graphic|developer|artist|architect|architecture|illustrator|photographer|photography|ceramics|pottery|interior)$/iu
function supported(body,kind) {
  if (/[^\p{L}\s.,!?—–-]/u.test(body)) return false
  return body.toLowerCase().split(/[\s.,!?—–-]+/u).filter(Boolean).every(word=>
    generic.has(word) || look.test(word) || topics[kind].test(word) || (kind!=='menu' && craft.test(word)))
}
const quote=/[«“„"]([^»“”"\n]{1,54})[»“”"]/
export function landingIntent(text,config) {
  if (config.quickSites!==true || !['llama','ollama','openai'].includes(config.model.provider) ||
      !['auto','ru','en'].includes(config.responseLanguage) || text.length>280 ||
      !/(?:сайт|лендинг|веб-?страниц|\b(?:site|web[ -]?site|landing page|webpage)\b)/iu.test(text)) return null
  const body=text.replace(quote,' ').replace(/\.html?\b/gi,'')
  const kind=creative.test(body)?'portfolio':food.test(body)?'menu':studio.test(body)?'studio':null
  if (!kind || !supported(body,kind)) return null
  const lang=config.responseLanguage==='auto'?(/[а-яё]/iu.test(body)?'ru':'en'):config.responseLanguage
  const motif=kind!=='menu'?kind:/мексикан|такери|mexican|taqueria/iu.test(body)?'taco':
    /пицц|pizza/iu.test(body)?'pizza':/кофейн|кафе|пекарн|кондитер|coffee|café|cafe|bakery/iu.test(body)?'coffee':'table'
  return {kind,motif,lang,brand:quote.exec(text)?.[1]?.trim()}
}

export function briefMessages(task,{kind,lang,motif},style='full') {
  const menu=kind==='menu'
  const subject=menu?'a restaurant menu':kind==='portfolio'?'a professional portfolio of specific projects':'a studio and its specific services'
  const examples=motif==='taco'?' Use real Mexican dishes. Al pastor is marinated pork with pineapple in a corn tortilla. Esquites is a corn salad. Churros are fried dough with cinnamon.':''
  const item=menu?'dish or drink':'work or service'
  const format='{"brand":"...","category":"...","intro":"...","items":[{"name":"...","group":"...","description":"..."'+(menu?',"price":350':'')+'}]}'
  const examplesRu=motif==='taco'?'Примеры групп. Закуски — гуакамоле (авокадо, лайм и кинза), кесадилья (лепёшка и сыр). Основные блюда — тако аль пастор (свинина, чили и ананас), буррито (рис и фасоль). Десерты — чуррос (жареное тесто, корица и сахар), флан (молоко, яйца и карамель).':''
  const russian=[
    'Напиши текст сайта по-русски. Верни только JSON. brand — точное название из задания или новое короткое, category — род занятий или кухня. В intro напиши одно короткое предложение о том, что мы делаем. Без приветствий, лозунгов, контактов и выдуманных наград.',
    'Ровно шесть разных позиций в items. В каждой укажи короткое название, группу и одну содержательную фразу с конкретными деталями. Используй кириллицу для русских слов. Два или три названия групп на весь список.',
    menu?'В price укажи целую цену в рублях. В описании блюда назови его состав и способ приготовления.'+
      (style==='full'?' Пиши от лица повара. Начинай описание с действия, например «Запекаем», «Томим», «Подаём». Используй разные глаголы и характерные для этой кухни ингредиенты.':''):
      kind==='studio'?'Опиши услуги студии и что именно получит заказчик.':'Покажи конкретные проекты и результат работы.',
    examplesRu,
    'Структура: '+format
  ]
  const retry=lang==='ru'?[
    'Только JSON по схеме '+format+'. Текст по-русски, только кириллица кроме названия бренда. В intro напиши о занятии компании.',
    'Шесть разных позиций в 2–3 группах. Каждой дай отдельное законченное предложение без повторов.',
    menu?'Укажи состав и целые цены в рублях. '+examplesRu:'Назови конкретные работы и их результаты.'
  ]:[
    'Return exactly '+format+' in English. Write a full intro sentence and six distinct items across 2–3 groups.',
    'Give every item a different complete sentence about what it contains or how it was made.',
    menu?'Give positive whole dollar prices.'+examples:''
  ]
  return [
    {role:'system',content:(style==='retry'?retry:lang==='ru'?russian:[
      'Write original, concrete English website copy for '+subject+'. Return only JSON.',
      'Use the exact requested brand (or invent a short one), short category and one intro sentence about how you make two specific items.',
      'Give six distinct items across 2–3 short groups. Each '+item+' needs a specific name and one informative description with different details. No filler, slogans, contacts or Markdown.'+examples,
      menu?'Use realistic positive integer prices in US dollars. Write as the chef. Give ingredients and cooking methods in the active voice.':'',
      'Format: '+format
    ]).filter(Boolean).join(' ')},
    {role:'user',content:task}
  ]
}

const valid=(value,max)=>typeof value==='string' && value.trim().length>0 && value.length<=max &&
  !/[\u0000-\u001f]|\.\.\.|lorem ipsum|https?:\/\/|example\.com|placeholder|[а-яё][a-z]|[a-z][а-яё]/iu.test(value)
export function briefObject(answer) {
  if (typeof answer!=='string' || answer.length>10000) return null
  try { return JSON.parse(answer.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,'')) } catch { return null }
}
export function parseBrief(answer,plan) {
  const data=briefObject(answer)
  if (!data || !valid(data.brand,70) || !valid(data.category,70) || !valid(data.intro,320) ||
      !Array.isArray(data.items) || data.items.length<4 || data.items.length>8) return null
  const names=new Set(),details=new Set(),groups=new Set(),phrases=new Map()
  const sentence=value=>value.trim().length>=16 && (plan.lang==='ru'?/[а-яё]{3}/iu.test(value):/[a-z]{3}/i.test(value))
  if (!sentence(data.intro)) return null
  for (const item of data.items) {
    if (!item || !valid(item.name,90) || !valid(item.group,56) || !valid(item.description,360) ||
        plan.kind==='menu' && (!Number.isSafeInteger(item.price) || item.price<1 || item.price>1000000)) return null
    if (!sentence(item.description)) return null
    for (const phrase of new Set(item.description.toLowerCase().split(/[.?!]/).map(s=>s.trim()))) {
      if (phrase.length<16) continue
      const count=(phrases.get(phrase)||0)+1
      if (count>=3) return null
      phrases.set(phrase,count)
    }
    groups.add(item.group.trim().toLowerCase())
    names.add(item.name.trim().toLowerCase())
    details.add(item.description.trim().toLowerCase())
  }
  if (names.size!==data.items.length || details.size!==names.size || groups.size<2 || groups.size>4) return null
  return {brand:plan.brand || data.brand.trim(),category:data.category.trim(),intro:data.intro.trim(),
    items:data.items.map(({name,group,description,price})=>({
      name:name.trim(),group:group.trim(),description:description.trim(),...(plan.kind==='menu'?{price}:{})
    }))}
}
