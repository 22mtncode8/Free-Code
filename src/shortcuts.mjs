import { polite } from './routing/intent.mjs'
import { mediaRequest } from './routing/media.mjs'
import { desktopRequest } from './routing/desktop.mjs'
import { sitePrompt, siteRequest, newPageDescription, previewDeclined, showCodeOnly } from './routing/site.mjs'
import { inspectionRequest } from './routing/inspection.mjs'
import { exact, named, quoted, projectPath, unquote } from './routing/phrases.mjs'

const create = exact('(?:создай|создать|сделай|create|make) (?:новый |a |a new )?(?:файл|file) '+named+'(?: (?:с (?:текстом|содержимым)|with (?:content|text))[: ]+([\\s\\S]+))?')
const folder = exact('(?:создай|создать|сделай|create|make) (?:новую |a |a new )?(?:папку|директорию|folder|directory) '+named)
const read = exact('(?:прочитай|открой|покажи|read|show) (?:содержимое |content of |the contents of )?(?:файла? |(?:the )?file )?'+named)
const list = /^(?:покажи|выведи|показать|перечисли|какие|show|list)(?: мне| me)? (?:список |the )?(?:файлы|файлов|файлы и папки|files|project files)(?: проекта| в проекте| в корне проекта| in the project)?[.!?]?$/iu
const listIn = exact('(?:покажи|выведи|перечисли|show|list) (?:список |the )?(?:файлы|файлов|файлы и папки|files) (?:в папке |из папки |в каталоге |in (?:the )?(?:folder |directory )?)'+named)
const search = exact('(?:найди|поищи|find|search for) (?:строку |текст |text )?'+quoted+'(?: в проекте| in the project| (?:в папке |в каталоге |in folder |in directory )'+named+')?')
const replaceFirst = exact('(?:замени в |replace in )(?:файле |file )?'+named+' '+quoted+' (?:на|with) '+quoted)
const replaceLast = exact('(?:замени|replace) '+quoted+' (?:на|with) '+quoted+' (?:в|in) (?:файле |file )?'+named)
const extension = /\.[\p{L}0-9]+$/u

function edit(file,oldValue,newValue) {
  const path=projectPath(file)
  const before=unquote(oldValue), after=unquote(newValue)
  if (!path || !before.trim() || before===after) return null
  return {tool:'code.edit',args:{path,before,after}}
}

// A direct route describes one fully specified action. Execution still goes through
// the same plugin registry, validators, permission checks and approval as a model call.
export function shortcut(text) {
  const q = polite(text)
  const inspection=inspectionRequest(q)
  if (inspection) return inspection
  const site=siteRequest(q)
  if (site) return site
  const desktop=desktopRequest(q)
  if (desktop) return desktop
  if (list.test(q)) return {tool:'files.list',args:{path:'.'}}
  const addition = create.exec(q)
  if (addition) {
    const path = projectPath(addition[1])
    if (!path || (addition[2]==null && !extension.test(path))) return null
    return {tool:'files.create',args:{path,content:unquote(addition[2]??'')}}
  }
  const task = q.replace(/[.!]$/u,'')
  for (const [pattern, tool] of [[listIn,'files.list'],[folder,'files.mkdir'],[read,'files.read']]) {
    const match = pattern.exec(task)
    if (!match) continue
    const path = projectPath(match[1])
    if (!path || (tool==='files.read' && !extension.test(path))) return null
    return {tool,args:{path}}
  }
  const find = search.exec(task)
  if (find) {
    const query=unquote(find[1])
    const path=find[2] && projectPath(find[2])
    if (!query.trim() || (find[2] && !path)) return null
    return {tool:'files.search',args:path?{query,path}:{query}}
  }
  const byFile = replaceFirst.exec(task)
  if (byFile) return edit(byFile[1],byFile[2],byFile[3])
  const byValue = replaceLast.exec(task)
  if (byValue) return edit(byValue[3],byValue[1],byValue[2])
  if (/^(?:покажи версию unity|определи версию (?:проекта )?unity|show (?:the )?unity (?:project )?version)$/iu.test(task)) {
    return {tool:'unity.info',args:{}}
  }
  return mediaRequest(q)
}

