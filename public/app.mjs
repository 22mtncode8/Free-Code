import { $, $$, api, post, stream, close, modal, menu, hideMenu, panel, icon, ib, button, field, area, submit as submitButtons, esc, hint, notify, failure, shortModel, previewText, codeBlock } from './ui.mjs'
import { preferences, modes } from './preferences.mjs'
import { showTaskHistory } from './history-task.mjs'
import { deviceLabel, deviceNote, modelSetup } from './model-setup.mjs'
import { scheduleEstimate } from './compare.mjs'
import { plugins } from './plugins.mjs'
import { requirement, recovery } from './installer.mjs'
import { projects } from './projects.mjs'
import { bindStudio, attachmentSize } from './studio-paste.mjs'
import { windowApproval, runningWindows, windowStatus, animationCard } from './agent-output.mjs'
import { visitorDialog } from './visitor.mjs'
import { installProjectCheck } from './project-check.mjs'
import { openForge } from './forge.mjs'
import { bindShell, setLanguage, t, catalogText, locale } from './i18n.mjs'
import { taskModes, efforts } from './choices.mjs'
import { ideas } from './ideas.mjs'
import { apiHub } from './api-hub.mjs'
import { cloudMode } from './cloud-mode.mjs'
import { cloudChatConfig, cloudProviders, cloudSpec } from './cloud-catalog.mjs'
import { modelLibrary } from './model-library.mjs'
import { capability, remoteRecipients } from './capabilities.mjs'
import { modesFor, timeDialog, planProgress, planElapsed } from './continuous-ui.mjs'
import { queueUI } from './queue-ui.mjs'
import { creationTarget } from './queue.mjs'
import { renderSiteResults, siteResultSlot } from './site-result.mjs'
import { canVisit, designVariant, designVariantButton, layoutAction, layoutButton, qualityReport } from './quality-ui.mjs'
import { updateUI } from './updates.mjs'

const s={messages:[], folded:new Set(), id:null}
const prompt=$('#prompt'), shell=$('#shell'), thread=$('#thread')
const tasks=new Map(),drafts=new Map(),pending=[]
const row=()=>s.chats.find(c=>c.id===s.id)
const project=()=>s.projects.find(p=>p.id===row()?.project)
installProjectCheck(project,()=>s.id)
const draft=()=>drafts.get(s.id) || {text:'',files:[]}
const queue=queueUI({s,tasks,run:submit,interrupt})
const mobile=matchMedia('(max-width: 800px)')
const dark=matchMedia('(prefers-color-scheme: dark)')
let onConfirm, frame=0, earlier=false

