import { $, api, stream, modal, panel, button, opt, esc, hint, notify, failure, fmtSize } from './ui.mjs'
import { t } from './i18n.mjs'
import { setupLabel, transferMeter } from './installer.mjs'
import { bindFolder, folderMenu } from './model-folders.mjs'
import { mediaRoles, roleNames } from './model-roles.mjs'

const label=v=>esc(t(v))
const size=n=>esc(fmtSize(n||0,false,true))
const titles={quality:'Лучшее качество',fit:'Баланс',fast:'Быстро'}
const details={
  generateImage:'Работает локально на CPU. Для сайта агент может подготовить английское описание сцены.',
  editImage:'Увеличение в редакторе включается отдельно. Обрезка и изменение размера работают без весов.',
  background:'Без назначения редактор умеет убрать однотонный фон по краям.',
  tts:'Для обеих моделей Piper можно выбрать голос по тембру. Для системной озвучки нужен голос Windows нужного языка.',
  asr:'Локальная расшифровка аудио на русском и других языках. Это отдельная задача от озвучки.',
  generateVideo:'Экспериментально. Для генерации короткого фрагмента нужен текст на английском. Для монтажа готового видео достаточно FFmpeg.',
  videoAnalysis:'Модель сравнивает содержимое ключевых кадров. Точные отрезки экспортирует FFmpeg. Для текста диалога нужна модель распознавания речи.'
}

function row(title,value) {
  return '<div><dt>'+label(title)+'</dt><dd>'+value+'</dd></div>'
}

function card(data,m) {
  const active=data.assigned[m.role]
  const entries=data.entries.filter(e=>e.provider===m.id)
  const selected=entries.find(e=>e.id===active)
  const connected=selected?.online
  const local=entries.find(e=>e.online && e.folderId===data.folderId)
  const use=local||entries.find(e=>e.online)
  const picked=data.recommended.includes(m.id)
  const title=picked && m.tier==='fit'?'Подходит моему ПК':titles[m.tier]
  const warning=m.blocked?t(m.blocked)+(m.short?' · '+fmtSize(m.short,false,true):''):''
  const launch=m.download?'Скачать и назначить':'Проверить и назначить'
  return '<article class="local-model media-pick" data-media-option="'+esc(m.id)+'">'
    +'<div class="media-caption"><span>'+label(title)+'</span>'
    +(picked && m.tier!=='fit'?'<span>'+label('Подходит моему ПК')+'</span>':'')
    +(connected?'<span>'+label('Используется')+'</span>':'')+'</div><h4>'+label(m.name)+'</h4>'
    +hint(m.description)
    +(m.engine==='diffusion'?hint('При подключении проверяется конфигурация. Качество и скорость можно оценить после первой генерации.'):'')
    +(selected && !selected.online?hint('Выбранная копия недоступна. Подключите диск или скачайте проверенную копию.'):'')
    +'<dl class="lab-values">'+row('Скачать',size(m.download))+row('Свободная RAM',size(m.ram))+'</dl>'
    +'<details><summary>'+label('Файлы и условия')+'</summary><dl class="lab-values">'
    +row('Веса на диске',size(m.bytes))+row('Движок в профиле',size(m.runtimeBytes))
    +row('Дополнительно при установке',size(m.runtimePeak+m.remaining))+row('VRAM',size(m.vram))
    +'</dl>'+m.files.map(f=>'<small>'+esc(f.name)+' · '+size(f.bytes)+'</small>').join('')
    +'<a href="'+esc(m.url)+'" target="_blank" rel="noopener noreferrer">'+label(m.license)+'</a></details>'
    +(warning?'<p class="hint" role="status">'+esc(warning)+'</p>':'')
    +'<div class="lab-buttons">'+(use && !connected?button('media-assign','check','Использовать',use.id,'primary'):'')
    +(!m.blocked && !local?button('media-fetch','download',use?'Скачать в выбранную папку':launch,m.id,picked && !use?'primary':'secondary'):'')
    +'</div></article>'
}

