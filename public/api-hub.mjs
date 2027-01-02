import { $, api, button, close, esc, icon, modal, notify, panel } from './ui.mjs'
import { t } from './i18n.mjs'
import { modelNav } from './model-nav.mjs'
import { apiServices } from './api-services.mjs'
import { tierNames } from './capabilities.mjs'

const label=text=>esc(t(text))
const consent='Разрешаю отправлять этому поставщику запросы, историю чата, вложения и контекст проекта. Поставщик может взимать плату за запросы.'
const levels=[['basic','speed1'],['medium','speed2'],['top','speed4']]
const status='<div role="status" aria-live="polite"></div>'
const listButton=()=>button('api-list','refresh','Получить список моделей','','secondary')
const submit=text=>'<button class="primary" type="submit">'+label(text)+'</button>'

function options(name,title,rows,selected) {
  return '<fieldset><legend>'+label(title)+'</legend><div class="api-options '+(name==='capability'?'api-tier':'')+'">'+
    rows.map(([id,text,symbol])=>'<label><input type="radio" name="'+name+'" value="'+esc(id)+'" '+
      (id===selected?'checked':'')+'><span>'+(symbol?icon(symbol,16):'')+label(text)+'</span></label>').join('')+
    '</div></fieldset>'
}

function address(base) {
  return '<div class="api-address">'+icon('globe',14)+'<bdi dir="ltr">'+esc(base)+'</bdi></div>'
}

function note(text) {
  return '<p class="api-note">'+icon('shield',15)+'<span>'+label(text)+'</span></p>'
}

// Keep provider-supplied names in option text, never in the translation or
// markup pipeline. Allow entering an ID even when /models is unavailable.
function catalogue(form,names,selected='') {
  const catalog=$('#api-catalog',form)
  const input=$('#api-model',form)
  catalog.replaceChildren(new Option(t('Ввести вручную'),''))
  for(const name of names) catalog.add(new Option(name,name))
  catalog.value=names.includes(selected)?selected:''
  catalog.parentElement.hidden=!names.length
  if(!input) return
  const update=()=>{
    input.parentElement.hidden=!!catalog.value
    input.disabled=!!catalog.value
  }
  catalog.onchange=()=>{
    update()
    if(!catalog.value) input.focus()
  }
  update()
}

const picker=()=>'<label class="field" hidden>'+label('Модель')+
  '<select id="api-catalog" dir="ltr"></select></label>'