function theme() {
  const name=s.config.theme
  document.documentElement.dataset.theme = name==='system' ? dark.matches?'dark':'light' : name
}
function confirm(title,text,label,fn) {
  onConfirm=fn
  modal(title,hint(text)+'<div class="actions">'+button('close','','Отмена','','secondary')+button('confirm','',label,'','destructive')+'</div>')
}
async function configure(patch) {
  s.config=await api('settings',{patch})
  renderShell()
  if (s.id && ['taskMode','model','routing','mode'].some(key=>key in patch)) await loadCheckpoint(s.id)
  if ('responseLanguage' in patch || 'permissions' in patch || 'mode' in patch || 'taskMode' in patch) {
    renderThread()
    renderAttachments()
    if (!$('#files').hidden) await explorer.browse()
  }
}
async function loadCheckpoint(id) {
  const [saved,unfinished]=await Promise.all([api('checkpoint',{chat:id}),api('unfinished',{chat:id})])
  if (s.id===id) s.unfinished=unfinished
  if (s.id===id) {s.checkpoint=saved;renderThread()}
}
async function refresh() {
  Object.assign(s,await api('state'))
  queue.sync()
  renderShell()
  if (row() && !tasks.has(s.id)) await loadCheckpoint(s.id)
}
const named = name=>['Мой проект','Новый чат'].includes(name)?t(name):name
function renderShell() {
  setLanguage(s.config)
  theme()
  updates.render()
  runningWindows(s)
  $('#ideas').innerHTML=ideas(icon,capability(s.config.model)==='basic')
  const chat=row()
  if (!chat) return
  const p=project()
  $('#crumb').innerHTML=icon('folder',17)+'<span>'+esc(named(p.name))+'</span>'
  $('#crumb').title=p.root
  $('#title').textContent=named(chat.name)
  $('#projects').innerHTML=s.projects.map(p=>{
    const collapsed=s.folded.has(p.id)
    return `<div class="nav-row project"><button data-action="toggle-project" data-id="${p.id}" aria-expanded="${!collapsed}">${icon(collapsed?'right':'down',14)}${icon('folder',17)}<span>${esc(named(p.name))}</span></button>
      ${ib('new-chat','plus','Новый чат в проекте',p.id)}${ib('project','more','Действия с проектом',p.id)}</div>`
      +(collapsed?'':s.chats.filter(c=>c.project===p.id).map(c=>`<div class="nav-row chat-row ${c.id===s.id?'active':''}">
      <button data-action="select" data-id="${c.id}" title="${esc(named(c.name))}" ${c.id===s.id?'aria-current="page"':''}>
      ${tasks.has(c.id)?'<span class="spinner"></span>':icon('chat',15)}<span>${esc(named(c.name))}</span></button>${ib('chat-menu','more','Действия с чатом',c.id)}</div>`).join(''))
  }).join('')
  const pin=project()?.pin
  let lock=$('#project-pin')
  if (!lock) {
    lock=document.createElement('button')
    lock.type='button'
    lock.id='project-pin'
    lock.dataset.action='project-pin'
    $('#model').after(lock)
  }
  lock.className='icon'
  lock.innerHTML=icon(pin?'check':'plus',16)
  lock.setAttribute('aria-pressed',String(!!pin))
  lock.title=pin?'Закреплено за проектом · '+pin:'Закрепить модель за проектом'
  lock.setAttribute('aria-label',lock.title)
  if(project()?.pinMissing) {
    const label=cloudText('Выберите модель проекта','Choose a project model')
    lock.title=pin+' · '+cloudText('Модель недоступна. Смените её или снимите закрепление.',
      'Model unavailable. Change or unpin it to continue.')
    lock.setAttribute('aria-label',lock.title)
    const button=$('#model')
    button.classList.remove('remote')
    button.dataset.action='project-pin'
    button.innerHTML=icon('cpu',17)+'<span>'+esc(label)+'</span>'+icon('down',13)
    button.title=lock.title
    button.setAttribute('aria-label',button.title)
  }
  const mode=modes.find(x=>x[0]===s.config.mode)
  $('#mode').innerHTML=icon(mode[2],17)+'<span>'+esc(t(mode[1]))+'</span>'+icon('down',13)
  $('#mode').title=t('Доступ')+' · '+t(mode[1])
  $('#mode').setAttribute('aria-label',$('#mode').title)
  for(const [selector,choices,key,title] of [['#task-mode',taskModes,'taskMode','Режим модели'],['#effort',efforts,'effort','Усилие']]) {
    const [,label,symbol]=choices.find(x=>x[0]===s.config[key])
    const el=$(selector)
    el.innerHTML=icon(symbol,17)+'<span>'+esc(t(label))+'</span>'+icon('down',13)
    if (key==='taskMode' && s.config[key]==='continuous') $('span',el).textContent+=' · '+s.config.continuousMinutes+'′'
    el.title=t(title)+' · '+$('span',el).textContent
    el.setAttribute('aria-label',el.title)
    el.setAttribute('aria-haspopup','menu')
  }
  renderModelStatus()
  const busy=tasks.has(s.id)
  $('#send').classList.toggle('busy',busy)
  $('#send').innerHTML=icon(busy?'stop':'up',21)
  $('#send').title=t(busy?'Остановить':'Отправить')
  $('#send').setAttribute('aria-label',$('#send').title)
  queue.render()
}
function readable(value) {
  try {return JSON.parse(value)} catch {return null}
}
function describeAction(call) {
  const block = value=>'<pre class="info">'+esc(value)+'</pre>'
  const args=call.args
  if (call.tool==='terminal.openPython')return windowApproval(args)
  if (call.tool==='site.react')return block(args.path)+
    hint(cloudText('Free Code соберёт React во временной папке. При необходимости скачает React, React DOM, Scheduler и esbuild из реестра npm. Скрипты пакетов отключены.',
      'Free Code builds React in an isolated folder and may download React, React DOM, Scheduler and esbuild from the npm registry. Package scripts are disabled.'))+
    block(args.files.join(' · '))+'<details><summary>'+esc(cloudText('Исходник','Source'))+'</summary>'+block(args.content)+'</details>'
  if (call.tool==='code.edit' && Array.isArray(args.changes)) return args.changes.map(({path,before,after},index)=>
    `<div><label><input type="checkbox" checked data-change="${index}"> ${esc(path)}</label>
      <details class="context"><summary>Посмотреть правку</summary>
      <p class="danger">${esc(t('Было'))}</p>${block(before)}<p class="ok">${esc(t('Станет'))}</p>${block(after)}</details></div>`).join('')
  if (call.tool==='site.open' || call.tool==='site.screenshot') return block(args.path)+
    (args.capture?hint('Снимок страницы будет показан в этом чате.'):'')
  if (call.tool==='desktop.openFolder' || call.tool==='desktop.moveFolder') {
    const show=value=>String(value).replace(/^@desktop(?=\/|$)/i,'Рабочий стол')
    return block(show(args.path)+(call.tool==='desktop.moveFolder'?' → '+show(args.destination):''))
  }
  if (call.tool==='project.context') return hint('Free Code прочитает подходящие файлы текущего проекта для этого запроса.')
  if (call.tool==='code.inspect') return hint('Найти проверки и сценарии плейтеста в проекте.')
  if (['image.draw','image.generate','animation.render'].includes(call.tool)) {
    const defaults={'image.draw':[1200,900],'image.generate':[512,512],'animation.render':[480,360]}
    const [width,height]=defaults[call.tool]
    return '<div class="media-confirm">'+icon(call.tool==='animation.render'?'play':'image',24)
      +'<div><strong>'+esc(args.output)+'</strong><small dir="ltr">'+esc(args.width??width)+' × '+esc(args.height??height)+' px</small></div></div>'
      +(args.prompt?'<p class="prose">'+esc(args.prompt)+'</p>':'')
      +'<details class="context"><summary>'+esc(t('Подробности'))+'</summary>'+block(JSON.stringify(args,null,2))+'</details>'
  }
  if (call.tool==='files.create')return '<strong>'+esc(args.path)+'</strong>'+block(args.content)
  if (call.tool==='code.edit')return '<strong>'+esc(args.path)+'</strong><p class="danger">'+esc(t('Было'))+'</p>'+block(args.before)+'<p class="ok">'+esc(t('Станет'))+'</p>'+block(args.after)
  return block(JSON.stringify(args,null,2))
}
function summary(m) {
  const {tool,failed}=m.detail
  if(failed)return ''
  const result=readable(m.content)
  if(tool==='site.react' && result?.source) return hint(cloudText('Сборка React прошла. Откройте страницу и проверьте её в браузере.',
    'React build passed. Open the page and check it in your browser.'))+'<div class="results">'+
    button('preview','file',result.source,result.source)+button('task-history','repeat','Изменения задачи',m.seq)+'</div>'
  if (tool==='files.list' && Array.isArray(result)) {
    const dir=readable(m.detail.args)?.path
    const base=dir && dir!=='.'?dir.replace(/[\\/]+$/,'')+'/':''
    return result.length ? '<div class="results">'+result.slice(0,40).map(name=>name.endsWith('/')?
      button('open-dir','folder',name,base+name.slice(0,-1)):button('preview','file',name,base+name)).join('')
      +(result.length>40 ? button('open-dir','folder','Показать все',dir||'.'):'')+'</div>' : hint('Папка пуста')
  }
  if (tool==='files.read' && typeof result?.content==='string')return '<pre class="info">'+esc(result.content)+'</pre>'
  if (tool==='terminal.run' && result)return '<pre class="info">'+esc([result.stdout,result.stderr,t('Код завершения')+' · '+result.exitCode].filter(Boolean).join('\n'))+'</pre>'
  if (result?.method)return hint(result.method)
  if (!m.detail.path && m.content.length<=3000) return '<pre class="info">'+esc(result?JSON.stringify(result,null,2):m.content)+'</pre>'
  return ''
}
const routeNames={default:'Основная модель',code:'Код',analysis:'Анализ',vision:'Распознавание изображений',image:'Графика',fallback:'Резервная модель'}
function cloudText(ru,en) { return locale()==='ru'?ru:en }
const chatConfig=id=>cloudChatConfig(s.config,s.remote?.cloud,id)
const chatServices=()=>[...new Set(s.remote?.cloud?.routes.map(r=>r.service))]
const serviceName=id=>cloudProviders.find(p=>p.id===id)?.name||id
function modelStatus() {
  const {pin,pinProvider,pinMissing}=project()
  const selected=pin && [s.config.model,...Object.values(s.config.routing)].find(item=>
    item?.provider===pinProvider && (item.model || item.gguf)===pin) || chatConfig(s.id).model
  const active=tasks.get(s.id)?.route
  const route=active?.model && active.role!=='image'?active:null
  const model=route||selected
  const remote=!!(model.cloud || model.remote || model.provider==='remote')
  const cloud=!pinMissing && (model.cloud || (remote && selected.cloudId && !model.remote))
  const service=cloud && (model.service || selected.cloudService || s.remote?.cloud?.routes?.[0]?.service)
  // The free router can return a specific model whose native controls were
  // never sent. Its actual ID belongs in the label, its request ID in help.
  const help=cloud?cloudEffortHelp(cloudSpec(service,model.requestedModel||model.model)):''
  return {model,route,remote,cloud,service,help}
}
function renderModelStatus() {
  const {model,route,remote,cloud,service,help}=modelStatus()
  const effort=$('#effort')
  effort.title=[t('Усилие'),$('span',effort).textContent,help].filter(Boolean).join(' · ')
  effort.setAttribute('aria-label',effort.title)
  const openHelp=$('#popover [data-model-effort]')
  if(openHelp) {
    openHelp.textContent=help
    openHelp.hidden=!help
  }
  if(project().pinMissing)return
  const button=$('#model')
  const multiple=cloud && chatServices().length>1
  button.dataset.action=multiple?'cloud-picker':cloud?'cloud-mode':'models'
  button.classList.toggle('remote',remote)
  const flag=multiple?(!route && !model.cloudService?cloudText('Авто','Auto'):serviceName(service).split(' (')[0]):
    cloud?cloudText('Облако','Cloud'):'API'
  const label=cloudSpec(service,model.model)?.name||shortModel(model)
  button.innerHTML=icon(remote?'globe':'cpu',17)+(remote?'<b class="provider-flag">'+flag+'</b>':'')+'<span>'+esc(label)+'</span>'+icon('down',13)
  const engine={ollama:'Ollama',llama:'llama.cpp',directml:'DirectML',openai:t('Локальный API'),remote:t('Используется внешний API'),
    disk:cloudText('С диска','Disk inference'),transformers:'Transformers'}[model.provider]||model.provider
  button.title=route?routeName(route):[cloud&&serviceName(service),shortModel(model),engine,Number(model.context).toLocaleString(locale())+' '+t('токенов')].filter(Boolean).join(' · ')
  if(multiple)button.title+=' · '+cloudText('Сменить сервис для этого чата','Switch service for this chat')
  button.setAttribute('aria-label',button.title)
}
function cloudEffortHelp(spec) {
  if(spec?.reasoningSwitch) return cloudText(
    'Высокое и максимальное усилие включают рассуждение модели. Низкое и среднее оставляют его выключенным.',
    'High and maximum enable model reasoning. Low and medium leave it off.')
  return spec?.efforts.length?cloudText('Усилие применяется к агенту и модели. Максимальное для этой модели соответствует высокому.',
    'Effort applies to both the agent and the model. Maximum maps to high for this model.'):
    cloudText('Усилие регулирует проверки агента. Уровень рассуждения выбирает облачный сервис.',
      'Effort controls agent checks. The cloud service manages model reasoning.')
}

