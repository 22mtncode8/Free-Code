import { $, $$, api, stream, close, modal, panel, fmtSize, shortModel, button, field, area, pathField, opt, submit, esc, hint, icon, notify, failure } from './ui.mjs'

import { languages } from './languages.mjs'
import { efforts, taskModes } from './choices.mjs'
import { modelNav } from './model-nav.mjs'
import { continuousNotice, durations } from './continuous-ui.mjs'
import { capability, cloudInUse, continuousAllowed, tierNames } from './capabilities.mjs'
import { t, catalogText, locale } from './i18n.mjs'
import { deviceLabel, devices, graphicsOptions, roles } from './model-setup.mjs'
import { setupLabel } from './installer.mjs'
import { quickSitesControl } from './quality-ui.mjs'

const engines = [['llama','Файл GGUF'],['ollama','Ollama'],['openai','LM Studio']]
const groups = [['general','Основные'],['model','Модель'],['permissions','Разрешения'],['paths','Программы']]
export const modes = [['agent','Агент','shield'],['readonly','Только чтение','eye'],['chat','Только чат','chat']]
const rules = [['ask','Спрашивать'],['allow','Разрешить'],['deny','Запретить']]
const names = {
  git:'Git', ffmpeg:'FFmpeg', ffprobe:'FFprobe', sdUrl:'Адрес Stable Diffusion WebUI', piper:'Piper', piperModel:'Файл голоса Piper (.onnx)',
  browserPath:'Браузер Chrome или Edge', unityPath:'Редактор Unity', robloxPath:'Roblox Studio'
}
const tabBar = (items,selected,action) => '<div class="tabs">'+items.map(([id,name])=>button(action,'',name,id,id===selected?'selected':'')).join('')+'</div>'
const control = (label,name,options,value) => '<label class="field">'+esc(t(label))+'<select name="'+name+'">'+opt(options,value)+'</select></label>'
const effortButtons = value => '<fieldset class="effort-level"><legend>'+esc(t('Усилие'))+'</legend><div class="effort-options">'+efforts.map(([id,name,symbol,help])=>
  '<label title="'+esc(t(help))+'"><input type="radio" name="effort" value="'+id+'" '+(value===id?'checked':'')+'>'+icon(symbol,17)+'<span>'+esc(t(name))+'</span></label>'
).join('')+'</div><small id="effort-help" role="status">'+esc(t(efforts.find(row=>row[0]===value)[3]))+'</small></fieldset>'

// Translate the app's status, leaving model names, versions and percentages intact.
function transferLabel(label) {
  const translated=t(label)
  if (translated!==label) return translated
  const parts=/^(Проверяю|Проверка|Загрузка|Скачиваю|Распаковываю|Импорт GGUF|Подключение к GitHub)( .+)$/.exec(label)
  return parts ? t(parts[1])+parts[2] : label
}

import { telegramPanel } from './telegram-panel.mjs'

