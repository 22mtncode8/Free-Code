import { $, $$, api, post, stream, close, modal, menu, hideMenu, panel, icon, ib, button, field, area, submit as submitButtons, esc, hint, notify, failure, shortModel, previewText, codeBlock } from './ui.mjs'
import { preferences, modes } from './preferences.mjs'
import { deviceLabel, deviceNote, modelSetup } from './model-setup.mjs'
import { plugins } from './plugins.mjs'
import { requirement, recovery } from './installer.mjs'
import { projects } from './projects.mjs'
import { openForge } from './forge.mjs'
import { bindShell, setLanguage, t, catalogText, locale } from './i18n.mjs'
import { taskModes, efforts } from './choices.mjs'
import { ideas } from './ideas.mjs'
import { apiHub } from './api-hub.mjs'
import { modelLibrary } from './model-library.mjs'
import { capability } from './capabilities.mjs'
import { modesFor, timeDialog, planProgress, planElapsed } from './continuous-ui.mjs'
import { queueUI } from './queue-ui.mjs'
import { renderSiteResults, siteResultSlot } from './site-result.mjs'

const s={messages:[], folded:new Set(), id:null}
const prompt=$('#prompt'), shell=$('#shell'), thread=$('#thread')
const tasks=new Map(),drafts=new Map(),pending=[]
const row=()=>s.chats.find(c=>c.id===s.id)
const project=()=>s.projects.find(p=>p.id===row()?.project)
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
  const saved=await api('checkpoint',{chat:id})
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
  const m=s.config.model
  const remote=m.provider==='remote'
  $('#model').classList.toggle('remote',remote)
  $('#model').innerHTML=icon(remote?'globe':'cpu',17)+(remote?'<b class="provider-flag">API</b>':'')+'<span>'+esc(shortModel(m))+'</span>'+icon('down',13)
  $('#model').title=shortModel(m)+' · '+({ollama:'Ollama',llama:'llama.cpp',directml:'DirectML',openai:t('Локальный API'),remote:t('Используется внешний API')})[m.provider] + ' · '+Number(m.context).toLocaleString(locale())+' '+t('токенов')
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
function routeName(route) {
  if (!route?.model) return ''
  return [t(routeNames[route.role]),shortModel(route),deviceLabel(route),route.compacted?t('История сжата'):''].filter(Boolean).join(' · ')
}
function routeChip(route) {
  if (!route?.model) return ''
  const info=[route.gpuName,route.offloadedLayers>0?t('Слои на GPU')+' '+route.offloadedLayers+'/'+route.totalLayers:'',
    deviceNote(route),route.context?Number(route.context).toLocaleString(locale())+' '+t('токенов'):''].filter(Boolean).join(' · ')
  return '<small class="model-used" title="'+esc(info)+'">'+icon(route.role==='image'?'image':'cpu',13)+'<bdi>'+esc(routeName(route))+'</bdi></small>'
}
function sourceList(data) {
  const sources=data.sources
  const skipped=(data.skippedStages||[]).map(label=>'<small class="stage-note">'+esc(t(label))+'</small>').join('')
  if (!sources?.length || s.config.permissions.read!=='allow' || s.config.mode==='chat') return skipped
  return skipped+'<details class="context"><summary>'+esc(t('Контекст проекта'))+' · '+sources.length+'</summary><div class="results">'+sources.map(name=>button('preview','file',name,name)).join('')+'</div></details>'
}
function toolTitle(name) {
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
    +(data.attachments||[]).map(name=>'<div>'+button('preview','file',name.split('/').pop(),name)+'</div>').join('')+'</div>'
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
    const path=typeof data.path==='string'?data.path:null
    const thumbnail=path && !data.failed && /^image\.(draw|generate)$/.test(data.tool) && /\.png$/i.test(path) && s.config.permissions.read==='allow' && s.config.mode!=='chat'
    return `<div class="message tool ${data.failed?'failed':''}"><details>
      <summary>${icon(data.failed?'danger':'checkCircle',16)}${esc(toolTitle(data.tool))} · ${esc(t(data.skipped?'Пропущено':data.failed?'Действие не выполнено':'Выполнено'))}</summary>
      <pre class="info" dir="ltr">${esc(data.tool)}\n${esc(data.args)}${data.failed?'':'\n\n'+esc(m.content)}</pre></details>
      ${data.failed?'<p class="tool-error">'+esc(t(m.content))+'</p>':summary(m)}
      ${thumbnail?`<button hidden class="thumbnail" data-action="preview" data-id="${esc(path)}" data-seq="${m.seq}"><img alt="${esc(path)}"></button>`:''}
      ${routeChip(data.route)}${sourceList(data)}${siteResultSlot(m)}
      ${data.tool==='review.repository'?button('forge','git','GitHub / GitLab'):''}
      <div class="toolbar">${path?button('preview','file',path,path):''}${data.revision?button('restore','refresh','Отменить правку',project().id+':'+data.revision):''}
      ${data.failed&&!data.blocked?recovery(s,data.tool):''}
      ${data.failed&&!s.messages.slice(0,index).findLast(item=>item.role==='user')?.detail.manual?button('retry','refresh','Повторить запрос',m.seq):''}
      ${!data.failed&&!['code.inspect','code.test','code.playtest'].includes(data.tool)?button('remember','spark','Сохранить как навык',m.seq):''}</div></div>`
  }
  if(m.role==='error')return planProgress(data.continuous)+'<div class="message error">'+esc(t(m.content))
    +(data.draft?'<details class="original draft"><summary>'+esc(t('Непроверенный черновик'))+'</summary>'
      +(data.continuous?.correction?'<p class="review-note"><strong>'+esc(t('Замечание модели'))+'</strong><span dir="auto">'+esc(data.continuous.correction)+'</span></p>':'')
      +codeBlock(data.draft)+'</details>':'')
    +'<div class="toolbar">'
    +(data.continuous?'':button('retry','refresh','Повторить запрос',m.seq))+button('models','cpu','Модели')+'</div></div>'
  return `<div class="message assistant"><div class="who"><img width="23" height="22" src="/mark.svg" alt="">Free Code${data.stopped?'<small>'+esc(t('Остановлено'))+'</small>':''}</div>
    ${routeChip(data.route)}${planProgress(data.continuous)}<div dir="auto">${data.sourceOnly?codeBlock(m.content):previewText(m.content)}</div>
    ${sourceList(data)}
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
function renderThread(bottom=false) {
  const task=tasks.get(s.id)
  $('#chat').classList.toggle('empty',!s.messages.length&&!task)
  thread.innerHTML=(earlier?button('earlier','up','Загрузить предыдущие сообщения','','secondary'):'')
    +s.messages.map(message).join('')
    +(!task && s.checkpoint?'<div class="plan-resume">'+(!s.messages.at(-1)?.detail?.continuous?planProgress(s.checkpoint):'')
      +button('resume-plan','repeat','Продолжить по плану','','secondary')+'</div>':'')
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
  s.checkpoint=null
  earlier=false
  renderShell()
  renderThread()
  fill(draft().text,false)
  const [history,savedPlan]=await Promise.all([api('messages',{chat:id}),api('checkpoint',{chat:id})])
  if(id!==s.id)return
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
}
function renderAttachments() {
  const selected=s.catalog.find(p=>p.id===draft().skill)
  const chip=selected?'<span class="chip">'+icon('spark',14)+esc(selected.name)+ib('detach-skill','close','Убрать')+'</span>':''
  const target=draft().create?'<span class="chip">'+icon('compose',14)+esc(draft().create)+ib('detach-target','close','Убрать')+'</span>':''
  $('#attachments').innerHTML=chip+target+draft().files.map((name,i)=>`<span class="chip">${icon('file',14)}<span class="ellipsis">${esc(name.split('/').pop())}</span>${ib('detach','close','Убрать',i)}</span>`).join('')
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
function approvals() {
  const dialog=$('#approval')
  const entry=pending[0]
  if(!entry) {dialog.close();return}
  const title=s.chats.find(c=>c.id===entry.chat)?.name || 'Чат'
  const desktop=entry.permissions.some(k=>['mouse','keyboard'].includes(k))
  dialog.innerHTML=`<div class="dialog-title">${icon('shield',22)}<h2>${esc(t('Разрешить действие?'))}</h2></div>
    <div class="body"><h3>${esc(toolTitle(entry.call.tool))}</h3>
      ${hint(title+' · '+entry.root)}
      <p>${entry.permissions.map(p=>esc(catalogText('perm.'+p,s.permissions[p][0]))).join(' · ')}</p>
      ${describeAction(entry.call)}
      ${hint(desktop?'После подтверждения у вас будет 4 секунды, чтобы перейти в указанное окно.':entry.permissions.map(p=>t(s.permissions[p][1])).join('. '))}
      <div class="actions">${button('deny','','Отклонить','','secondary')}${button('allow','check','Разрешить один раз','','primary')}</div></div>`
  if(!dialog.open)dialog.showModal()
  $('[data-action=deny]',dialog).focus()
}
async function decide(allow) {
  const entry=pending.shift()
  if(!entry)return
  approvals()
  await api('decide',{id:entry.id,allow})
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
  if(!text.trim() && !options.continuePlan)return
  const task={label:'Подготовка…',text:'',queued:queued?.id}
  let clock
  tasks.set(id,task)
  if(!queued && text===prompt.value && !options.action && !options.continuePlan){drafts.delete(s.id);fill('',false)}
  if(s.id===id)renderThread(true)
  renderShell()
  try {
    await stream('run',{chat:id,text,attachments:files,plain:true,locale:locale(),...options},event=>{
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
      !task.last.detail?.failed && !task.last.detail?.stopped && !task.last.detail?.install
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
    }
  }
}

function optionMenu(el,choices,key,action) {
  menu(el,'<div class="option-menu" role="menu">'+choices.map(([id,label,symbol,help])=>
    '<button data-action="'+action+'" data-id="'+id+'" role="menuitemradio" aria-checked="'+(s.config[key]===id)+'">'+icon(symbol,18)
    +'<span><strong>'+esc(t(label))+'</strong><small>'+esc(t(help))+'</small></span>'+(s.config[key]===id?icon('check',15):'')+'</button>').join('')+'</div>')
}
const app={s,usePlugin,configure,refresh,renderShell,fill,project,select,submit,confirm}
const prefs=preferences(app),store=plugins(app),explorer=projects(app),wizard=modelSetup(app),remoteHub=apiHub(app)
const library=modelLibrary(app)
const actions={
  forge:()=>openForge(project().id,fill),
  ...queue.actions,enqueue,
  ...wizard.actions,...prefs.actions,...store.actions,...explorer.actions,...remoteHub.actions,...library.actions,
  models:()=>s.config.model.provider==='remote'?remoteHub.actions['api-hub']():
    s.starter?wizard.actions.recommend():prefs.actions['advanced-models'](),
  'resume-plan':()=>timeDialog(s.config,true),
  collapse:()=>{shell.classList.toggle(mobile.matches?'mobile-open':'collapsed');resize()},
  close,confirm:async()=>{close();await onConfirm?.()},
  deny:()=>decide(false),allow:()=>decide(true),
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
  'detach-target':()=>{delete draft().create;renderAttachments()},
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
      resume:Number(seq),skill:request.detail.skill,create:request.detail.create?{path:request.detail.create}:undefined
    })
  },
  idea:id=>{
    if(id==='image') return usePlugin(id,t('Нарисуй синий куб 512×512'))
    if(id==='video') return usePlugin(id,catalogText('video.example','Сделай нарезку из записи.mp4 на 3 клипа по 10 секунд'))
    const site=id==='site'
    modal(site?'Создать сайт':'Написать код',`<form id="create-form">
      ${field('name','Имя нового файла',site?'index.html':'main.py','','required')}
      ${area('task',site?'Каким будет сайт?':'Что должен делать код?','',5,site?'Опишите страницы, стиль и функции…':'Опишите входные данные и ожидаемый результат…')}
      ${hint('Модель подготовит содержимое и запросит доступ к записи согласно настройкам. Существующий файл не изменится.')}
      ${submitButtons('Создать')}</form>`)
    $('textarea',panel).focus()
  },
  retry:id=>{
    const m=s.messages.slice(0,s.messages.findIndex(m=>m.seq===Number(id))).findLast(m=>m.role==='user')
    if(m && !m.detail.manual){
      drafts.set(s.id,{text:m.content,files:m.detail.attachments||[],create:m.detail.create,skill:m.detail.skill})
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
  ...wizard.forms,...prefs.forms,...store.forms,...explorer.forms,...remoteHub.forms,...library.forms,
  'time-limit':async(form,data)=>{
    await configure({taskMode:'continuous',continuousMinutes:Number(data.minutes)})
    close()
    if(form.dataset.resume==='true') await submit('',[],{continuePlan:true})
  },
  'create-form':async(_,data)=>{
    if(!data.task.trim() || !data.name.trim() || data.name.includes('"'))throw Error('Введите имя файла и описание задачи')
    const path=data.name.trim()
    if(tasks.has(s.id)) {
      queue.enqueue(row(),{text:data.task,files:draft().files,create:path})
      close()
      return
    }
    close()
    await submit(data.task,draft().files,{create:{path}})
  },
  composer:async()=>{
    if(tasks.has(s.id))return interrupt(s.id)
    if(!prompt.value.trim()){prompt.focus();return}
    await submit(prompt.value,draft().files,{skill:draft().skill,create:draft().create?{path:draft().create}:undefined})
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
  $('#composer').ondragover=e=>e.preventDefault()
  $('#composer').ondrop=e=>{e.preventDefault();upload([...e.dataTransfer.files]).catch(failure)}
  dark.onchange=theme
  window.addEventListener('resize',()=>{resize();hideMenu()})
  setInterval(()=>api('ping').catch(()=>{}),15000)
}
async function start() {
  bind()
  await refresh()
  const saved=localStorage.getItem('currentChat')
  await select(s.chats.find(c=>c.id===saved)?.id || s.chats[0].id)
  await wizard.maybeWelcome()
}
start().catch(e=>{modal('Не удалось открыть Free Code',hint(e.message)+hint('Запустите приложение заново через Free Code.exe или Free Code.cmd.'))})
