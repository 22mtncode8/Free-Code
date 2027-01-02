import { $, $$, api, stream, close, modal, panel, button, ib, opt, esc, hint, icon, notify, failure, fmtSize as space } from './ui.mjs'
import { t, locale } from './i18n.mjs'
import { runKitTrial, trialLabel, trialPanel } from './model-kit-trial.mjs'
import { folderMenu, bindFolder } from './model-folders.mjs'
import { modelNav } from './model-nav.mjs'
import { searchModels } from './model-search.mjs'
import { dualCandidate, estimateModels } from './model-sizes.mjs'
import { setupLabel, transferMeter } from './installer.mjs'

export const devices=[['auto','Автоматически'],['cpu','Только CPU'],['gpu','Только GPU']]
export const qualityOptions=[['fast','Эскизы · SDXS'],['photo','Фотографии · Realistic Vision']]
export const roles=[['default','Основная модель'],['code','Программирование'],['analysis','Анализ'],['vision','Распознавание изображений']]
const tiers=[
  ['quick','Лёгкие','speed1','Для простых задач'],
  ['balanced','Средние','speed3','Для работы с проектами'],
  ['max','Топовые','speed4','Для сложных задач']
]
export function deviceLabel(info) {
  if (info?.device==='gpu' && info.acceleration==='opencl' && info.gpuCount===2) return '2 GPU + CPU'
  return info?.device?.toUpperCase()||''
}
export function deviceNote(info) {
  if (!info?.fallback) return ''
  if (info.fallback==='vulkan-version') return t('Драйвер не поддерживает Vulkan 1.2')
  if (info.fallbackReason==='LOW_VRAM') return t('Недостаточно свободной видеопамяти')
  if (info.fallbackReason==='GPU_RESET') return t('Видеодрайвер прервал вычисления')
  return t('Не удалось задействовать GPU')
}
const words=name=>esc(t(name))
export const graphicsOptions=()=>qualityOptions.map(([id,label])=>{
  const [name,model]=label.split(' · ')
  return [id,t(name)+' · '+model]
})

function specs(hardware) {
  const {cpu,threads,ramBytes,freeDiskBytes,gpus}=hardware
  const cards=new Map()
  for (const card of gpus) {
    const key=card.name+(card.vramBytes?' · '+space(card.vramBytes,true):'')
    cards.set(key,(cards.get(key)||0)+1)
  }
  const gpu=[...cards].map(([key,n])=>(n>1?n+' × ':'')+key).join(', ')
  const entry=(symbol,name,value)=>'<div>'+icon(symbol,16)+'<div><small>'+words(name)+'</small><bdi>'+esc(value)+'</bdi></div></div>'
  return '<section class="machine-specs">'+entry('cpu','Процессор',cpu.replace(/\(R\)|\(TM\)| CPU/gi,'').replace(/\s+/g,' ').split(' @')[0]+' · '+threads+' '+t('потоков'))
    +entry('monitor','Видеокарта',gpu||t('Видеокарта не обнаружена'))
    +entry('memory','Оперативная память',space(ramBytes,true))
    +entry('drive','Свободно на диске',space(freeDiskBytes))+'</section>'
}

const sameKit=(selection,profile)=>profile && Object.keys(selection).every(key=>selection[key]===profile[key])