// Generate a single new file when both the task and destination are explicit.
// Unlike literal files.create, the contents must be produced by the connected model.
const fileFirst = exact('(?:создай|напиши|сделай|сгенерируй|сгенерировать|create|write|make|generate) (?:новый |a |a new )?(?:файл|file) '+named+'(?:\\s*[:—]| с кодом для | containing )\\s*([\\s\\S]+)')
const fileLast = exact('((?:напиши|создай|сделай|сгенерируй|сгенерировать|реализуй|write|create|implement|build|generate) .{3,2000}?) (?:в (?:новый )?файл|и сохрани в(?: файл)?|(?:and )?save (?:it )?(?:as|to)|in (?:a new )?file) '+named)
const build = /^(?:(?:создай|создать|напиши|сделай|сгенерируй|сгенерировать|разработай|реализуй|сверстай) (?:мне )?|(?:make|create|build|write|generate|develop|design) (?:me )?(?:an? )?)(.+)$/iu
const webTask = /^(?:(?:прост[а-я]+|нов[а-я]+|небольш[а-я]+|адаптивн[а-я]+|одностраничн[а-я]+|красив[а-я]+|интерактивн[а-я]+|мини|html|new|simple|small|single[- ]page|responsive|interactive|mini)[- ]){0,4}(?:(?:веб[- ]?)?приложение|(?:браузерную |веб[- ]?)игру|калькулятор|таймер|секундомер|список (?:дел|задач)|сч[её]тчик|web[- ]?(?:app(?:lication)?|game)|app(?:lication)?|browser(?:-based)? game|calculator|timer|stopwatch|to[- ]?do list|counter)(?=$|[\s:,.!«"—-])/iu
const otherStack = /(?:\b(?:react\w*|next|vue\w*|svelte|vite|angular|tailwind\w*|bootstrap|node|npm|django|flask|sql\w*|firebase|express|backend|server|api|python|java|swift|kotlin|typescript|ts|php|ruby|rust|go|lua\w*|electron|tauri|flutter|unity|roblox|godot|unreal|android|ios|windows|linux|macos|desktop|native|mobile|exe|apk|pwa)\b|(?:^|\s)c(?:\+\+|#)|сервер|б[эе]кенд|баз[аыу] данных|мобильн|настольн|десктоп|нативн|виндовс|андроид|телефон|роблокс|юнити|питон|реакт)/iu
const followUp = /(?:[?;]|\b(?:existing|current|my|our|instead|update|change|add|remove|delete|move|replace|read|open|run|deploy|test|install|publish|then|also|explain|discuss|tutorial|example|plan|idea|save|using files)\b|(?:^|[\s,])(?:существующ|текущ|мо[еёийю]|стар[а-я]+|наш[а-я]*|измен[ия]|исправ|доработ|добавь|обнови|замен|открой|прочитай|отправь|проверь|запусти|выполни|установи|удали|затем|потом|объясни|сохрани|опубликуй|в проекте|в папке|в файле|по примеру)|\.[a-z]{2,6}\b|https?:\/\/)/iu

// In a new website brief "add a short description" describes page content.
// Keep actions on other files, projects and existing pages in the agent.
function pageContent(description) {
  if (/(?:проект|репозитор|папк|файл|существующ|предыдущ|текущ|\b(?:repo(?:sitory)?|project|folder|directory|files?|existing|current|previous)\b)/iu.test(description)) return description
  if (/(?:стар|друг|прежн)\p{L}* (?:\p{L}+ ){0,2}(?:сайт|страниц|лендинг)|\b(?:old|other|another|prior) (?:[\w-]+ ){0,2}(?:web[- ]?)?(?:site|page)\b/iu.test(description)) return description
  return description
    .replace(/(?<!\p{L})сохрани (?:предоставленный |исходный |точный )?(?:текст|названия|цены|подписи) (?:без изменений|дословно)(?=$|[\s,.!])/giu,'')
    .replace(/(?<!\p{L})добавь (?=(?:на (?:сайт|страницу) )?(?:(?:\d+|одн[оу]|дв[ае]|три|четыре|пять|шесть|[а-яё]+(?:ый|ий|ой|ую|юю|ое|ее|ые|ие)) ){0,3}(?:описани|заголов|текст|фото|картинк|иллюстраци|изображени|меню|цен[уы]|галере|кнопк|ссылк|секци|раздел|блок|карточк|список|таблиц|вкладк|фильтр|переключател|анимаци|форм[уы]|расписани|контакт))/giu,'')
    .replace(/\badd (?=(?:an? |the )?(?:(?:\d+|one|two|three|four|five|six|short|brief|large|small|interactive|responsive|animated|hero|photo|contact|product) ){0,3}(?:description|title|headline|text|copy|photo(?:graph)?|picture|illustration|image|menu|price|galler(?:y|ies)|button|link|section|block|card|list|table|tab|filter|switch(?:er)?|animation|form|schedule|contact)s?\b)/gi,'')
}

// These exceptions describe the page's audience or responsive layout.
// Keep the full original wording for the model and leave app routing alone.
function standalonePage(description) {
  if (/(?:^| )(?:и|плюс|отдельное) (?:новое |веб[- ]?)?приложение(?!\p{L})/iu.test(description)) return false
  const constraints=pageContent(description)
    .replace(/(?<=для )(?:моего|моей|моих|нашей|нашего|наших) (?!проект|код|страниц|сайт|файл|папк|приложени|репозитори)/giu,'')
    .replace(/\bfor (?:my|our) (?!project|code|files?|folders?|repos?|app|(?:web[- ]?)?(?:site|page))/gi,'for ')
    .replace(/(?:контактн\p{L}* |номер\p{L}* |мобильн\p{L}* )телефон\p{L}*|телефон(?=[ :+()—-]*\d)/giu,' ')
    .replace(/(?:^| )(?:на (?:телефоне|телефонах|мобильных устройствах)|(?:для|под) (?:телефон(?:а|ы|ов)?|мобильны[ех] устройства?)|мобильной (?:версией|адаптацией)|мобильн(?:ый|ую)(?= (?:сайт|страницу|лендинг)))(?!\p{L})/giu,' ')
    .replace(/\b(?:mobile[- ](?:first|friendly|layout|view|version)|(?:desktop and mobile|mobile and desktop)(?! (?:apps?|applications?)\b))\b/gi,'')
    .replace(/\b(?:do not|don['’]t|never) open\b|\bwithout opening\b/gi,'')
  if (otherStack.test(constraints) || followUp.test(constraints)) return false
  return !/(?:многостраничн|(?:нескольк\p{L}*|\d+) страниц|файл(?:ах|ов|ами)|в отдельн\p{L}* файл|из (?:проекта|папки)|скопируй|перенеси|\b(?:multi[- ]?page|(?:multiple|\d+) pages|files|separate (?:html|css|js)|apps?|applications?|edit|execute|upload|send|push|copy to)\b)/iu.test(description)
}

// Explicit target files are handled separately. Only default to index.html
// for a fresh, standalone app that doesn't imply a particular framework.
function standalone(query) {
  if (query.length>2000) return null
  const task=sitePrompt(query)
  const description = build.exec(task)?.[1]
  if (!description) return null
  if (newPageDescription(description)) {
    if (!standalonePage(description)) return null
    // Keep the output format explicit and the client's request last.
    // A website need not have controls unless the brief calls for them.
    if (!/калькулятор|calculator/iu.test(description))
      return {path:'index.html',standalone:true,task:'Standalone HTML page:\n'+query}
  } else if (/^design /i.test(task) || !webTask.test(description) || otherStack.test(description) || followUp.test(description)) return null
  if (/^(?:(?:веб[- ]?)?приложение|app(?:lication)?)(?: для| for)?[.!]?$/iu.test(description)) return null
  const controls = /калькулятор|calculator/iu.test(description)
    ? ' Calculate with arithmetic operators directly. Never use eval or Function constructors.' : ''
  // Give small local models a concrete input/output contract for an otherwise
  // unspecified calculator. Leave custom layouts and specialist calculators alone.
  const simple = /^(?:(?:прост[а-я]+|нов[а-я]+|simple|new) )?(?:(?:веб[- ]?)?приложение[- :]+)?[«"]?(?:калькулятор|calculator(?: (?:web )?app)?)[»"]?[.!]?$/iu.test(description)
  const example = simple
    ? '\nUse two labeled number inputs with ids a and b. Place four clearly labeled buttons for +, -, *, / and an output element with id result. Each button calls calculate(op). In JS read both inputs as numbers, use a switch on op and display the result in result.textContent. Handle division by zero. No expression parser.'
    : ''
  return {
    path: 'index.html', standalone:true,
    task: query+'\nBuild this as one complete standalone HTML document with inline CSS and JavaScript. Implement working controls and all requested interactions.'+controls+' No external dependencies. Start with <!doctype html>.'+example
  }
}

// An explicit request for a code snippet in the reply is different from a
// request to modify the project. Named file operations retain their own flow.
const replyFormats=[
  /(?:^|[\s,.:;!?])только (?:покажи|пришли|дай|выведи|верни) (?:мне )?(?:исходный )?код(?![\p{L}\d_])/iu,
  /\bonly (?:show|send|give|provide|return) (?:me )?(?:the )?(?:source )?code\b/iu,
  /(?:^|[\s,.:;!?])(?:верни|покажи|пришли|дай|выведи|напиши|в ответе) (?:мне )?только (?:сам )?(?:исходный )?код(?![\p{L}\d_])/iu,
  /\b(?:return|give|send|show|output|provide|respond with|reply with) (?:me )?(?:only (?:the )?(?:source )?code|(?:the )?(?:source )?code only)\b/iu,
  /(?:^|[.!?:,] )(?:только (?:исходный )?код|(?:source )?code only)[.!]?$/iu,
  /(?:поверни|покажи) (?:лише|тільки) код|вярні толькі код|тек кодты қайтар/iu,
  /nur (?:den )?(?:quell)?code\b|(?:solo|sólo|apenas) (?:el |o )?código(?!\p{L})|(?:seulement|uniquement) le code\b/iu,
  /solo (?:il )?codice\b|tylko kod\b|(?:yalnızca|sadece) kodu?\b/iu,
  /(?:الكود|الشيفرة) فقط|(?:केवल|सिर्फ़?) कोड|只(?:返回|输出|輸出)(?:源)?代[码碼]|コード(?:だけ|のみ)|코드만/u
]
const noFileWork=/(?:^|[\s,.:;!?])(?:без (?:создания|записи|сохранения|изменения) (?:в )?файл|не (?:нужно |надо )?(?:записыва|запиши|записать|пиши|писать|запуска|выполня|запусти|сохран|создава|создай|меняй|изменя|трогай|редактируй)|(?:do not|don['’]t|never|without) (?:run|save|execute|edit|writ|creat|chang|modif))/iu
const projectAction=/(?:^|[\s,.:;!?])(?:создай (?:новый )?файл|в (?:новый )?файл(?![\p{L}])|запиши в|сохрани|запусти|выполни|отредактируй|измени (?:файл|проект)|(?:save|run|execute|edit|write to|create (?:a |the )?(?:new )?file)\b)/iu
const namedEdit=/(?:^|[\s,.:;!?])(?:исправь|доработай|измени|обнови|замени|fix|update|change|replace) [^!?\n]{0,100}?(?:файл|проект|file\b|project\b|[^\s]+\.[a-z\d]{1,8}\b)/iu

export function codeInReply(text) {
  const request=polite(text).normalize('NFC').replace(/\s+/g,' ')
  // A no-save request must never enter a file-writing branch, even if the
  // model answers with a syntactically valid files.create command.
  const task=sitePrompt(request)
  if (!create.test(task) && !fileFirst.test(task) &&
      (build.test(task) || /^(?:исправь|доработай|улучши|переделай|измени|обнови|поменяй|добавь|убери|замени|поправь|редактируй|fix|edit|improve|update|change|replace|add|remove|redesign) /iu.test(task))) {
    const unsaved=/(?:^|[\s,.:;!?])(?:без (?:создания|записи|сохранения)|не (?:нужно |надо )?(?:сохраняй|записывай|запиши|сохранять|записывать)(?: (?:его|е[её]|это|код|сайт|страницу|результат))?)(?: на диск| (?:в )?файл[аы]?)?(?=$|[,.;!?]| и )/iu
    const noCreation=build.test(task) && /не (?:нужно |надо )?(?:создавай|создать|создавать) (?:новы[йе] )?файл[аы]?(?!\p{L})/iu.test(task)
    if (unsaved.test(task) || noCreation || /только (?:код )?в чате?(?!\p{L})|\b(?:do not|don['’]t|never) (?:save|write to disk|create (?:any )?files?)\b|\bwithout (?:writing|saving|creating) (?:to )?(?:any |a )?files?\b|\bonly (?:the code )?in (?:the )?chat\b/iu.test(task)) return true
    if (!build.test(task) && showCodeOnly(task)) return true
  }
  if (!replyFormats.some(pattern=>pattern.test(request))) return false
  if (noFileWork.test(request)) return true
  return !projectAction.test(request) && !namedEdit.test(request) && !fileFirst.test(request) && !fileLast.test(request)
}

// A descriptive cue only. This never grants access to project files,
// changes a target path, selects a framework or authorizes a preview.
export function newWebsiteTask(text,{standalone=false}={}) {
  const description=build.exec(sitePrompt(text))?.[1]
  return !!description && newPageDescription(description) && (!standalone || !otherStack.test(description))
}

export function generatedSiteRequest(text) {
  const query=sitePrompt(text)
  const description=build.exec(query)?.[1]
  if (!description || !/(?:^|[\s-])(?:(?:веб[- ]?)?сайта?|лендинга?|(?:веб[- ]?)?страниц[уы]|web[- ]?(?:site|page)|site|landing page|html)(?![\p{L}\d_])/iu.test(description)
    || codeInReply(query) || noFileWork.test(query) || previewDeclined(query) || /[?;]/u.test(query)) return false
  // Preview may exempt an exact new file from a second confirmation. A mere
  // mention of a website in a question or other task is not sufficient.
  if (fileFirst.test(query) || fileLast.test(query.replace(/[.!]$/u,''))) return /\.html$/i.test(creationRequest(query)?.path||'')
  const page=description.replace(/(?:,? и открой(?: его| её| ее)?(?: в браузере)?| and open(?: it)?(?: in the browser)?)[.!]?$/iu,'')
  return (newPageDescription(page) || /^(?:код (?:сайта|страницы)|html\b)/iu.test(page)) && standalonePage(page)
}

export function creationRequest(text) {
  const query = polite(text)
  if (codeInReply(query)) return null
  const start = fileFirst.exec(query)
  const end = !start && fileLast.exec(query.replace(/[.!]$/u,''))
  if (!start && !end) return standalone(query)
  const path = projectPath(start?start[1]:end[2])
  const task = (start?start[2]:end[1]).trim()
  if (!path || !task || !/\.(?:mjs|cjs|js|jsx|tsx?|py|html?|css|rs|go|java|cpp|cs|lua|luau|rb|sh|ps1|php|swift|sql|md|json|yaml|yml|xml|svg|txt)$/iu.test(path)) return null
  if (end && !/(?:код|програм|функци|метод|скрипт|класс|компонент|страниц|сайт|html|python|javascript|typescript|function|program|script|code|class|component|page|website)/iu.test(task)) return null
  if (/(?:запусти|выполни|удали|отправь|переименуй|перемести|замени|\b(?:run|execute|delete|send|rename|move|replace)\b)/iu.test(task)) return null
  return {path,task}
}