export function preferences(app) {
  const { s } = app
  let transfer = null, modelDraft, scanning
  const directProfile=()=>[s.config.model,...Object.values(s.config.routing)].find(profile=>profile?.provider==='directml')
  const picker=()=>button('models','cpu','Модели','','primary')
  function assignments() {
    const {routing,model}=s.config
    const list=roles.slice(1).map(([id,label])=>{
      const profile=routing[id]
      const fallback=id==='vision' && !model.vision?(routing.analysis?.vision?routing.analysis:null):model
      const value=profile||fallback
      return '<div class="role-row"><span>'+esc(t(label))+'</span><bdi>'+esc(value?.model?shortModel(value):'—')+'</bdi>'
        +(profile?button('clear-role','close','Сбросить назначение',id,'quiet'):'')+'</div>'
    }).join('')
    return '<details class="role-settings"><summary>'+esc(t('Распределение задач'))+'</summary>'
      +'<label class="preference line"><input id="route-tasks" type="checkbox" '+(routing.enabled?'checked':'')+'>'+esc(t('Подбирать модель для каждой задачи'))+'</label>'
      +'<div class="role-list">'+list+'</div></details>'
  }
  function settings(tab='general') {
    const { config:c,permissions:p } = s
    let fields = ''
    if (tab==='general') {
      fields = '<div class="pair">'+control('Оформление','theme',[['light','Светлое'],['dark','Тёмное'],['system','Как в системе']],c.theme)
        +control('Язык интерфейса и ответов','responseLanguage',languages,c.responseLanguage)+'</div>'
        +field('customLanguage','Название языка',c.customLanguage,'Например, Татарский','maxlength="64"')
        +hint('Язык меняется во всех чатах. Для языка вне списка интерфейс останется на доступном языке.')
        +'<div class="pair">'+control('Режим модели','taskMode',taskModes.filter(([id])=>id!=='continuous'||continuousAllowed(c)),c.taskMode)+control('Доступ','mode',modes,c.mode)+'</div>'
        +control('Время работы','continuousMinutes',durations,String(c.continuousMinutes))
        +(cloudInUse(c)?'<p class="remote-cost">'+esc(continuousNotice())+'</p>':'')
        +'<label class="line preference"><input type="checkbox" name="projectContext" '+(c.projectContext?'checked':'')+'>'+esc(t('Учитывать файлы проекта'))+'</label>'
        +hint('Модель читает подходящие файлы текущего проекта с разрешения на чтение.')
        +quickSitesControl(c.quickSites)
        +area('instructions','Мои инструкции для всех моделей',c.instructions,3,'Например, отвечай кратко и приводи примеры.')
        +(s.installed.includes('telegram')?button('telegram','phone','Telegram · Управление с телефона','','secondary'):button('install','phone','Установить управление с телефона','telegram','secondary'))
        +button('updates','refresh','Обновления','','secondary')
    } else if (tab==='model') {
      fields = picker()+effortButtons(c.effort)
        +hint(c.model.accessSource==='unknown'
          ?'Уровень модели не подтверждён движком. Доступны файлы проекта, компьютер и другие базовые инструменты.'
          :capability(c.model)==='basic'?'Базовые инструменты.':'Базовые и расширенные инструменты.')
        +hint('Для анализа снимка выберите совместимую модель зрения в распределении задач. Free Code спросит разрешение перед отправкой экрана.')
        +'<label class="line preference"><input type="checkbox" name="routing" '+(c.routing.enabled?'checked':'')+'>'+esc(t('Подбирать модель для каждой задачи'))+'</label>'
        +'<div class="pair">'+field('context','Контекст, токенов',c.model.context,'','type="number" required min="1024" max="262144"')
        +field('temperature','Температура',c.model.temperature,'','type="number" required min="0" max="2" step="0.05"')+'</div>'
        +field('steps','Максимум действий за запрос',c.steps,'','type="number" min="1" max="30" required')
        +'<label class="line preference"><input type="checkbox" name="vision" '+(c.model.vision?'checked':'')+'>'+esc(t('Модель принимает изображения'))+'</label>'
        +hint('Включайте только для модели с поддержкой изображений.')
    } else if (tab==='permissions') {
      fields = hint('Правила действуют для инструментов во всех проектах. В режиме «Только чтение» доступно только чтение проекта. В режиме «Только чат» инструменты выключены.')
        +'<div class="info">'+esc(t('Терминал и управление компьютером могут менять данные за пределами проекта.'))+'</div>'
        +Object.entries(p).map(([k,[name,desc]])=>`<label class="perm"><span>${esc(catalogText('perm.'+k,name))}<small>${esc(t(desc))}</small></span><select name="${k}">${opt(rules,c.permissions[k])}</select></label>`).join('')
    } else {
      fields = hint('Free Code сам устанавливает компоненты плагинов. Здесь можно выбрать свои программы.')
        +control('Stable Diffusion','sdEngine',[['auto','Автоматически'],['native','Stable Diffusion'],['webui','Stable Diffusion WebUI']],c.paths.sdEngine)
        +'<div class="pair" id="image-settings">'+control('Создание изображений','imageQuality',graphicsOptions(),c.paths.imageQuality)
        +control('Ускорение','imageDevice',devices,c.paths.imageDevice)+'</div>'
        +(s.starter ? button('ffmpeg','download','Установить FFmpeg и FFprobe · 119 МБ','','secondary')+'<div id="transfer"></div>' : '')
        +Object.entries(names).map(([k,name])=>k==='sdUrl'?field(k,name,c.paths[k]):pathField(k,name,c.paths[k],k==='piperModel'?'onnx':'exe','Автоматически')).join('')
        +hint('Вы можете использовать локальный WebUI с --api вместо встроенной модели.')
    }
    modal('Настройки',tabBar(groups,tab,'settings')+`<form id="settings-form" data-tab="${tab}">${fields}${submit()}</form>`,'wide')
    if (tab==='model') {
      bindEffort(false)
      if (c.model.provider==='directml') {
        $('#settings-form [name=context]').readOnly=true
        $('#settings-form [name=vision]').disabled=true
      }
    }
    if (tab==='paths') {
      const engine=$('#settings-form [name=sdEngine]')
      engine.onchange=()=>{$('#image-settings').hidden=engine.value==='webui'}
      engine.onchange()
    }
    if (tab==='general') {
      const {responseLanguage,customLanguage,mode,taskMode,continuousMinutes} = $('#settings-form').elements
      const updateModes=()=>{
        const option=$('option[value=continuous]',taskMode)
        if (option) option.disabled=mode.value!=='agent'
        if (mode.value!=='agent' && taskMode.value==='continuous') taskMode.value='normal'
        continuousMinutes.closest('label').hidden=taskMode.value!=='continuous'
      }
      mode.onchange=taskMode.onchange=updateModes
      updateModes()
      const update = () => {
        const custom = responseLanguage.value==='custom'
        customLanguage.required = custom
        customLanguage.disabled = !custom
        customLanguage.closest('label').hidden = !custom
      }
      responseLanguage.onchange=update
      update()
    }
  }

  function bindEffort(immediate) {
    const group=$('.effort-level',panel)
    group.onchange=async e=>{
      const effort=e.target.value
      $('#effort-help',group).textContent=t(efforts.find(row=>row[0]===effort)[3])
      if (!immediate) return
      group.disabled=true
      try { await app.configure({effort}) }
      catch(error) {
        group.querySelector('[value="'+s.config.effort+'"]').checked=true
        $('#effort-help',group).textContent=t(efforts.find(row=>row[0]===s.config.effort)[3])
        failure(error)
      } finally { group.disabled=false }
    }
  }

  function models(provider, draft, role='default') {
    modelDraft = {...(draft || s.config.model)}
    if (modelDraft.provider==='remote') provider='llama'
    if (provider && provider!==modelDraft.provider) {
      modelDraft.provider = provider
      modelDraft.url = provider==='openai'?'http://127.0.0.1:1234/v1':'http://127.0.0.1:11434'
      modelDraft.model = ''
      modelDraft.mmproj = ''
      modelDraft.vision = false
      modelDraft.device='auto'
    }
    const m = modelDraft
    const engine = m.provider
    const availableEngines=directProfile()?[...engines,['directml','DirectML']]:engines
    const starter = `<div class="info">${hint('Qwen2.5 Coder 0.5B и llama.cpp. Компактная модель для коротких запросов и небольших функций. Обработка на процессоре, понадобится 700 МБ свободного места.')}${button('starter','download','Скачать и подключить · 519 МБ','','secondary')}</div>`
    const ollama = engine==='ollama'
    const selector = engine==='directml' ? '<p class="hint">'+esc(m.model)+'</p>' : engine==='llama'
      ? hint('Откройте скачанный файл GGUF. Free Code проверит его перед подключением.')
        +pathField('gguf','Модель в формате GGUF',m.gguf,'gguf','Выберите файл .gguf')
        +(s.starter?button('runtime','download','Подключить ускорение','','secondary'):'')
        +'<details class="info"><summary>'+esc(t('Дополнительные параметры'))+'</summary>'
        +pathField('llamaPath','Программа llama-server',m.llamaPath,'exe','llama-server')
        +hint('При подключении Free Code запустит выбранную программу и загрузит модель с диска. Используйте движок из доверенного источника.')
        +'<div class="pair">'+control('Ускорение','device',devices,m.device)
        +field('gpuLayers','Слои на GPU',m.gpuLayers==='auto'?'':m.gpuLayers,'Автоматически','type="number" min="1" max="1024"')+'</div>'
        +pathField('mmproj','Проектор для изображений',m.mmproj,'gguf','mmproj-F16.gguf')+'</details>'
      : hint('Сначала запустите сервер, затем нажмите «Найти модели».')
        +field('model','Имя модели',m.model,ollama?'qwen2.5-coder:7b':'Имя из списка моделей','list="model-names"')+'<datalist id="model-names"></datalist>'
        +'<details class="info"><summary>'+esc(t('Адрес локального сервера'))+'</summary>'+field('url','Адрес локального сервера',m.url,'','required')+'</details>'
    const transferOptions = ollama ? `<details class="info"><summary>${esc(t('Загрузить в Ollama или импортировать GGUF'))}</summary>
      ${hint('Укажите имя в поле выше. Скачивание из каталога Ollama может занять несколько гигабайт.')}${button('pull','download','Скачать по имени','','secondary')}
      ${pathField('file','Локальный файл для импорта','','gguf','Выберите файл .gguf')}${button('import','upload','Импортировать под этим именем','','secondary')}</details>` : ''
    modal('Модели', modelNav('advanced')+tabBar(availableEngines,engine,'engine')
      +`<form id="model-form">${control('Назначить для','role',roles,role)}${selector}
      ${engine==='llama'||engine==='directml'?'':'<label class="line preference"><input name="vision" type="checkbox" '+(m.vision?'checked':'')+'>'+esc(t('Модель принимает изображения'))+'</label>'}
      <div class="line wrap">${button('scan','refresh',engine==='llama'||engine==='directml'?'Проверить запуск':'Найти модели','','secondary')}${button('unload','',engine==='directml'?'Выгрузить модель':'Выгрузить GGUF','','')}</div>
      <div id="models-list" class="list"></div>
      <div id="transfer" role="status"></div>
      ${transferOptions}
      ${effortButtons(s.config.effort)}
      ${submit('Подключить')}</form>`
      + (s.starter ? '<details class="info"><summary>'+esc(locale()==='ru'?'Режим совместимости · Qwen2.5 Coder 0.5B':'Compatibility · Qwen2.5 Coder 0.5B')+'</summary>'+starter+'</details>':'')
      + (ollama?'<p class="hint">'+esc(t('Для Ollama требуется запущенное приложение.'))+' <a href="https://ollama.com/download" target="_blank" rel="noopener noreferrer">'+esc(t('Скачать Ollama'))+'</a></p>':'')
      +assignments(),'wide')
    bindEffort(true)
    const toggle=$('#route-tasks')
    toggle.onchange=async()=>{
      toggle.disabled=true
      try { await app.configure({routing:{enabled:toggle.checked}}) }
      catch(error) {toggle.checked=!toggle.checked;failure(error)}
      finally {toggle.disabled=false}
    }
    const assign=$('#model-form [name=role]')
    assign.onchange=()=>{
      const profile=assign.value==='default'?s.config.model:s.config.routing[assign.value]
      if (profile && profile.provider!=='remote') models(profile.provider,profile,assign.value)
    }
  }
  function modelForm() {
    const form = $('#model-form')
    const values = Object.fromEntries(new FormData(form))
    delete values.file
    delete values.effort
    delete values.role
    const m = {...modelDraft,...values}
    if (m.provider==='directml') return m
    if (m.provider==='llama') {
      m.gpuLayers=values.gpuLayers?Number(values.gpuLayers):'auto'
      m.vision=!!m.mmproj.trim()
    } else m.vision=values.vision==='on'
    if (m.provider==='llama') m.model=m.gguf.split(/[\\/]/).pop().replace(/\.gguf$/i,'')
    return m
  }
  async function scan(connect=false) {
    const m = modelForm()
    const role=$('#model-form').elements.role.value
    const out = $('#models-list')
    const form = $('#model-form')
    if (connect && m.provider!=='llama' && !m.model.trim()) throw Error(t('Укажите имя или выберите «Найти модели»'))
    scanning?.abort()
    const ctrl = scanning = new AbortController()
    out.innerHTML = '<div class="line info"><span class="spinner"></span>'+esc(t('Подключаюсь…'))+'</div>'
    try {
      const found = await api('models',{config:m},ctrl.signal)
      if (!panel.open || !out.isConnected || ctrl.signal.aborted) return
      const match = found.find(f=>f.name===m.model || (m.provider==='ollama' && f.name===m.model+':latest'))
      if (connect && (match || m.provider==='openai')) {
        if (match) m.model=match.name
        m.parameterCount=match?.parameterCount ?? null
        await app.configure(role==='default'?{model:m}:{routing:{enabled:true,[role]:m}})
        close()
        notify(t('Подключена модель')+' '+shortModel(m))
        return
      }
      out.innerHTML = (connect?hint('Выберите установленную модель из списка.'): '')
        + (found.length ? found.map(({name,size,parameterCount,accessSource,device,gpuName,offloadedLayers,totalLayers,acceleration,gpuCount})=>`<button type="button" class="row" data-action="use-model" data-id="${esc(name)}">${icon('cpu')}<span class="ellipsis">${esc(name)} · ${esc(t(tierNames[capability({name,parameterCount,accessSource,provider:m.provider})]))}</span><small class="last" title="${esc(gpuName)}">${offloadedLayers?offloadedLayers+'/'+totalLayers+' · ':''}${device?esc(deviceLabel({device,acceleration,gpuCount}))+' · ':''}${size?fmtSize(size):''}</small></button>`).join('') : hint('Список пуст. Скачайте или импортируйте модель.'))
      const names=$('#model-names',form)
      if (names) names.innerHTML = opt(found.map(f=>[f.name,f.name]),m.model)
    } catch (e) {
      if (!ctrl.signal.aborted) out.innerHTML = '<div class="info danger">'+esc(t(e.message))+'</div>'
    }
  }
  async function download(op) {
    if (transfer) throw Error(t('Загрузка уже запущена'))
    const ctrl = transfer = new AbortController()
    const progress = $('#transfer')
    const m = op==='ffmpeg' ? undefined : modelForm()
    const file = $('#model-form input[name=file]')?.value
    const role=$('#model-form [name=role]')?.value
    progress.innerHTML = '<div class="line info"><span class="spinner"></span><span id="status">'+esc(t('Начинаю загрузку…'))+'</span>'+button('cancel-download','','Отмена','','last')+'</div>'
    progress.scrollIntoView({block:'nearest'})
    const buttons = $$('button',panel).filter(el=>!['cancel-download','close'].includes(el.dataset.action))
    buttons.forEach(el=>{el.disabled=true})
    try {
      await stream(op,{config:m,device:m?.device,name:m?.model,file},event=>{
        if (event.type==='setup') $('#status',progress).textContent=setupLabel(event)+(Number.isFinite(event.percent)?' · '+event.percent+'%':'')
        if (event.type==='runtime') modelDraft={...m,...event.runtime}
        if (event.type==='working') $('#status',progress).textContent=transferLabel(event.label)
        if (event.type==='model') modelDraft=event.config
        if (event.type==='paths') s.config.paths=event.paths
      },ctrl.signal)
      if (op==='runtime') {
        models('llama',modelDraft,role)
        if (modelDraft.gguf) await scan()
        else notify('Готово к работе')
      } else if (op==='starter') {
        await app.refresh()
        close()
        notify('Стартовая модель подключена')
      } else if (op==='ffmpeg') {
        for (const k of ['ffmpeg','ffprobe']) $('#settings-form [name='+k+']').value=s.config.paths[k]
        notify('FFmpeg и FFprobe готовы к работе')
      } else {
        models('ollama',modelDraft,role)
        await scan()
      }
    } catch (e) { failure(e) }
    finally {
      transfer=null
      progress.innerHTML=''
      buttons.forEach(el=>{el.disabled=false})
    }
  }
  panel.addEventListener('close',()=>{transfer?.abort();scanning?.abort()})
  return {
    actions: {
      telegram:()=>s.installed.includes('telegram')?telegramPanel():app.installPhone(),
      settings: id=>settings(id||'general'), 'advanced-models': ()=>models(), engine:id=>{
        scanning?.abort()
        models(id,id==='directml'?directProfile():modelForm(),$('#model-form').elements.role.value)
      },
      'clear-role':async id=>{
        await app.configure({routing:{[id]:null}})
        models()
        $('.role-settings').open=true
      },
      runtime:()=>download('runtime'),
      scan: ()=>scan(), 'use-model':id=>{
        const el = $('#model-form [name=model]')
        if (el) el.value=id
        return scan(true)
      },
      'cancel-download':()=>transfer?.abort(), starter:()=>download('starter'), ffmpeg:()=>download('ffmpeg'),
      pull:()=>download('pull'), import:()=>download('import'),
      unload:async()=>{await api('unload');notify('Модель выгружена')},
      pick:async id=>{
        const [kind,name] = id.split(':')
        const input = $('[name='+name+']',panel)
        const result = await api('pick',{kind})
        if (result) input.value=result
      },
      'set-mode':id=>app.configure({mode:id})
    },
    forms: {
      'model-form':()=>scan(true),
      'settings-form':async (form,data)=>{
        const tab = form.dataset.tab
        const patch = tab==='general' ? {...data,continuousMinutes:Number(data.continuousMinutes),
          projectContext:data.projectContext==='on',quickSites:data.quickSites==='on'}
          : tab==='model' ? {effort:data.effort,steps:Number(data.steps),routing:{enabled:data.routing==='on'},model:{context:Number(data.context),temperature:Number(data.temperature),vision:data.vision==='on'}}
          : {[tab]:data}
        await app.configure(patch)
        close()
        notify('Настройки сохранены')
      }
    }
  }
}