function routeName(route) {
  if (!route?.model) return ''
  const provider=cloudProviders.find(p=>p.id===route.service)?.name
  const level=efforts.find(row=>row[0]===route.modelEffort)
  const role=route.role==='translation'?cloudText('Перевод','Translation'):
    route.cloudFallback?cloudText('Резервная модель','Fallback model'):t(routeNames[route.role])
  return [role,provider,shortModel(route),deviceLabel(route),
    level?t('Усилие')+' '+t(level[1]).toLocaleLowerCase(locale()):'',
    typeof route.modelReasoning==='boolean'?(route.modelReasoning?cloudText('Рассуждение включено','Reasoning on'):
      cloudText('Рассуждение выключено','Reasoning off')):'',
    route.trimmed?cloudText('Сокращена история','Shortened context')+' ('+route.trimmed+')':'',
    route.compacted?t('История сжата'):''].filter(Boolean).join(' · ')
}
function routeChip(route) {
  if (!route?.model) return ''
  const info=[route.gpuName,route.offloadedLayers>0?t('Слои на GPU')+' '+route.offloadedLayers+'/'+route.totalLayers:'',
    deviceNote(route),route.context?Number(route.context).toLocaleString(locale())+' '+t('токенов'):''].filter(Boolean).join(' · ')
  const reasons={code:'Для работы с кодом',analysis:'Для разбора задачи',vision:'Для обработки изображения',image:'Для создания изображения',fallback:'Выбранная модель недоступна',default:'Общий запрос'}
  const why=route.pinned?'Закреплена за проектом':route.automatic===false?'Автовыбор выключен':
    (reasons[route.role]||'')+(route.primary && route.role!=='default'?' · основной профиль':'')
  return '<small class="model-used" title="'+esc(info)+'">'+icon(route.role==='image'?'image':route.cloud||route.remote?'globe':'cpu',13)+'<bdi>'+esc(routeName(route))+'</bdi>'
    +(!route.cloud && route.automatic!==undefined?' · '+esc(t(why)):'')+'</small>'
}
function sourceList(data) {
  const sources=data.sources
  const skipped=(data.skippedStages||[]).filter(label=>!data.unverifiedReply || label!==data.skippedStages.at(-1)).map(label=>'<small class="stage-note">'+esc(t(label))+'</small>').join('')
  if (!sources?.length || s.config.permissions.read!=='allow' || s.config.mode==='chat') return skipped
  return skipped+'<details class="context"><summary>'+esc(t('Контекст проекта'))+' · '+sources.length+'</summary><div class="results">'+sources.map(name=>button('preview','file',name,name)).join('')+'</div></details>'
}
function toolTitle(name) {
  if (name==='telegram.model') return t('Сменить основную модель на ПК')
  if (name==='site.react') return cloudText('Собрать и сохранить проект React','Build and save React project')
  if (name==='site.open') return t('Открыть сайт локально')
  if (name==='site.screenshot') return t('Снимок локального сайта')
  const tool=s.catalog.flatMap(p=>p.tools).find(x=>x.name===name)
  const internal={'project.context':'Контекст проекта','code.inspect':'Проверки проекта','code.playtest':'Плейтест','code.test':'Запуск тестов',attachments:'Файлы проекта'}
  return catalogText(name,tool?.description?.replace(/\.$/,'')||t(internal[name]||name))
}
function needsCPU() {
  const {image}=s.components
  const {imageDevice,imageQuality,sdEngine}=s.config.paths
  return s.installed.includes('image') && image?.backend==='native' && image.engine==='directml' &&
    image.quality==='photo' && imageDevice==='auto' && imageQuality==='photo' && sdEngine!=='webui'
}
function cpuOffer(seq,action) {
  const size=new Intl.NumberFormat(locale(),{style:'unit',unit:'gigabyte',maximumFractionDigits:2,roundingMode:'ceil'})
    .format(s.plans.image.sizes.photo.cpu/1e9)
  const label=t('Установить и продолжить')+' · CPU · '+t('до')+' '+size
  return '<div class="message tool plugin-offer" data-install-plugin="image">'+icon('cpu')
    +'<span>'+esc(t('Для продолжения генерации фото на CPU требуется установить Realistic Vision 5.1.'))+'</span>'
    +button(action,'download',label,seq,'secondary')+'</div>'
}
function message(m,index) {
  const data=m.detail||{}
  if (m.role==='user') return '<div class="message user" dir="auto">'+esc(data.manual?toolTitle(m.content):m.content)
    +(data.create?'<small>'+esc(data.create)+'</small>':'')
    +(data.attachments||[]).map(name=>'<div>'+button('preview','file',name.split('/').pop(),name)+'</div>').join('')
    +(!tasks.has(s.id) && s.config.permissions.read!=='deny' && s.messages[index+1]?.role==='tool'
      ?'<div class="toolbar">'+button('task-history','repeat','Журнал задачи',m.seq)+'</div>':'')+'</div>'
  if (m.role==='tool') {
    if(data.install) {
      const installed=s.installed.includes(data.plugin) && (!data.setup || data.cpuFallback && !needsCPU())
      if (index!==s.messages.length-1 || tasks.has(s.id) && installed) return ''
      if (data.cpuFallback && needsCPU()) return cpuOffer(m.seq,'install-continue')
      const title=catalogText(data.plugin,m.content)
      return '<div class="message tool plugin-offer" data-install-plugin="'+esc(data.plugin)+'">'+icon('blocks')+'<span>'+esc(t(data.setup?'Настройка плагина':'Нужен плагин'))+' · '+esc(title)+(installed?'':requirement(s,data.plugin))+'</span>'
        +button('install-continue',installed?'up':'download',installed?'Повторить запрос':data.setup?'Настроить и продолжить':'Установить и продолжить',m.seq,'secondary')+'</div>'
    }
    if (data.retryImage && index===s.messages.length-1 && needsCPU()) return cpuOffer(m.seq,'cpu-continue')
    const report=qualityReport(s,m)
    if (report?.hidden) return '<div class="message tool">'+esc(toolTitle(data.tool))+' · '+esc(t('Файл недоступен для чтения'))+'</div>'
    const path=typeof data.path==='string'?data.path:null
    const nextEdit=data.revision && s.messages.slice(index+1).find(item=>item.role==='user' || item.detail?.revision)
    const thumbnail=path && !data.failed && /^(image\.(draw|generate)|desktop\.screenshot)$/.test(data.tool) && /\.png$/i.test(path) && s.config.permissions.read==='allow' && s.config.mode!=='chat'
    return `<div class="message tool ${data.failed?'failed':''}"><details>
      <summary>${icon(report?.icon || (data.failed?'danger':'checkCircle'),16)}${esc(toolTitle(data.tool))}${report?.icon?'':' · '+esc(t(data.skipped?'Пропущено':data.failed?'Действие не выполнено':'Выполнено'))}</summary>
      <pre class="info" dir="ltr">${esc(data.tool)}\n${esc(data.args)}${data.failed?'':'\n\n'+esc(m.content)}</pre></details>
      ${data.failed?'<p class="tool-error">'+esc(t(m.content))+'</p>':report?.body || summary(m)}
      ${thumbnail?`<button hidden class="thumbnail" data-action="preview" data-id="${esc(path)}" data-seq="${m.seq}"><img alt="${esc(path)}"></button>`:''}
      ${routeChip(data.route)}${sourceList(data)}${siteResultSlot(m)}
      ${data.tool==='review.repository'?button('forge','git','GitHub / GitLab'):''}
      <div class="toolbar">${path?button('preview','file',path,path):''}${layoutButton(s,m,tasks.has(s.id))}
      ${designVariantButton(s,m,tasks.has(s.id),prompt.maxLength)}
      ${data.revision?button('restore','refresh','Отменить правку',project().id+':'+data.revision):''}
      ${data.revision && !tasks.has(s.id) && !nextEdit?.detail?.revision?button('task-history','repeat','Изменения задачи',m.seq):''}
      ${data.failed&&!data.blocked?recovery(s,data.tool):''}
      ${data.failed&&!s.messages.slice(0,index).findLast(item=>item.role==='user')?.detail.manual?button('retry','refresh','Повторить запрос',m.seq):''}
      ${!data.failed&&!['code.inspect','code.test','code.playtest','site.react'].includes(data.tool)?button('remember','spark','Сохранить как навык',m.seq):''}</div></div>`
  }
  if(m.role==='error')return planProgress(data.continuous)+'<div class="message error">'+esc(t(m.content))
    +(data.draft?'<details class="original draft"><summary>'+esc(t('Непроверенный черновик'))+'</summary>'
      +(data.continuous?.correction?'<p class="review-note"><strong>'+esc(t('Замечание модели'))+'</strong><span dir="auto">'+esc(data.continuous.correction)+'</span></p>':'')
      +codeBlock(data.draft)+'</details>':'')
    +'<div class="toolbar">'
    +(data.siteComparison && canVisit(s,data.siteComparison.path)?button('visit-rejected','monitor','Сравнить версии',m.seq):'')
    +(data.continuous?'':button('retry','refresh','Повторить запрос',m.seq))+button('models','cpu','Модели')+'</div></div>'
  return `<div class="message assistant"><div class="who"><img width="23" height="22" src="/mark.svg" alt="">Free Code${data.stopped?'<small>'+esc(t('Остановлено'))+'</small>':''}</div>
    ${routeChip(data.route)}${routeChip(data.translationRoute)}${planProgress(data.continuous)}<div dir="auto">${data.sourceOnly?codeBlock(m.content):previewText(m.content)}</div>
    ${sourceList(data)}${animationCard(data.animationOutput,s.config)}
    ${data.telegramGuide?button('telegram','phone','Подключить телефон','','primary'):''}
    ${data.unverifiedReply?'<details class="original draft"><summary>'+esc(t('Непроверенный черновик'))+'</summary><p dir="auto">'+esc(data.unverifiedReply)+'</p></details>':''}
    ${data.original?'<details class="original"><summary>'+esc(t('Локальный перевод · Оригинал ответа'))+'</summary><p dir="auto">'+esc(data.original)+'</p></details>':''}
    <div class="toolbar">${ib('copy','copy','Скопировать ответ',m.seq)}${button('remember','spark','Сохранить как навык',m.seq)}</div></div>`
}
const thumbnails=new Map()
function renderImages() {
  const id=project()?.id
  const images=$$('.thumbnail',thread).slice(-6)
  const keys=new Set(images.map(el=>id+':'+el.dataset.seq))
  for (const [key,entry] of thumbnails) {
    if (keys.has(key)) continue
    entry.controller.abort()
    if (entry.url) URL.revokeObjectURL(entry.url)
    thumbnails.delete(key)
  }
  for(const el of images) {
    const key=id+':'+el.dataset.seq
    if(!thumbnails.has(key)) {
      const controller=new AbortController()
      const entry={controller}
      entry.ready=post('/preview',{project:id,path:el.dataset.id},controller.signal).then(res=>res.blob()).then(blob=>{
        if (!controller.signal.aborted && blob.type==='image/png' && blob.size<=12e6) entry.url=URL.createObjectURL(blob)
      }).catch(()=>{})
      thumbnails.set(key,entry)
    }
    const entry=thumbnails.get(key)
    entry.ready.then(()=>{
      if (!el.isConnected || !entry.url) return
      $('img',el).src=entry.url
      el.hidden=false
    })
  }
}
function recoveryCard(task) {
  if (!task) return ''
  return '<div class="plan-resume">'+hint('Задача прервана · '+task.step)
    +'<p>'+esc(task.content.slice(0,240))+'</p>'
    +(task.files.length?hint('Файлы из журнала (до 100 последних сообщений) · '+task.files.join(', ')):'')
    +(task.recoverable?button('task-history','repeat','Проверить и продолжить',task.seq,'secondary'):
      button('recover-task','repeat','Продолжить в черновике',task.seq,'secondary'))+'</div>'
}
function renderThread(bottom=false) {
  const task=tasks.get(s.id)
  $('#chat').classList.toggle('empty',!s.messages.length&&!task)
  thread.innerHTML=(earlier?button('earlier','up','Загрузить предыдущие сообщения','','secondary'):'')
    +s.messages.map(message).join('')
    +(!task && !s.checkpoint?recoveryCard(s.unfinished):'')
    +(!task && s.checkpoint?'<div class="plan-resume">'+(!s.messages.at(-1)?.detail?.continuous?planProgress(s.checkpoint):'')
      +button('resume-plan','repeat','Продолжить по плану','','secondary')
      +(s.messages.length?button('task-history','file','Проверить шаги',s.messages.at(-1).seq):'')+'</div>':'')
    +(task?'<div id="output" class="message assistant"></div><div id="working" role="status"><span class="spinner"></span><div><div><span></span><bdi dir="ltr"></bdi></div><progress hidden></progress></div></div>':'')
  renderImages()
  renderSiteResults(s,task,thread)
  if (task) paint(task)
  if (bottom) thread.scrollTop=thread.scrollHeight
}
function paint(task) {
  if(task!==tasks.get(s.id)||!$('#output'))return
  const sticky=thread.scrollHeight-thread.scrollTop-thread.clientHeight<110
  $('#output').hidden=!task.text && !task.continuous
  if (task.output!==$('#output') || task.shown!==task.continuous || task.printed!==task.text) {
    task.output=$('#output')
    $('#output').innerHTML=planProgress(task.continuous,true)+previewText(task.text)
    task.shown=task.continuous
    task.printed=task.text
  }
  const {render}=task
  const route=render?{role:'image',...render}:task.route
  if(task.shownRoute!==task.route) {
    task.shownRoute=task.route
    renderModelStatus()
  }
  const label=t(task.label)
  const count=render?.steps>1?render.step+' / '+render.steps:''
  $('#working bdi').textContent=count
  $('#working div span').textContent=render?routeName(route):(route?.model?routeName(route)+' · ':'')+label
    +(task.sources?.length?' · '+t('Контекст проекта')+' ('+task.sources.length+')':'')
  const bar=$('#working progress')
  bar.hidden=!count
  if (count) {
    bar.max=render.steps
    bar.value=render.step
    bar.setAttribute('aria-label',label)
  }
  if(sticky)thread.scrollTop=thread.scrollHeight
}
async function select(id) {
  if(!id)return
  const old=row()?.project
  s.id=id
  if(!row())return
  s.folded.delete(row().project)
  localStorage.setItem('currentChat',id)
  shell.classList.remove('mobile-open')
  s.messages=[]
  s.unfinished=null
  s.checkpoint=null
  earlier=false
  renderShell()
  renderThread()
  fill(draft().text,false)
  const [history,savedPlan,unfinished]=await Promise.all([api('messages',{chat:id}),api('checkpoint',{chat:id}),api('unfinished',{chat:id})])
  if(id!==s.id)return
  s.unfinished=unfinished
  s.checkpoint=savedPlan
  const saved=new Set(history.map(m=>m.seq))
  s.messages=[...history,...s.messages.filter(m=>!saved.has(m.seq))]
  earlier=history.length===60
  renderThread(true)
  if(old!==row().project&&!$('#files').hidden)await explorer.browse('.')
}
function resize() {
  prompt.style.height='auto'
  prompt.style.height=prompt.scrollHeight+'px'
  scheduleEstimate(prompt,project()?.id,draft())
}
function renderAttachments() {
  const selected=s.catalog.find(p=>p.id===draft().skill)
  const chip=selected?'<span class="chip">'+icon('spark',14)+esc(selected.name)+ib('detach-skill','close','Убрать')+'</span>':''
  const target=draft().create?'<span class="chip">'+icon('compose',14)+esc(draft().create)+ib('detach-target','close','Убрать')+'</span>':''
  $('#attachments').innerHTML=chip+target+draft().files.map((name,i)=>`<span class="chip">${icon('file',14)}<span class="ellipsis">${esc(name.split('/').pop()+attachmentSize(name))}</span>${ib('detach','close','Убрать',i)}</span>`).join('')
}
function fill(text,focus=true) {
  prompt.value=text
  drafts.set(s.id,{...draft(),text})
  resize()
  renderAttachments()
  if(focus)prompt.focus()
}
function usePlugin(id,example) {
  const p=s.catalog.find(x=>x.id===id)
  const d=draft()
  d.skill=p?.custom?id:undefined
  drafts.set(s.id,d)
  fill(d.text || (p?.custom?'':example||''))
  if(!d.text && !p?.custom) prompt.select()
}
function attachExisting(name) {
  const d=draft()
  if(d.files.length>=6)throw Error('Можно прикрепить до 6 файлов')
  if(!d.files.includes(name))d.files.push(name)
  drafts.set(s.id,d)
  renderAttachments()
}
async function upload(fileList) {
  const id=s.id,projectId=project().id
  for(const f of fileList) {
    if(id!==s.id)break
    if(f.size>8e6 || draft().files.length>=6) throw Error('До 6 файлов по 8 МБ. Для больших файлов выберите папку проекта.')
    const data=await new Promise((resolve,reject)=>{
      const r=new FileReader()
      r.onload=()=>resolve(r.result.split(',')[1])
      r.onerror=()=>reject(r.error)
      r.readAsDataURL(f)
    })
    const name=await api('attach',{project:projectId,name:f.name,data})
    if(id===s.id)attachExisting(name)
  }
  if(!$('#files').hidden)await explorer.browse()
}
function visionApproval(vision) {
  const title=vision.windowTitle?
    cloudText('Передать снимок окна модели зрения?','Share a window screenshot with the vision model?'):
    cloudText('Передать снимок всех мониторов модели зрения?','Share a screenshot of all displays with the vision model?')
  const routes=vision.recipients
  const destination=routes?.length?cloudText('Возможные получатели по порядку','Eligible recipients in order')+
    '<ol>'+routes.map(({service,model})=>'<li>'+esc((cloudProviders.find(p=>p.id===service)?.name||service)+' · '+model)+'</li>').join('')+'</ol>'+
    (routes.some(r=>r.model==='openrouter/free')?hint(cloudText('OpenRouter Free выберет доступную бесплатную модель с поддержкой изображений.',
      'OpenRouter Free will select an available free model that supports images.')):''):
    hint((vision.remote?cloudText('Внешний API','External API'):cloudText('Локальный движок','Local runtime'))+' · '+vision.model)
  return '<h3>'+esc(title)+'</h3>'+hint([vision.windowTitle,vision.path].filter(Boolean).join(' · '))+destination+
    hint(cloudText('Получатель увидит снимок и текст задачи. На экране могут быть личные данные.',
      'Recipients can see the screenshot and the task text. Your screen may contain personal data.'))
}