function picker(data,selection) {
  const choices=role=>data.models.filter(m=>m.role===role).sort((a,b)=>Number(!!a.manualOnly)-Number(!!b.manualOnly))
    .map(m=>[m.id,m.name+' · '+space(m.bytes)+(m.manualOnly?(locale()==='ru'?' · Вручную':' · Manual'):'')])
  const field=(symbol,name,key,options)=>'<label class="picker-row"><span>'+icon(symbol,17)+words(name)
    +'</span><select name="'+key+'">'+opt(options,selection[key])+'</select></label>'
  const cards=tiers.map(([key,label,symbol,reason])=>{
    const proposal=data.presets[key]
    const {total,space:fits,memory,needed,missing}=estimateModels(data,proposal)
    // Auto includes fallback engines in the repair estimate. Keep that amount
    // on the repair button, so a connected kit doesn't look like a new download.
    const active=sameKit(proposal,data.configured)
    const amount=active?t('Подключено'):total?t('до')+' '+space(total,false,true):t('Уже скачано')
    const issue=!fits?t('Нужно освободить')+' '+space(missing,false,true):
      !memory?t('Нужно оперативной памяти')+' · '+space(needed,true,true):''
    const name=data.models.find(m=>m.id===proposal.analysis).name
    return '<button type="button" data-action="model-tier" data-id="'+key+'" aria-pressed="false">'
      +'<span class="tier-symbol">'+icon(symbol,22)+(data.recommended===key?'<em>'+words('Рекомендуем')+'</em>':'')+icon('checkCircle',17)+'</span>'
      +'<strong>'+words(label)+'</strong><span>'+esc(trialLabel(data.trials?.[key],key==='quick'?t(reason):''))+'</span><bdi>'+esc(name)+'</bdi>'
      +'<small'+(issue?' class="tier-issue" title="'+esc(amount)+'"':'')+'>'
      +icon(issue?'danger':active || !total?'check':'download',14)+esc(issue||amount)+'</small></button>'
  }).join('')
  const activeFolder=data.folders?.find(f=>f.id===data.configuredFolderId && f.id!==data.folderId)
  const switchFolder=activeFolder?'<div class="hint">'+words('Текущий комплект')+' · <bdi>'+esc(activeFolder.path)+'</bdi> '+
    (activeFolder.online?'<button type="button" class="secondary" data-current-kit>'+icon('folder',16)+words('Выбрать')+'</button>':words('Диск недоступен'))+'</div>':''
  return '<form id="model-set"><fieldset>'+switchFolder+'<div class="model-tiers">'+cards+'</div>'
    +'<div class="model-benefits">'+icon('blocks',16)+'<span></span></div>'
    +'<div class="kit-head"><strong>'+words('Состав комплекта')+'</strong><span id="model-status"></span></div>'
    +'<section id="kit-members" aria-live="polite"></section>'
    +'<details class="tune-kit"><summary>'+words('Изменить состав')+'</summary>'
    +'<div class="picker-fields">'+field('chat','Разговор и анализ','analysis',choices('analysis'))
    +field('code','Программирование','code',[['','Использовать основную модель'],...choices('code')])
    +field('image','Создание изображений','image',[['none','Без установки'],...graphicsOptions()])
    +field('cpu','Ускорение','device',devices)+'</div>'
    +'<label class="vision-option"><input name="vision" type="checkbox" '+(selection.vision?'checked':'')+'>'+words('Распознавание изображений')+'<small></small></label>'
    +'</details>'+folderMenu(data)+'</fieldset><div id="model-warning" role="alert" hidden></div>'
    +'<div id="model-explain" class="hint" role="status"></div>'
    +'<div id="model-trial" class="hint" aria-live="polite"></div>'
    +'<div class="model-footer">'+button('close','','Позже','','secondary')+'<button type="submit" class="primary">'+icon('download',16)
    +'<span>'+words('Скачать и настроить')+'</span><bdi></bdi></button></div></form>'
}

function readSelection(form) {
  const {analysis,code,image,device,vision}=form.elements
  return {analysis:analysis.value,code:code.value,image:image.value,device:device.value,vision:vision.checked}
}

import { addBenchmark } from './benchmark.mjs'
import { addComparisonPanel } from './compare.mjs'
function welcomeChoice() {
  const tr=(ru,en)=>locale()==='ru'?ru:en
  const option=(id,symbol,tag,name,detail,action)=>
    '<button type="button" class="welcome-choice" data-action="welcome-'+id+'">'+
    '<span class="welcome-symbol">'+icon(symbol,24)+'<span>'+esc(tag)+'</span></span>'+
    '<strong>'+esc(name)+'</strong><span class="welcome-description">'+esc(detail)+'</span>'+
    '<span class="welcome-action">'+esc(action)+icon('right',17)+'</span></button>'
  modal(tr('Где запускать модели?','Where should models run?'),
    '<div class="welcome-choices">'+
    option('cloud','globe',tr('Рекомендуем новичкам','Best for beginners'),
      tr('Бесплатные модели в облаке','Free cloud models'),
      tr('Подходят даже для слабого ПК. Нужны интернет и бесплатный ключ. Запросы получает облачный сервис. Есть лимиты.',
        'Works even on a low-end PC. Requires internet and a free key. The cloud service receives your requests. Quotas apply.'),
      tr('Настроить облако','Set up cloud'))+
    option('local','monitor',tr('На вашем ПК','On your PC'),
      tr('Локальные модели','Local models'),
      tr('После загрузки работают без интернета и облачных квот. У совместимых моделей есть функция «Убрать цензуру». Скорость зависит от ПК.',
        'Works offline after download, without cloud quotas. Compatible models offer a “Remove censorship” option. Speed depends on your PC.'),
      tr('Подобрать для ПК','Choose local models'))+
    '</div><div class="welcome-bottom"><span>'+esc(tr('Выбор можно изменить в разделе «Модели».',
      'Change this later in Models.'))+'</span>'+button('close','','Позже','','secondary')+'</div>','wide welcome-mode')
}