function render(data,role) {
  const list=data.entries.filter(e=>e.roles.includes(role) && (e.online || e.id===data.assigned[role]))
  const current=data.assigned[role]||''
  const choices=[['','Без назначения'],...list.map(e=>[e.id,t(e.name)+(e.online?'':' · '+t('Диск недоступен'))+' · '+e.path])]
  if(role==='tts')choices.push(['windows-sapi','Быстро · системный голос Windows'])
  const items=data.options.filter(o=>o.role===role)
  const fit=items.some(m=>data.recommended.includes(m.id))
  return '<div class="media-select"><label>'+label('Задача')+'<select id="media-role">'
    +opt(mediaRoles.map(k=>[k,roleNames[k]]),role)+'</select></label>'
    +'<label>'+label('Назначено')+'<select id="media-choice">'+opt(choices,current)+'</select></label>'
    +button('media-apply','check','Применить','','secondary')+'</div>'
    +hint(details[role])+folderMenu(data,data.folderId)
    +'<p class="hint">'+label('Свободная RAM')+' · '+size(data.available)+' · CPU · Windows x64</p>'
    +(!fit?hint('Сейчас ни один вариант не помещается. Освободите память или выберите другой диск.'):'')
    +'<div class="media-catalog">'+items.map(m=>card(data,m)).join('')
    +(role==='tts'?'<article class="local-model media-pick"><span class="media-caption">'+label('Быстро')+'</span>'
      +'<h4>Windows SAPI</h4>'+hint('Системный голос. Отдельная загрузка весов не нужна.')
      +button('media-assign','check',current==='windows-sapi'?'Используется':'Использовать','windows-sapi','secondary')+'</article>':'')
    +'</div>'+hint('Оценки зависят от задачи. Веса остаются на выбранном диске, движки устанавливаются в профиль. Активация модели не меняет права плагина.')
}

export function modelMedia(app,getData) {
  let state,ctrl
  let role='generateImage'
  async function show(folderId=getData()?.folderId) {
    modal('Медиа','<div id="media-panel" class="lab-shell">'+hint('Проверяю доступные компоненты…')+'</div>','wide','library')
    const root=$('#media-panel')
    try {
      const data=await api('mediaCatalog',{folderId})
      if(!root.isConnected || !panel.open)return
      state=data
      const draw=()=>{
        root.innerHTML=render(data,role)
        bindFolder(root,show)
        $('#media-role',root).onchange=e=>{
          role=e.target.value
          draw()
          $('#media-role',root).focus()
        }
      }
      draw()
    } catch (error) {
      if(root.isConnected)root.innerHTML=hint(error.message)+button('library','','К моделям','','secondary')
    }
  }

  async function choose(id) {
    await api('assignRegistered',{id,role})
    await app.refresh()
    if(panel.open) await show(state.folderId)
    notify(id?'Назначение сохранено':'Назначение снято')
  }

  async function install(id) {
    const item=state.options.find(m=>m.id===id && m.role===role)
    if(!item || item.blocked || ctrl)return
    ctrl=new AbortController()
    const {signal}=ctrl
    modal('Медиа','<div id="media-progress" class="package-progress"><strong>'+label(item.name)
      +'</strong><progress max="100"></progress><small role="status"></small><small class="speed"></small>'
      +'<div class="actions">'+button('media-pause','stop','Пауза','','secondary')+'</div></div>')
    const root=$('#media-progress'),meter=transferMeter()
    let result
    try {
      await stream('downloadMedia',{id,role,folderId:state.folderId,confirm:true},e=>{
        if(e.type==='mediaAdded')result=e.result
        if(e.type!=='setup' || !root.isConnected)return
        const bar=$('progress',root)
        if(Number.isFinite(e.percent))bar.value=e.percent
        else bar.removeAttribute('value')
        $('small',root).textContent=setupLabel({...e,component:t(e.component||'')})
        $('.speed',root).textContent=meter(e)||''
      },signal)
      if(!result || result.role!==role)throw Error(t('Установка не завершена'))
      if(root.isConnected && panel.open && !signal.aborted)await choose(result.id)
    } catch(error) {
      if(root.isConnected && panel.open)await show(state.folderId)
      if(signal.aborted)notify('Загрузка остановлена. Для продолжения выберите модель ещё раз.')
      else failure(error)
    } finally {ctrl=null}
  }

  panel.addEventListener('close',()=>ctrl?.abort())
  return {'media-models':()=>show(),'media-apply':()=>choose($('#media-choice').value),
    'media-assign':choose,'media-fetch':install,'media-pause':()=>ctrl?.abort()}
}