function approvals() {
  const dialog=$('#approval')
  const entry=pending[0]
  const share=entry?.call.tool==='telegram.send' && entry.remote
  const vision=entry?.call.tool==='vision.screen'?entry.call.args:null
  if(!entry) {dialog.close();return}
  const title=s.chats.find(c=>c.id===entry.chat)?.name || 'Чат'
  const desktop=entry.permissions.some(k=>['mouse','keyboard'].includes(k))
  dialog.innerHTML=`<div class="dialog-title">${icon('shield',22)}<h2>${esc(t('Разрешить действие?'))}</h2></div>
    <div class="body"><h3>${entry.remote?'Telegram · ':''}${esc(toolTitle(entry.call.tool))}</h3>
      ${hint(title+' · '+entry.root)}
      <p>${entry.permissions.map(p=>esc(catalogText('perm.'+p,s.permissions[p][0]))).join(' · ')}</p>
      ${entry.remote?hint('Запрос из Telegram · ID '+entry.owner):''}
      ${vision?visionApproval(vision):
        share?'<h3>Передать через сервер бота в Telegram?</h3><pre>'+esc(entry.call.args.text || 'Снимок всех мониторов · '+entry.call.args.image)+'</pre>':describeAction(entry.call)}
      ${entry.remote?'<button class="secondary" type="button" id="tg-abort">Отключить и остановить Telegram</button>':''}
      ${hint(desktop?'После подтверждения у вас будет 4 секунды, чтобы перейти в указанное окно.':entry.permissions.map(p=>t(s.permissions[p][1])).join('. '))}
      <div class="actions">${button('deny','','Отклонить','','secondary')}${button('allow','check','Разрешить один раз','','primary')}</div></div>`
  if(entry.remote) $('#tg-abort',dialog).onclick=async()=>{
    try {
      await api('telegramDisconnect')
      for(let i=pending.length-1;i>=0;i--) if(pending[i].remote) pending.splice(i,1)
      approvals()
    } catch(error) { failure(error) }
  }
  if(!dialog.open)dialog.showModal()
  $('[data-action=deny]',dialog).focus()
}
async function decide(allow) {
  const selected=allow && pending[0]?.call.args.changes
    ? $$('[data-change]:checked',$('#approval')).map(el=>Number(el.dataset.change)) : undefined
  if (selected && !selected.length) throw Error('Выберите файлы для записи')
  const entry=pending.shift()
  if(!entry)return
  approvals()
  await api('decide',{id:entry.id,allow,selected})
}
function enqueue() {
  if (!prompt.value.trim()) { prompt.focus(); return }
  queue.enqueue(row(),{...draft(),text:prompt.value})
  drafts.delete(s.id)
  fill('')
}
function interrupt(id,reason='pause') {
  const task=tasks.get(id)
  if (!task) return
  task.interrupt=reason
  // The user can press Stop before the server has registered the stream.
  // Wait for its first event instead of sending a stop to an idle chat.
  if (!task.started || task.ended || task.stopping) return task.stopping
  task.stopping=api('stop',{chat:id}).catch(error=>{
    task.interrupt='pause'
    task.stopping=null
    failure(error)
  })
  return task.stopping
}
async function submit(text,files,options={},queued) {
  const id=queued?.chat || s.id
  if(tasks.has(id))throw Error('В этом чате уже выполняется задача')
  if(!text.trim() && !options.continuePlan && !options.recoverTask)return
  const source=s.projects.find(p=>p.id===s.chats.find(c=>c.id===id)?.project)
  if(source?.pinMissing) throw Error(cloudText('Выберите модель проекта или снимите закрепление.',
    'Choose a project model or unpin it before sending.'))
  const expectedRemote=remoteRecipients(chatConfig(id),!!source?.pin)
  const task={label:'Подготовка…',text:'',queued:queued?.id}
  let clock,submitted,emptyDraft
  tasks.set(id,task)
  if(!queued && text===prompt.value && !options.action && !options.continuePlan && !options.recoverTask) {
    submitted={...draft(),text}
    drafts.delete(id)
    fill('',false)
    emptyDraft=drafts.get(id)
  }
  if(s.id===id)renderThread(true)
  renderShell()
  try {
    await stream('run',{chat:id,text,attachments:files,plain:true,reviewChanges:true,locale:locale(),...options,expectedRemote},event=>{
      if(!task.started && event.type!=='end') {
        task.started=true
        if(task.interrupt) interrupt(id,task.interrupt)
      }
      if (event.type==='working' || event.type==='message' || event.type==='approval') task.render=event.render
      if(event.type==='approval') {
        pending.push(event)
        task.label='Ожидаю разрешения'
        approvals()
      }
      if(event.type==='continuous') {
        task.continuous=event.state
        clock??=setInterval(()=>{
          if(id!==s.id || !task.continuous || document.hidden)return
          const elapsed=$('#output .plan-elapsed')
          if(elapsed)elapsed.textContent=planElapsed(task.continuous,true)
        },1000)
      }
      if(event.type==='message'){
        task.last=event.message
        if(event.message.detail?.tool==='terminal.openPython' && !event.message.detail.failed) windowStatus(s).catch(failure)
        if(event.message.detail?.continuous) task.continuous=null
        task.text=''
        if(id===s.id && !s.messages.some(m=>m.seq===event.message.seq)) {
          s.messages.push(event.message)
          renderThread(true)
        }
        if(event.message.role==='user'){
          queue.accepted(id,task)
          const row=s.chats.find(c=>c.id===id)
          if(row?.name==='Новый чат')row.name=event.message.content.trim().replace(/\s+/g,' ').slice(0,54)
          renderShell()
        }
      }
      if(event.type==='context')task.sources=event.files
      if(event.type==='route')task.route=event.route
      if(event.type==='working')task.label=event.tool?catalogText(event.tool,event.label):event.label
      if(event.type==='token')task.text+=event.text
      if(event.type==='clear')task.text=''
      if(id===s.id){
        cancelAnimationFrame(frame)
        frame=requestAnimationFrame(()=>paint(task))
      }
    })
    task.completed=!!task.last && !['error','user'].includes(task.last.role) &&
      !task.last.detail?.failed && !task.last.detail?.executionIncomplete && !task.last.detail?.blocked &&
      !task.last.detail?.stopped && !task.last.detail?.install
  } catch(error) {
    // Restore only a draft for which the server never started a task.
    // The user may already be composing the next message.
    if(submitted && !task.started && drafts.get(id)===emptyDraft && !emptyDraft.files.length && !emptyDraft.skill && !emptyDraft.create) {
      drafts.set(id,submitted)
      if(s.id===id)fill(submitted.text,false)
    }
    throw error
  } finally {
    clearInterval(clock)
    task.ended=true
    // Never let a late stop response cancel the next item in this chat.
    if(task.stopping) await task.stopping
    tasks.delete(id)
    for(let i=pending.length-1;i>=0;i--)if(pending[i].chat===id)pending.splice(i,1)
    approvals()
    queue.finished(id,task)
    await refresh()
    if(s.id===id) {
      renderThread(true)
      if(!$('#files').hidden)await explorer.browse()
      const media=task.last?.detail?.animationOutput
      if(media?.preview && task.completed && media.bytes<=100e6 && !queued && !options.recoverTask && !options.continuePlan) {
        const current=()=>id===s.id && task.last.seq===s.messages.at(-1)?.seq && !tasks.has(id) &&
          s.config.permissions.read==='allow' && s.config.mode==='agent' && !document.hidden && !panel.open && !$('#approval').open
        if(current())await explorer.preview(media.path,current).catch(error=>{if(current())failure(error)})
      }
    }
  }
}