export function modelSetup(app,showCloud) {
  let current,control,download,welcome=false
  const {s}=app
  panel.addEventListener('close',()=>{
    if (download) $('#composer').before(download)
    else control?.abort()
    if (welcome) {
      welcome=false
      s.welcome=false
      api('dismissWelcome').catch(failure)
    }
  })
  function update() {
    const form=$('#model-set')
    const {vision,analysis,device,image}=form.elements
    const model=current.models.find(m=>m.id===analysis.value)
    const limited=model.standalone || model.capability==='basic'
    if (limited) image.value='none'
    image.disabled=limited
    image.title=limited?t('Для изображений нужна средняя или топовая модель'):''
    const cpu=$('option[value="cpu"]',device)
    cpu.disabled=!!model.standalone
    if (cpu.disabled && device.value==='cpu') device.value='auto'
    const target=vision.closest('label')
    target.hidden=!model.projector
    vision.disabled=target.hidden
    if (vision.disabled) vision.checked=false
    $('small',target).textContent=model.projector?'+ '+space(model.projector):''
    const selection=readSelection(form)
    const {space:fits,memory,total,missing,needed}=estimateModels(current,selection)
    const configured=sameKit(selection,current.configured)
    const preferred=['balanced','quick','max','directml'].find(key=>sameKit(selection,current.presets[key]))
    for (const btn of $$('.model-tiers button',form)) btn.setAttribute('aria-pressed',String(btn.dataset.id===preferred))
    const label=preferred==='directml'?'Обработка на GPU':preferred?'По характеристикам компьютера':'Набор изменён вручную'
    $('#model-status').textContent=t(configured?'Текущий комплект':label)
    const old=/^1\.[01](?:\.|$)/.test(current.hardware.vulkan)
    const developer=current.models.find(m=>m.id===selection.code)
    const options=limited?'Файлы, код, терминал, рабочий стол и браузер':
      developer?.capability==='basic'?'Все плагины':'Все плагины и непрерывный режим'
    $('.model-benefits span',form).textContent=t(options)
    const member=(symbol,name,value)=>'<div>'+icon(symbol,16)+'<span>'+words(name)+'</span><bdi>'+esc(value)+'</bdi></div>'
    $('#kit-members').innerHTML=member('chat','Разговор и анализ',model.name+(selection.vision?'  +  '+t('Распознавание изображений'):''))
      +(developer?member('code','Программирование',developer.name):'')
      +(selection.image!=='none'?member('image','Создание изображений',selection.image==='photo'?'Realistic Vision':'SDXS-512'):'')
    const hasGGUF=!model.standalone || !!developer
    const dual=hasGGUF && dualCandidate(current.hardware,Math.max(model.standalone?0:model.bytes,developer?.bytes||0))
    const incompatible=old && hasGGUF && !dual
    $('#model-explain').textContent=[
      dual && selection.device!=='cpu' && t('Для GGUF Free Code проверит обе видеокарты через OpenCL. DirectML использует одну карту.'),
      !dual && selection.device==='auto' && t('В режиме «Авто» Free Code проверит видеокарту и при необходимости перейдёт на CPU.'),
      configured ? total && t('Указан максимальный объём загрузки на случай восстановления.') :
        t('Все модели работают локально. Загрузка начнётся после подтверждения.')
    ].filter(Boolean).join(' ')
    const warnings=[
      !fits && t('Нужно освободить')+' '+space(missing,false,true),
      !memory && t('Нужно оперативной памяти')+' · '+space(needed,true,true),
      model.standalone && current.hardware.gpus.some(card=>/FirePro D700/i.test(card.name)) &&
        t('На FirePro D700 скорость Phi-3 может быть ниже одного токена в секунду.'),
      incompatible && selection.device!=='cpu' && 'llama.cpp · '+t('Драйвер не поддерживает Vulkan 1.2')
    ].filter(Boolean)
    const warning=$('#model-warning')
    warning.hidden=!warnings.length
    warning.textContent=warnings.join(' · ')
    if ((incompatible || (dual && !configured)) && selection.device!=='cpu' && current.presets.directml && limited) {
      const area=dual?$('#model-explain'):warning
      area.insertAdjacentHTML('beforeend',button('model-tier','cpu','DirectML · Phi-3 Mini','directml','secondary'))
    }
    const footer=$('.model-footer',form)
    const dismiss=$('[data-action=close]',footer)
    const confirm=$('button[type=submit]',footer)
    dismiss.textContent=t(configured?'Готово':'Позже')
    dismiss.className=configured?'primary':'secondary'
    confirm.className=configured?'secondary':'primary'
    if (configured) footer.prepend(confirm)
    else footer.append(confirm)
    confirm.disabled=!fits || !memory
    trialPanel(form,current,selection,memory && !(incompatible && selection.device==='gpu'),checkKit)
    $('bdi',confirm).textContent=total?'· '+t('до')+' '+space(total,false,true):''
    $('svg',confirm).outerHTML=icon(configured?'refresh':total?'download':'check',16)
    $('span',confirm).textContent=t(configured?'Проверить и восстановить':total?'Скачать и настроить':'Применить')
  }
  async function checkKit(form,selection) {
    if (control || download) return
    const ctrl=control=new AbortController()
    const navigation=$$('.model-nav button, [data-action=rescan]',panel)
    for (const btn of navigation) btn.disabled=true
    try {
      const report=await runKitTrial(form,selection,current.folderId,ctrl)
      if (report && panel.open && form.isConnected) {
        const preset=Object.entries(current.presets).find(([,p])=>p && p.analysis===selection.analysis &&
          p.code===selection.code && p.vision===selection.vision)
        if (preset) {
          control=null
          await show(false,current.folderId,selection)
        }
        const detail=$('#model-trial details')
        if (detail) {
          detail.open=true
          detail.scrollIntoView({block:'nearest'})
        }
      }
    } finally {
      for (const btn of navigation) btn.disabled=false
      if (control===ctrl) control=null
    }
  }
  function tier(key) {
    const form=$('#model-set')
    const profile=current.presets[key]
    if (!profile || !form) return
    for (const [k,v] of Object.entries(profile)) {
      if (k==='vision') form.elements[k].checked=v
      else form.elements[k].value=v
    }
    update()
  }
  async function show(refresh=false,folderId,saved) {
    if (download) {
      close()
      download.scrollIntoView({block:'nearest'})
      return
    }
    if (control) return
    const ctrl=control=new AbortController()
    modal(welcome?'Выберите комплект':'Модели',modelNav('recommend')+'<div class="line machine-loading" role="status"><span class="spinner"></span>'+words('Проверяю компьютер…')+'</div>','wide model-wizard')
    const body=$('.body',panel)
    try {
      const data=await api('recommendations',{refresh,folderId},ctrl.signal)
      if (!panel.open || !body.isConnected || ctrl.signal.aborted) return
      current=data
      const keep=s.config.paths.sdEngine==='webui' || (s.config.paths.sdEngine==='auto' &&
        (s.components?.image?.backend==='webui' || s.config.paths.sdUrl!=='http://127.0.0.1:7860'))
      if (keep) for (const profile of Object.values(data.presets)) if (profile) profile.image='none'
      const selection=saved || data.configured || data.presets[data.recommended] || data.presets.quick
      body.innerHTML=modelNav('recommend')+'<div class="machine-heading"><h3>'+words('Модели для этого ПК')+'</h3>'
        +'<span>'+esc(space(data.hardware.ramBytes,true))+' RAM · '+words('Свободно на диске')+' '+esc(space(data.hardware.freeDiskBytes))+'</span>'
        +ib('rescan','refresh','Обновить данные')+'</div>'+picker(data,selection)
        +'<details class="machine-details"><summary>'+['Процессор','Видеокарта','Оперативная память'].map(words).join(' · ')+'</summary>'+specs(data.hardware)+'</details>'
      $('#model-set').onchange=update
      const currentKit=$('[data-current-kit]',body)
      if (currentKit) currentKit.onclick=()=>show(false,data.configuredFolderId)
      bindFolder($('#model-set'),id=>show(false,id,readSelection($('#model-set'))))
      addBenchmark(body,s.config.model,s.config.routing)
      addComparisonPanel(body,app,data)
      update()
    } catch (error) {
      if (!ctrl.signal.aborted && body.isConnected) body.innerHTML=modelNav('recommend')+hint(error.message)+button('rescan','refresh','Повторить запрос','','secondary')
    } finally { if (control===ctrl) control=null }
  }
  async function install(form) {
    const estimate=estimateModels(current,readSelection(form))
    if (control || !estimate.space || !estimate.memory) return
    $('#notice')?.setAttribute('hidden','')
    const ctrl=control=new AbortController()
    const selection=readSelection(form)
    const footer=$('.model-footer',form)
    const warning=$('#model-warning')
    warning.hidden=true
    footer.hidden=true
    $('fieldset',form).disabled=true
    const box=download=document.createElement('section')
    const measure=transferMeter()
    box.className='package-progress model-progress'
    box.innerHTML='<div class="row"><strong>'+words('Установка моделей')+'</strong><span dir="ltr" class="last"></span>'
      +button('close','','Продолжить в фоне','','secondary')
      +button('cancel-models','stop','Отмена','','secondary')+'</div><progress max="100" aria-label="'+words('Установка моделей')+'"></progress>'
      +'<small role="status">'+words('Подготовка…')+'</small><small class="speed" hidden></small><small>'+words('Загрузка продолжится с места остановки.')+'</small>'
    form.append(box)
    const navigation=$$('.model-nav button, [data-action=rescan]',panel)
    for (const btn of navigation) btn.disabled=true
    box.scrollIntoView({block:'nearest'})
    let statuses
    try {
      await stream('modelSet',{selection:{...selection,folderId:current.folderId}},event=>{
        if (event.type==='modelSet') statuses=event.statuses
        if (event.type!=='setup') return
        const progress=$('progress',box)
        $('small',box).textContent=setupLabel(event)
        const speed=$('.speed',box)
        speed.textContent=measure(event)
        speed.hidden=!speed.textContent
        if (Number.isFinite(event.percent)) progress.value=event.percent
        else progress.removeAttribute('value')
        $('.last',box).textContent=event.bytes ? space(event.loaded)+' / '+space(event.bytes)+' · '+event.percent+'%' : ''
      },ctrl.signal)
      if (!statuses) throw Error(t('Установка не завершена'))
      welcome=false
      await app.refresh()
      if (panel.open && panel.contains(box)) {
        const models=Object.values(statuses)
        if (selection.image!=='none' && s.components.image) models.push({...s.components.image,model:s.components.image.component})
        const result=models.map(info=>{
          const note=deviceNote(info)
          return '<div class="installed-model">'+icon('checkCircle',18)+'<span>'+esc(info.model)+'</span>'
            +'<small title="'+esc(info.gpuName||note)+'">'+esc(deviceLabel(info)||'CPU')+'</small>'
            +(note?'<small class="device-note">'+esc(note)+'</small>':'')+'</div>'
        }).join('')
        modal('Модели готовы',result+'<div class="actions">'+button('close','check','Готово','','primary')+'</div>','model-wizard')
      } else notify('Модели готовы')
    } catch(error) {
      await app.refresh().catch(()=>{})
      if (ctrl.signal.aborted) notify('Установка отменена')
      else {
        const [message,...info]=error.message.split(' · ')
        const label=[t(message),...info].join(' · ')
        if (panel.open && panel.contains(box)) {
          warning.textContent=label
          warning.hidden=false
        } else notify(label)
      }
    } finally {
      if (control===ctrl) control=null
      for (const btn of navigation) btn.disabled=false
      download=null
      box.remove()
      $('fieldset',form).disabled=false
      footer.hidden=false
    }
  }
  return {
    maybeWelcome:()=>{ if (s.welcome && !panel.open) {welcome=true;welcomeChoice()} },
    searchModels:()=>download?show():searchModels(),
    actions:{'welcome-local':()=>show(),'welcome-cloud':()=>showCloud(),
      recommend:()=>show(),rescan:()=>show(true),'model-tier':tier,'cancel-models':()=>control?.abort()},
    forms:{'model-set':install}
  }
}
