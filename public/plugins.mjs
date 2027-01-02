import { $, api, close, modal, panel, badge, button, field, area, submit, esc, hint, notify, failure } from './ui.mjs'
import { t, catalogText } from './i18n.mjs'
import { capability, pluginAllowed, toolAllowed, accessTable, limitedNotice } from './capabilities.mjs'
import { installer, requirement } from './installer.mjs'
import { designLibraryButton, openDesignLibrary } from './design-sources.mjs'
import { designExamples } from './design-sources-languages.mjs'
import { videoAdSettings, videoAdFields, bindVideoAdFields, saveVideoAds } from './video-ads.mjs'

const suggestions = {
  ...designExamples,
  files:'Покажи файлы проекта',
  code:'Напиши функцию для сортировки массива на Python в файл sort.py',
  navigator:'Найди символ calculate',
  quality:'Проверь код index.html',
  layout:'Проверь вёрстку index.html',
  terminal:'Запусти тесты проекта и объясни первую ошибку.',
  review:'Проверь изменения Git и предложи дополнительные тесты.',
  video:'Сделай нарезку из video.mp4 на три клипа по 10 секунд',
  animation:'Сделай анимацию прыгающего мяча на 3 секунды',
  speech:'Озвучь текст: Добро пожаловать в Free Code!',
  sound:'Сделай звук уведомления',
  image:'Сгенерируй изображение синего куба 128×128',
  desktop:'Покажи открытые окна на рабочем столе.',
  web:'Открой сайт в браузере и найди поля регистрации.',
  roblox:'Напиши скрипт Luau, который начисляет очко за касание финиша.',
  unity:'Покажи версию Unity'
}

const title = p => p.custom ? p.name : catalogText(p.id, p.name)
const about = p => p.custom ? p.description : catalogText(p.id+'.about', p.description)
const suggestion = p => p.custom ? '' : catalogText(p.id+'.example', suggestions[p.id] || '')
const toolTitle = tool => catalogText(tool.name, tool.description)

const examples = {
  'files.list':{path:'.'},'files.create':{path:'example.txt', content:'Free Code'},'files.mkdir':{path:'src'},
  'files.read':{path:'README.md'},'files.search':{query:'TODO'},'files.move':{from:'example.txt',to:'notes/example.txt'},
  'navigator.find':{query:'calculate'},'navigator.outline':{path:'src/app.js'},
  'quality.check':{path:'index.html'},'layout.check':{path:'index.html'},
  'terminal.run':{command:'node',args:['--version']},'terminal.openPython':{path:'game/main.py'},'review.git':{view:'diff'},
  'web.open':{url:'https://example.com'},'web.fetch':{url:'https://example.com'},
  'sound.effect':{output:'ping.wav',effect:'ping',seconds:0.6},'speech.say':{output:'voice.wav',text:'Free Code'},
  'speech.transcribe':{input:'voice.wav',output:'transcript.txt',language:'ru'},
  'image.draw':{output:'sunset.png',width:960,height:540},'image.generate':{output:'image.png',prompt:'Mountains at sunset'},
  'animation.render':{output:'animation.apng',seconds:3},'desktop.screenshot':{output:'screen.png'},
  'video.remix':{input:'video.mp4',output:'highlights.mp4',count:3,seconds:12},'video.highlights':{input:'video.mp4',count:3,seconds:12},'video.clip':{input:'video.mp4',output:'short.mp4',duration:15,format:'vertical'},
  'roblox.script':{name:'Hello',source:'print("Hello!")'},'unity.script':{name:'Hello',source:'using UnityEngine;\npublic class Hello : MonoBehaviour { void Start() { Debug.Log("Hello"); } }'}
}