function cloudPicker(_,el) {
  const plan=s.remote.cloud,chat=s.id
  const selected=plan.choices?.[chat]||'auto'
  const busy=tasks.has(chat)||s.active?.includes(chat)
  const services=chatServices()
  const options=['auto',...services].map(id=>{
    const active=id===selected
    const label=id==='auto'?cloudText('Авто · с резервом','Auto · with fallback'):serviceName(id)
    const detail=id==='auto'?services.map(serviceName).join(' → '):plan.routes.filter(r=>r.service===id)
      .map(r=>cloudSpec(id,r.model)?.name||r.model).join(' → ')
    return '<button type="button" role="menuitemradio" aria-checked="'+active+'" data-action="cloud-select" data-id="'+esc(id)+'"'+
      (busy?' disabled':'')+'>'+icon(id==='auto'?'repeat':'globe',17)+'<span><strong>'+esc(label)+'</strong><small>'+
      esc(detail)+'</small></span>'+(active?icon('check',16):'')+'</button>'
  })
  menu(el,'<div class="option-menu cloud-picker" role="menu">'+
    '<p class="hint">'+esc(busy?cloudText('Дождитесь завершения ответа.','Wait for the reply to finish.'):
      cloudText('Выбранный сервис получит запросы и историю этого чата. В режиме «Авто» возможна передача резервным сервисам.',
        'The selected service receives requests and chat history. Auto can also send them to fallback services.'))+'</p>'+
    options.join('')+button('cloud-mode','settings',cloudText('Настроить сервисы','Manage services'))+'</div>')
  const box=$('#popover .cloud-picker')
  Object.assign(box.dataset,{chat,cloudId:plan.id,previous:selected})
  if(!busy) $('button[aria-checked=true]',box)?.focus()
}
async function selectCloud(service,el) {
  const {chat,cloudId,previous}=el.closest('.cloud-picker').dataset
  if(chat!==s.id || service===previous)return
  try { await api('cloudService',{chat,cloudId,previous,service}) }
  finally {await refresh()}
  if(s.id===chat)prompt.focus()
}