export function apiHub(app) {
  const {s}=app
  let pending
  const profiles=()=>s.remote.profiles
  const active=()=>s.config.model.provider==='remote'?s.config.model:null
  const current=form=>panel.open && panel.contains(form)

  function clear() {
    pending?.abort()
    const field=$('#api-key',panel)
    if(field) field.value=''
  }
  panel.addEventListener('close',clear)
  panel.addEventListener('click',e=>{
    if(e.target.closest('.model-nav button')) clear()
  })

  function render(content) {
    clear()
    modal('Модели',modelNav('api')+'<section class="api-hub">'+content+'</section>','wide')
    return $('.api-hub form',panel)
  }

  async function run(form,work) {
    if(!current(form) || form.inert) return
    const ctrl=pending=new AbortController()
    const output=$('[role=status]',form)
    form.inert=true
    form.setAttribute('aria-busy','true')
    output.className=''
    output.innerHTML='<span class="spinner"></span>'+label('Идёт проверка…')
    try {
      const result=await work(ctrl.signal)
      if(current(form)) output.textContent=result || ''
    } catch(error) {
      if(!current(form) || ctrl.signal.aborted) return
      output.className='danger'
      const [message,http]=error.message.split(' · HTTP ')
      output.textContent=t(message)+(http?' · HTTP '+http:'')
    } finally {
      if(ctrl===pending) pending=null
      form.inert=false
      form.removeAttribute('aria-busy')
    }
  }

  function activeInfo() {
    const model=active()
    if(!model) return ''
    return '<div class="api-card" id="api-active"><div class="api-inline">'+icon('checkCircle',17)+
      '<strong>'+label('Подключено')+' · <bdi>'+esc(model.model)+'</bdi></strong>'+
      button('api-disconnect','','Отключить',model.profileId,'last secondary')+'</div><small>'+
      label('После отключения вернутся локальные настройки.')+'</small></div>'
  }

  function edit(id='') {
    const saved=profiles().find(profile=>profile.id===id)
    const services=apiServices.map(p=>[p.id,p.id==='custom'?'Свой сервер':p.name])
    const form=render('<form id="api-key-form" autocomplete="off">'+
      (!profiles().length?activeInfo():'')+
      (saved?'<div><h3>'+label('Изменить ключ')+' · '+esc(saved.name)+'</h3>'+address(saved.base)+'</div>':
        '<div>'+options('service','Поставщик',services,services[0][0])+address(apiServices[0].base)+'</div>'+
        '<label class="field" hidden>'+label('Адрес API')+'<input id="api-base" type="url" required disabled dir="ltr" spellcheck="false" maxlength="500" placeholder="https://api.example.com/v1"></label>')+
      '<div class="api-card"><div class="api-inline">'+
      '<label class="field">'+label('API-ключ')+
        '<input id="api-key" type="password" dir="ltr" autocomplete="off" spellcheck="false" maxlength="8192" required placeholder="••••••••••••"></label>'+
      '<label class="field">'+label('Название')+
        '<input id="api-name" maxlength="100" value="'+esc(saved?.name)+'" placeholder="'+esc(saved?.name||services[0][1])+'"></label></div>'+
      '<small>'+label('Ключ можно создать в кабинете поставщика.')+'</small>'+
      note(s.remote.persistent?'Windows шифрует ключ для вашей учётной записи.':'Ключ хранится до закрытия приложения.')+
      '</div>'+picker()+status+'<div class="api-actions">'+listButton()+
      (profiles().length?button('api-hub','','Отмена',id,'secondary'):'')+submit('Сохранить ключ')+'</div></form>')
    form.dataset.profile=id
    const key=$('#api-key',form)
    const base=$('#api-base',form)
    const forgetList=()=>{
      catalogue(form,[])
      $('[role=status]',form).textContent=''
    }
    key.oninput=forgetList
    if(!saved) {
      base.oninput=()=>{key.value='';forgetList()}
      form.onchange=event=>{
        if(event.target.name!=='service') return
        const service=apiServices.find(p=>p.id===event.target.value)
        key.value=''
        forgetList()
        base.disabled=base.parentElement.hidden=!!service.base
        $('.api-address',form).hidden=!service.base
        $('.api-address bdi',form).textContent=service.base
        $('#api-name',form).placeholder=service.base?service.name:t('Название')
      }
    }
  }

  // The key input deliberately has no name. It is not part of the generic
  // FormData submitted by the shell and is never placed in application state.
  function keyData(form) {
    const payload={id:form.dataset.profile,name:$('#api-name',form).value.trim(),key:$('#api-key',form).value}
    if(!payload.id) {
      payload.service=form.elements.service.value
      if(payload.service==='custom') payload.base=$('#api-base',form).value.trim()
    }
    return payload
  }

  function modelId(form) {
    return $('#api-catalog',form).value || $('#api-model',form)?.value.trim() || ''
  }

  function list(_,button) {
    const form=button.form
    const adding=form.id==='api-key-form'
    if(adding && !form.reportValidity()) return
    return run(form,async signal=>{
      const data=adding?keyData(form):{id:form.dataset.profile}
      const models=await api('apiModels',data,signal)
      if(!current(form)) return
      catalogue(form,models.map(item=>item.name),modelId(form))
      if(!adding) form.dispatchEvent(new Event('input'))
      if(!models.length) return t('Список пуст. Введите имя модели вручную.')
      return t('Модели')+' · '+models.length
    })
  }

  function save(form) {
    return run(form,async signal=>{
      const result=await api('apiSave',keyData(form),signal)
      $('#api-key',form).value=''
      const names=Array.from($('#api-catalog',form).options).map(o=>o.value).filter(Boolean)
      await app.refresh()
      if(current(form)) show(result.id,names,modelId(form))
    })
  }

  function show(id='',names=[],selected='') {
    const model=active()
    const profile=profiles().find(p=>p.id===(id || model?.profileId)) || profiles()[0]
    if(!profile) return edit()
    const enabled=profile.id===model?.profileId
    const currentModel=enabled?model.model:''
    const form=render('<form id="api-use-form">'+activeInfo()+
      '<div class="api-card"><div class="api-inline api-model-row">'+
      '<label class="field">'+label('Подключение')+'<select id="api-profile"></select></label>'+
      button('api-add','plus','Новое подключение','','secondary')+'</div>'+
      address(profile.base)+'<div class="api-profile-actions">'+button('api-edit','compose','Изменить ключ',profile.id)+
      (enabled?'':button('api-delete','trash','Удалить',profile.id))+'</div></div>'+
      '<div class="api-inline api-model-row">'+picker()+
        '<label class="field">'+label('Модель')+'<input id="api-model" required dir="ltr" autocomplete="off" spellcheck="false" maxlength="512" value="'+
        esc(selected||currentModel)+'" placeholder="'+label('Имя модели')+'"></label>'+listButton()+'</div>'+
      options('capability','Уровень модели',levels.map(([level,symbol])=>[level,tierNames[level],symbol]),enabled?model.capability:'medium')+
      '<label class="api-check"><input type="checkbox" id="api-vision" '+(enabled && model.vision?'checked':'')+'>'+label('Распознавание изображений')+'</label>'+
      '<div class="api-stack" id="api-data"><small>'+label('Эта модель заменит текущие модели во всех задачах.')+
      '</small><label class="api-check"><input id="api-consent" type="checkbox" required><span>'+label(consent)+' '+
      label('При разрешённом доступе к инструментам поставщик API может также получить вывод терминала, данные из браузера и снимки экрана.')+'</span></label></div>'+
      status+'<div class="api-actions">'+button('close','','Готово','','secondary')+submit('Подключить')+'</div></form>')
    form.dataset.profile=profile.id
    const choose=$('#api-profile',form)
    for(const entry of profiles()) choose.add(new Option(entry.name,entry.id,false,entry.id===profile.id))
    choose.onchange=()=>show(choose.value)
    catalogue(form,names,selected||currentModel)
    const box=$('#api-consent',form)
    const update=event=>{
      if(event && event.target!==box) box.checked=false
      const same=enabled && !model.cloudId && modelId(form)===model.model &&
        form.elements.capability.value===model.capability && $('#api-vision',form).checked===model.vision
      $('#api-data',form).hidden=box.disabled=same
      const connect=$('button[type=submit]',form)
      connect.hidden=same
      connect.disabled=!box.checked || !modelId(form)
      const dismiss=$('[data-action=close]',form)
      dismiss.className=same?'primary':'secondary'
      dismiss.textContent=t(same?'Готово':'Отмена')
    }
    form.oninput=update
    form.onchange=update
    update()
  }

  function connect(form) {
    const box=$('#api-consent',form)
    if(!box.checked || box.disabled) return
    const profileId=form.dataset.profile
    const model={provider:'remote',profileId,cloudId:null,model:modelId(form),context:32768,
      vision:$('#api-vision',form).checked,capability:form.elements.capability.value}
    return run(form,async signal=>{
      const patch={model,routing:{enabled:false,analysis:null,code:null,vision:null}}
      if(s.config.taskMode==='continuous') patch.taskMode='normal'
      await api('settings',{consent:profileId,patch},signal)
      await app.refresh()
      if(current(form)) {close();notify('Подключено')}
    })
  }

  function disconnect(id,button) {
    const form=button.form
    return run(form,async signal=>{
      await api('apiDisconnect',{id},signal)
      await app.refresh()
      if(current(form)) show(id)
    })
  }

  function remove(id) {
    const profile=profiles().find(p=>p.id===id)
    if(!profile) return
    app.confirm('Удалить подключение?',profile.name+' · '+profile.base+'\n'+t('Ключ удалится с этого ПК. Отозвать его можно у поставщика.'),'Удалить',async()=>{
      await api('apiRemove',{id})
      await app.refresh()
      show()
    })
  }

  return {actions:{'api-hub':id=>show(id),'api-list':list,'api-add':()=>edit(),'api-edit':edit,
    'api-delete':remove,'api-disconnect':disconnect},forms:{'api-key-form':save,'api-use-form':connect}}
}