export function plugins(app) {
  const {s}=app
  const setup=installer(app)
  function launchPackage(id) {
    const meta=s.components?.[id]
    if (!meta?.launcher || s.config.permissions.launch==='deny') return
    const open=()=>api('launchEditorSetup',{id,approved:true})
    const label=meta.launcher==='hub'?'Unity Hub':t('Открыть установщик')
    if (s.config.permissions.launch==='allow') return open()
    app.confirm(label,meta.installer||meta.component,t('Запустить'),open)
  }
  let group='Все', query=''
  const find = id=>s.catalog.find(p=>p.id===id)
  const installed = id=>s.installed.includes(id)
  const permissions = keys => [...new Set(keys)].map(k=>catalogText('perm.'+k,s.permissions[k][0])).join(' · ')
  const category = key => catalogText(key,t(key))
  const useButton = p => p.id==='telegram' && installed(p.id) ? button('plugin-use','phone','Подключение',p.id,'secondary') : installed(p.id) ? button('plugin-use','check','В чат',p.id,'quiet') : button('install','plus','Установить',p.id,'secondary')
  function catalog() {
    const limited=capability(s.config.model)==='basic'
    const groups=limited?['Все','Установленные','Разработка','Компьютер']:['Все','Установленные','Разработка','Медиа','Компьютер','Мои навыки']
    if (!groups.includes(group)) group='Все'
    const search=esc(t('Поиск плагинов'))
    modal('Плагины',`<div class="line wrap"><input type="search" id="plugin-q" aria-label="${search}" placeholder="${search}" value="${esc(query)}">
      ${limited?button('models','cpu','Модели','','secondary'):button('import-skill','upload','SKILL.md','','secondary')+button('new-skill','plus','Создать навык','','primary')}</div>
      ${limited?hint('Показаны плагины, доступные для выбранной модели.'):''}
      <details class="info"><summary>Возможности модели · ${limited?'базовые':'расширенные'}</summary>
        ${hint('Права зависят от активной языковой модели, режима и ваших разрешений. Название комплекта не меняет права.')}
        ${s.config.model.accessSource==='unknown'?hint('Движок не подтвердил размер модели. Доступны базовые инструменты. Проверьте подключение в настройках.'):''}
        <p><strong>Все языковые модели</strong></p>
        ${hint(s.catalog.filter(p=>accessTable.basic.plugins.includes(p.id)).map(title).join(' · '))}
        <p><strong>Дополнительно для средних и топовых</strong></p>
        ${hint(s.catalog.filter(p=>accessTable.medium.plugins.includes(p.id) && !accessTable.basic.plugins.includes(p.id)).map(title).join(' · '))}
        ${hint('Также доступны пользовательские навыки и непрерывный режим. Перед передачей снимка экрана модели зрения приложение попросит подтверждение.')}
      </details>
      <div class="tabs plugin-tabs">${groups.map(g=>button('plugin-group','',category(g),g,g===group?'selected':'')).join('')}</div>
      <div id="catalog" class="grid"></div>`,'wide')
    $('#plugin-q').oninput=e=>{query=e.target.value;tiles()}
    tiles()
  }
  function tiles() {
    const list=s.catalog.filter(p=>pluginAllowed(s.config.model,p.id) && (group==='Все' || group==='Установленные' && installed(p.id) || group===p.category)
      && [title(p),about(p),category(p.category),p.id,...p.tools.flatMap(tool=>[tool.name,toolTitle(tool)])].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
    $('#catalog').innerHTML=list.map(p=>`<div class="tile">
      <div class="row">${badge(p.icon,p.id)}<div><h3>${esc(title(p))}</h3><small>${esc(category(p.category))}</small></div></div>
      ${hint(about(p))}
      ${requirement(s,p.id)}
      <div class="row">${button('plugin','','Подробнее',p.id)}<div class="spacer"></div>${useButton(p)}</div>
    </div>`).join('') || hint('Плагины не найдены')
  }
  async function toggle(id, enable) {
    if (enable) {
      if (!await setup.start(id)) return
      if (id==='telegram') return
    } else {
      s.installed=await api('toggle',{id,enabled:false})
      app.renderShell()
    }
    if ($('#catalog')) tiles()
    else if (panel.open && $('#plugin-details')?.dataset.plugin===id) detail(id)
    if (enable) notify(s.components?.[id]?.external?'Плагин готов. Приложение устанавливается отдельно.':'Готово! Опишите задачу в чате.')
  }
  function detail(id) {
    const p=find(id)
    if (!p || !pluginAllowed(s.config.model,id)) return notify('Для этого плагина выберите среднюю или топовую модель')
    const tools=p.id==='telegram'?'':p.tools.filter(tool=>toolAllowed(s.config.model,id,tool.name)).map(tool=>`<div class="tool-spec"><div class="row"><div><strong>${esc(toolTitle(tool))}</strong>${hint(tool.name)}</div>
      ${installed(id)?button('tool','play','Запустить',tool.name,'secondary'):''}</div></div>`).join('')
    modal(title(p),`
      <div id="plugin-details" class="line wrap" data-plugin="${esc(id)}">${badge(p.icon,p.id)}<strong>${esc(category(p.category))}</strong><div class="spacer"></div>
        ${installed(id)?button('uninstall','','Убрать',id,'secondary'):''}${useButton(p)}</div>
      <div class="info"><p>${esc(about(p))}</p><div class="package-detail">${requirement(s,p.id)}
        ${installed(id)&&s.plans?.[id]?.component?button('install','refresh','Проверить и восстановить',id,'secondary'):''}</div></div>
      ${designLibraryButton(id,installed(id))}
      ${suggestion(p)?'<div class="info"><strong>'+esc(t('Пример запроса'))+'</strong>'+hint(suggestion(p))+'</div>':''}
      ${id==='video' && installed(id)?videoAdSettings(s.config.videoAds):''}
      ${tools?hint(t('Разрешения')+' · '+permissions(p.tools.flatMap(tool=>tool.permissions))):''}
      <div class="toolbar">${button('export-skill','download','SKILL.md',id)}
        ${p.custom?button('edit-skill','compose','Изменить',id)+button('remove-skill','trash','Удалить',id):button('settings','shield','Разрешения','permissions')}</div>
      ${p.example ? '<div class="info">'+hint(p.example.tool)+button('replay','play','Проверить параметры',p.id,'quiet')+'</div>':''}
      <details class="info"><summary>${esc(t('Инструкция для модели'))}</summary>${hint(p.instructions)}</details>
      ${tools?'<details class="info"><summary>'+esc(t('Ручной запуск'))+'</summary>'+hint('Разрешения проверяются при каждом запуске.')+tools+'</details>':''}
    `,'wide','plugins')
    if (id==='video') bindVideoAdFields()
  }
  function tool(name, preset) {
    const p=s.catalog.find(p=>p.tools.some(tool=>tool.name===name))
    if(!p || !toolAllowed(s.config.model,p.id,name)) return notify(limitedNotice)
    const spec=p.tools.find(tool=>tool.name===name)
    if (!installed(p.id)) { detail(p.id);notify('Сначала установите плагин.');return }
    const example=preset || examples[name] || {}
    const fields = Object.entries(spec.args).map(([k,label])=>{
      if (name==='video.clip' || name==='video.remix') {
        if (k==='ad') return videoAdFields(example,s.config.videoAds)
        if (['adSeconds','adPlacement','adInterval'].includes(k)) return ''
      }
      const value=example[k] ?? ''
      const complex=['layers','clips','heatmap','source','text','content','before','after','prompt'].includes(k)
      const desc=catalogText(name+'.'+k,typeof label==='string'?label:JSON.stringify(label))
      const formatted=typeof value==='object'?JSON.stringify(value):value
      return (complex?area(k,k,formatted,3):field(k,k,formatted))+'<small>'+esc(desc)+'</small>'
    }).join('')
    modal(toolTitle(spec),`<form id="tool-form" data-name="${esc(name)}">${hint(name)}<div class="info">${esc(t('Проект'))} · ${esc(app.project().name)}<br>${esc(permissions(spec.permissions))}</div>
      ${fields || hint('Параметры не требуются.')}
      <div class="actions">${button('plugin','back','Назад',p.id,'secondary')}<button class="primary" type="submit">${esc(t('Запустить'))}</button></div>
    </form>`)
    if (p.id==='video') bindVideoAdFields()
  }
  function edit(data={}, existing=false) {
    modal(existing?'Изменить навык':'Создать навык',`<form id="skill-form" data-overwrite="${existing}">
      ${hint('Пользовательские навыки доступны средним и топовым моделям.')}
      <div class="pair">${field('name','Название',data.name,'','required maxlength="80"')}
        ${field('id','ID',data.id,'check-tests', 'required maxlength="64" pattern="[a-z0-9]+(-[a-z0-9]+)*" '+(existing?'readonly':''))}</div>
      ${area('description','Когда применять',data.description,2,'','required maxlength="1024"')}
      ${area('instructions','Инструкция для модели',data.instructions,8,'','required maxlength="32000"')}
      ${data.example ? area('example','JSON',JSON.stringify(data.example,null,2),5) : ''}
      ${hint('Перед сохранением удалите личные данные.')}
      ${submit('Сохранить')}</form>`,'wide','plugins')
  }
  $('#skill-file').onchange=async e=>{
    const f=e.target.files[0]
    e.target.value=''
    if (!f) return
    try {
      if (f.size>120000) throw Error(t('Файл SKILL.md слишком большой'))
      edit(await api('parseSkill',{text:await f.text()}))
    } catch (e) {failure(e)}
  }
  return {
    install:setup.start,
    actions:{
      'cancel-plugin':setup.cancel,
      'design-library':id=>openDesignLibrary(app,id),
      'launch-package':launchPackage,
      plugins:()=>{group='Все';query='';catalog()},'plugin-group':id=>{group=id;catalog()},
      plugin:detail,tool:id=>tool(id),replay:id=>{const ex=find(id).example;tool(ex.tool,ex.args)},install:id=>toggle(id,true),uninstall:id=>toggle(id,false),
      'plugin-use':id=>{const p=find(id);if (!p || !installed(id) || !pluginAllowed(s.config.model,id)) return;close();if(id==='telegram')return app.telegramPanel();app.usePlugin(id,suggestion(p))},
      'new-skill':()=>edit(),'edit-skill':id=>edit(find(id),true),
      'import-skill':()=>$('#skill-file').click(),
      'remove-skill':id=>app.confirm(t('Удалить навык?'),find(id).name,t('Удалить'),async()=>{
        await api('removeSkill',{id})
        await app.refresh()
        catalog()
      }),
      'export-skill':async id=>{
        const text=await api('exportSkill',{id})
        const a=document.createElement('a')
        a.href=URL.createObjectURL(new Blob([text],{type:'text/markdown'}))
        a.download='SKILL.md'
        a.click()
        setTimeout(()=>URL.revokeObjectURL(a.href),1000)
      },
      'remember':id=>{
        const index=s.messages.findIndex(m=>m.seq===Number(id))
        const before=s.messages.slice(0,index+1)
        const at=before.findLastIndex(m=>m.role==='user')
        const tools=[...new Set(before.slice(at).filter(m=>m.role==='tool'&&!m.detail.failed).map(m=>m.detail.tool))]
        const instructions=(tools.length?t('Ручной запуск')+' · '+tools.join(', ')+'\n\n':'')+(s.messages[index].role==='assistant'?s.messages[index].content:t('Проверьте параметры и результат.'))
        let example
        const action=before.slice(at).findLast(m=>m.role==='tool'&&!m.detail.failed && !/^(desktop|web|terminal)\./.test(m.detail.tool) && m.detail.tool!=='help')
        if (action) {
          try { example={tool:action.detail.tool,args:JSON.parse(action.detail.args)} } catch { /* An abbreviated call stays instruction-only. */ }
        }
        edit({description:before[at]?.content.slice(0,400),instructions:instructions.slice(0,32000),example})
      }
    },
    forms:{
      'video-ads-form':(form,data)=>saveVideoAds(app,data),
      'skill-form':async(form,data)=>{
        if (data.example?.trim()) {
          try { data.example=JSON.parse(data.example) } catch { throw Error(t('Проверьте JSON')) }
        } else delete data.example
        const skill=await api('saveSkill',{skill:data,overwrite:form.dataset.overwrite==='true'})
        await app.refresh()
        detail(skill.id)
        notify('Готово! Опишите задачу в чате.')
      },
      'tool-form':async(form,data)=>{
        const args={}
        for (const [k,v] of Object.entries(data)) {
          if (!v && !['content','after'].includes(k)) continue
          const json=['args','layers','clips','heatmap'].includes(k)
          const numeric=/^(x|y|toX|toY|rate|start|startHz|endHz|count|duration|seconds|adSeconds|adInterval|width|height|volume|fps|timeout|steps|lines|seed|limit|delay|delayMs|maxChars)$/.test(k)
          try { args[k] = json?JSON.parse(v):numeric?Number(v):v }
          catch {throw Error(t('Проверьте JSON')+' · '+k)}
          if (numeric && !Number.isFinite(args[k])) throw Error(t('Введите число')+' · '+k)
        }
        close()
        const tool=form.dataset.name
        const spec=s.catalog.flatMap(p=>p.tools).find(item=>item.name===tool)
        await app.submit(toolTitle(spec),[],{action:{tool,args}})
      }
    }
  }
}