function optionMenu(el,choices,key,action) {
  const help=key==='effort'?modelStatus().help:''
  const tip=key==='effort'?'<p class="hint" data-model-effort'+(help?'':' hidden')+'>'+esc(help)+'</p>':''
  menu(el,'<div class="option-menu" role="menu">'+tip+choices.map(([id,label,symbol,help])=>
    '<button data-action="'+action+'" data-id="'+id+'" role="menuitemradio" aria-checked="'+(s.config[key]===id)+'">'+icon(symbol,18)
    +'<span><strong>'+esc(t(label))+'</strong><small>'+esc(t(help))+'</small></span>'+(s.config[key]===id?icon('check',15):'')+'</button>').join('')+'</div>')
}
const app={s,installPhone:()=>store.install('telegram'),telegramPanel:()=>prefs.actions.telegram(),usePlugin,configure,refresh,renderShell,fill,project,select,submit,confirm}
const prefs=preferences(app),store=plugins(app),explorer=projects(app),cloud=cloudMode(app),wizard=modelSetup(app,cloud.actions['cloud-mode']),remoteHub=apiHub(app)
const library=modelLibrary(app)
const updates=updateUI({s,busy:()=>tasks.size>0 || s.active?.length>0 || prompt.value.trim().length>0
  || queue.hasPending() || [...drafts.values()].some(d=>d.text?.trim() || d.files?.length)})
const actions={
  'design-variant':seq=>{
    const text=designVariant(s,Number(seq),tasks.has(s.id),prompt.maxLength)
    if (!text) return
    const current=draft()
    if (prompt.value || current.text || current.files.length || current.skill || current.create)
      throw Error('Сначала сохраните или очистите черновик')
    fill(text)
  },
  'check-layout':seq=>{
    const action=layoutAction(s,Number(seq),tasks.has(s.id))
    if (action) return submit(toolTitle(action.tool),[],{action})
  },
  'visit-site':seq=>{
    const action=layoutAction(s,Number(seq),tasks.has(s.id))
    if(action)visitorDialog(project().id,action.args.path)
  },
  'visit-file':path=>visitorDialog(project().id,path),
  'visit-rejected':seq=>{
    const comparison=s.messages.find(m=>m.seq===Number(seq) && m.role==='error')?.detail?.siteComparison
    if(comparison?.id && canVisit(s,comparison.path))visitorDialog(project().id,comparison.path,comparison.id)
  },
  'project-pin':(_,el)=>{
    const {model,routing}=s.config
    const profiles={default:model,code:routing.code,analysis:routing.analysis,vision:routing.vision}
    menu(el,button('pin-model','repeat','Следовать настройкам моделей','auto')+
      Object.entries(profiles).filter(([,p])=>p && p.provider!=='remote' && (p.model || p.gguf))
        .map(([role,p])=>button('pin-model','cpu',routeNames[role]+' · '+shortModel(p),role)).join(''))
  },
  'pin-model':async role=>{
    await api('pinModel',{project:project().id,role})
    await refresh()
  },
  'recover-task':id=>{
    const task=s.unfinished
    if (!task || task.seq!==Number(id)) return
    if (draft().text || draft().files.length) throw Error('Сначала сохраните или очистите черновик')
    drafts.set(s.id,{files:task.detail.attachments||[],skill:task.detail.skill,create:task.detail.create,website:task.detail.website})
    const prefix='Продолжи задачу. Проверь историю и файлы, не повторяй завершённые действия. '
    fill(prefix.length+task.content.length<=prompt.maxLength?prefix+task.content:task.content)
  },
  forge:()=>openForge(project().id,fill),
  ...queue.actions,enqueue,
  ...wizard.actions,...cloud.actions,...prefs.actions,...store.actions,...explorer.actions,...remoteHub.actions,...library.actions,
  ...updates.actions,
  'cloud-picker':cloudPicker,'cloud-select':selectCloud,
  'stop-python-window':async id=>{
    await api('stopPythonWindow',{project:id})
    await windowStatus(s)
  },
  models:wizard.searchModels,
  'search-models':wizard.searchModels,
  'resume-plan':()=>timeDialog(s.config,true),
  collapse:()=>{shell.classList.toggle(mobile.matches?'mobile-open':'collapsed');resize()},
  close,confirm:async()=>{close();await onConfirm?.()},
  deny:()=>decide(false),allow:()=>decide(true),
  'task-history':seq=>{
    const chat=s.id
    const continueTask=!s.checkpoint && s.unfinished?.recoverable && s.unfinished.seq===Number(seq)
      ? async task=>{
        if(s.id!==chat) throw Error('Выберите исходный чат')
        await submit('',[],{recoverTask:task})
      }:undefined
    return showTaskHistory({chat,seq:Number(seq),confirm,continueTask,refresh:async()=>{
      await refresh()
      if (s.id===chat && !$('#files').hidden) await explorer.browse()
    }})
  },
  'attach-menu':(_,el)=>menu(el,button('upload','clip','Прикрепить файл')+button('files','folder','Файлы проекта')+button('plugins','blocks','Выбрать плагин')),
  upload:()=>$('#upload').click(),
  'open-dir':name=>explorer.browse(name),
  'attach-existing':name=>{close();attachExisting(name);prompt.focus()},
  detach:i=>{draft().files.splice(i,1);renderAttachments()},
  'mode':(_,el)=>menu(el,modes.map(([id,label,symbol])=>button('set-mode',symbol,label,id).replace('</button>',(id===s.config.mode?icon('check',15):'')+'</button>')).join('')+button('settings','settings','Разрешения','permissions')),
  'task-mode':(_,el)=>optionMenu(el,modesFor(s.config),'taskMode','set-task-mode'),
  'effort':(_,el)=>optionMenu(el,efforts,'effort','set-effort'),
  'set-task-mode':id=>id==='continuous'?timeDialog(s.config):configure({taskMode:id}),
  'set-effort':id=>configure({effort:id}),
  'detach-skill':()=>{delete draft().skill;renderAttachments()},
  'detach-target':()=>{delete draft().create;delete draft().website;renderAttachments()},
  'cpu-continue':async seq=>{
    const chat=s.id,last=s.messages.at(-1)
    if (tasks.has(chat) || last?.seq!==Number(seq) || !last.detail?.retryImage) return
    if (!await store.install('image',true)) return
    if (chat===s.id && s.messages.at(-1)?.seq===Number(seq) && !tasks.has(chat)) {
      await submit('image.generate',[],{action:{tool:'image.generate',args:last.detail.retryImage}})
    }
  },
  'install-continue':async seq=>{
    const chat=s.id
    const index=s.messages.findIndex(m=>m.seq===Number(seq))
    const {plugin,setup,cpuFallback}=s.messages[index].detail
    const request=s.messages.slice(0,index).findLast(m=>m.role==='user')
    if(!request || request.detail.manual || tasks.has(chat))return
    const fallback=cpuFallback && needsCPU()
    if ((!s.installed.includes(plugin) || (setup && (!cpuFallback || fallback))) && !await store.install(plugin,fallback)) return
    await refresh()
    if(chat===s.id && s.messages.at(-1)?.seq===Number(seq) && !tasks.has(chat)) await submit(request.content,request.detail.attachments||[],{
      resume:Number(seq),skill:request.detail.skill,create:creationTarget(request.detail)
    })
  },
  idea:id=>{
    if(id==='image') return usePlugin(id,t('Нарисуй синий куб 512×512'))
    if(id==='video') return usePlugin(id,catalogText('video.example','Сделай нарезку из записи.mp4 на 3 клипа по 10 секунд'))
    const site=id==='site'
    modal(site?'Создать сайт':'Написать код',`<form id="create-form" data-website="${site}">
      ${field('name','Имя нового файла',site?'index.html':'main.py','','required')}
      ${area('task',site?'Каким будет сайт?':'Что должен делать код?','',5,site?'Опишите страницы, стиль и функции…':'Опишите входные данные и ожидаемый результат…')}
      ${hint('Модель подготовит содержимое и запросит доступ к записи согласно настройкам. Существующий файл не изменится.')}
      ${submitButtons('Создать')}</form>`)
    $('textarea',panel).focus()
  },
  retry:id=>{
    const m=s.messages.slice(0,s.messages.findIndex(m=>m.seq===Number(id))).findLast(m=>m.role==='user')
    if(m && !m.detail.manual){
      drafts.set(s.id,{text:m.content,files:m.detail.attachments||[],create:m.detail.create,website:m.detail.website,skill:m.detail.skill})
      fill(m.content)
    }
  },
  copy:async id=>{await navigator.clipboard.writeText(s.messages.find(m=>m.seq===Number(id)).content);notify('Ответ скопирован')},
  'copy-code':async(_,btn)=>{await navigator.clipboard.writeText($('pre code',btn.closest('.code')).textContent);notify('Код скопирован')},
  earlier:async()=>{
    const id=s.id
    const history=await api('messages',{chat:id,before:s.messages[0].seq})
    if(s.id!==id)return
    const old=thread.scrollHeight
    s.messages.unshift(...history)
    earlier=history.length===60
    renderThread()
    thread.scrollTop+=thread.scrollHeight-old
  }
}
const forms={
  ...queue.forms,
  ...wizard.forms,...cloud.forms,...prefs.forms,...store.forms,...explorer.forms,...remoteHub.forms,...library.forms,
  'time-limit':async(form,data)=>{
    await configure({taskMode:'continuous',continuousMinutes:Number(data.minutes)})
    close()
    if(form.dataset.resume==='true') await submit('',[],{continuePlan:true})
  },
  'create-form':async(form,data)=>{
    if(!data.task.trim() || !data.name.trim() || data.name.includes('"'))throw Error('Введите имя файла и описание задачи')
    const target={create:data.name.trim(),website:form.dataset.website==='true'}
    if(tasks.has(s.id)) {
      queue.enqueue(row(),{text:data.task,files:draft().files,...target})
      close()
      return
    }
    close()
    await submit(data.task,draft().files,{create:creationTarget(target)})
  },
  composer:async()=>{
    if(tasks.has(s.id))return interrupt(s.id)
    if(!prompt.value.trim()){prompt.focus();return}
    await submit(prompt.value,draft().files,{skill:draft().skill,create:creationTarget(draft())})
  }
}

function bind() {
  $$('[data-icon]').forEach(el=>{
    el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon))
    if(el.title&&!el.textContent.trim())el.setAttribute('aria-label',el.title)
  })
  bindShell(shell)
  document.addEventListener('click',async e=>{
    const btn=e.target.closest('[data-action]')
    hideMenu()
    if(!btn||btn.disabled)return
    e.preventDefault()
    try { await actions[btn.dataset.action](btn.dataset.id || '',btn) } catch(error){failure(error)}
  })
  document.addEventListener('submit',async e=>{
    e.preventDefault()
    const form=e.target
    const submitter=e.submitter
    const formId=form.getAttribute('id')
    if(submitter&&formId!=='composer')submitter.disabled=true
    try {await forms[formId](form,Object.fromEntries(new FormData(form)))}
    catch(error){failure(error)}
    finally {if(submitter)submitter.disabled=false}
  })
  $('#approval').oncancel=e=>{e.preventDefault();decide(false).catch(failure)}
  panel.addEventListener('click',e=>{
    if(e.target!==panel)return
    const r=panel.getBoundingClientRect()
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close()
  })
  prompt.oninput=()=>{drafts.set(s.id,{...draft(),text:prompt.value});resize()}
  prompt.onkeydown=e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){
      e.preventDefault()
      if(tasks.has(s.id)) $('#enqueue').click()
      else $('#composer').requestSubmit()
    }
  }
  document.addEventListener('keydown',e=>{
    if(panel.open||$('#approval').open)return
    if(e.key==='Escape'){
      if(!$('#popover').hidden)hideMenu()
      else if(tasks.has(s.id))interrupt(s.id)
      else shell.classList.remove('mobile-open')
    }
    if(e.ctrlKey||e.metaKey) {
      if(e.code==='KeyK'){e.preventDefault();actions.search().catch(failure)}
      if(e.code==='KeyO'){e.preventDefault();actions['new-chat']().catch(failure)}
    }
  })
  $('#upload').onchange=e=>{upload([...e.target.files]).catch(failure);e.target.value=''}
  bindStudio({s,draft,project,attachExisting,browse:()=>explorer.browse()})
  dark.onchange=theme
  window.addEventListener('resize',()=>{resize();hideMenu()})
  let updated,checking=false
  setInterval(async()=>{
    if (checking) return
    checking=true
    try {
      if(s.pythonWindows?.length)await windowStatus(s)
      const state=await api('telegramStatus')
      if ($('#tg-state')) panel.onTelegramState?.(state)
      const ids=new Set(state.events.map(entry=>entry.id))
      const first=pending[0]
      for (let i=pending.length-1;i>=0;i--) {
        if (pending[i].remote && !ids.has(pending[i].id)) pending.splice(i,1)
      }
      for (const event of state.events) if (!pending.some(p=>p.id===event.id)) pending.push(event)
      if (first!==pending[0]) approvals()
      if (state.updated && updated!==state.updated && !tasks.has(s.id) && !panel.open) {
        await refresh()
        const id=s.id
        const messages=await api('messages',{chat:id})
        if (s.id===id && !tasks.has(id)) {
          s.messages=messages
          renderThread(true)
          updated=state.updated
        }
      }
    } catch { /* The local server may be restarting. */ }
    finally {checking=false}
  },3000)
}
async function start() {
  bind()
  await refresh()
  const saved=localStorage.getItem('currentChat')
  await select(s.chats.find(c=>c.id===saved)?.id || s.chats[0].id)
  await wizard.maybeWelcome()
  updates.start()
}
start().catch(e=>{modal('Не удалось открыть Free Code',hint(e.message)+hint('Запустите приложение заново через Free Code.exe или Free Code.cmd.'))})
