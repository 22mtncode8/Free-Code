import { $, api, button, close, esc, ib, icon, modal, notify, panel } from './ui.mjs'
import { locale } from './i18n.mjs'
import { modelNav } from './model-nav.mjs'
import { cloudProviders, cloudKeySupports } from './cloud-catalog.mjs'

const tr=(ru,en)=>locale()==='ru'?ru:en
const provider=id=>cloudProviders.find(p=>p.id===id)
const options=cloudProviders.flatMap(p=>p.models.map(m=>({...m,service:p.id,code:p.id+'/'+m.id})))
const match=({service,model})=>options.find(m=>m.service===service && m.id===model)
const info=(ru,en)=>'<p class="cloud-note">'+esc(tr(ru,en))+'</p>'
const check=(id,ru,en)=>'<label class="cloud-check"><input id="'+id+'" type="checkbox" required><span>'+esc(tr(ru,en))+'</span></label>'

function keyFields(s,first=false) {
  return '<div class="cloud-key-fields"><div class="cloud-key-row">'+
    '<label class="field">'+tr('Сервис','Service')+'<select id="cloud-service">'+
    cloudProviders.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join('')+'</select></label>'+
    '<label class="field"><span>'+tr('Ключ API','API key')+
    ' <a id="cloud-get" target="_blank" rel="noopener noreferrer">'+tr('Получить ключ','Get a key')+icon('arrow',14)+'</a></span>'+
    '<input id="cloud-key" type="password" dir="ltr" spellcheck="false" maxlength="8192" autocomplete="off" placeholder="••••••••••••"></label></div>'+
    '<p class="cloud-note" id="cloud-access" hidden></p>'+
    '<div class="cloud-key-row"><label class="field">'+tr('Название ключа (необязательно)','Key label (optional)')+
    '<input id="cloud-name" maxlength="100" autocomplete="off"></label>'+
    button('cloud-add-key','plus',tr('Добавить в список','Add to list'),'','secondary')+'</div>'+
    (first?info('Для нескольких сервисов добавляйте ключи в список по одному. Для одного сервиса можно сразу нажать «Подключить облако».',
      'For multiple services, add keys to the list one at a time. For one service, go straight to “Connect cloud”.'):'')+
    info('Для запроса списка моделей ключ отправляется только выбранному сервису без сообщений чата.',
      'Only the selected service receives the key to list models. No chat messages are sent.')+
    (s.remote.persistent?info('Windows шифрует ключ для вашей учётной записи.','Windows encrypts the key for your account.'):
      info('Ключ хранится только до закрытия приложения.','The key is kept only until Free Code closes.'))+'</div>'
}

function modelRows(available,selected) {
  const ordered=[...selected,...available.filter(m=>!selected.includes(m))]
  return ordered.map((m,i)=>{
    const on=selected.includes(m)
    const detail=[provider(m.service).name,
      m.context.toLocaleString(locale())+' '+tr('токенов','tokens'),
      m.vision && tr('зрение','vision'),
      m.reasoningSwitch && tr('рассуждение вкл./выкл.','reasoning on/off'),
      m.efforts?.length && tr('выбор усилия','effort control')].filter(Boolean).join(' · ')
    const arrow=(direction,label)=>ib('cloud-'+direction,'up',label+' · '+m.name,m.code)
    return '<div class="cloud-model-row"><label><input type="checkbox" data-cloud-model="'+esc(m.code)+'" '+(on?'checked':'')+'>'+
      '<span><strong>'+esc(m.name)+'</strong><small>'+esc(detail)+'</small></span></label>'+
      (on?'<span class="cloud-order">'+(i===0?tr('Основная','Primary'):'#'+(i+1))+'</span>'+
        (i>0?arrow('up',tr('Поднять','Move up')):'')+
        (i<selected.length-1?arrow('down',tr('Опустить','Move down')):''):'')+'</div>'
  }).join('')
}

export function cloudMode(app) {
  const {s}=app
  let pending,draft
  const profiles=()=>s.remote.profiles.filter(p=>provider(p.service) && cloudKeySupports(p,p.service))
  const saved=()=>s.remote.cloud
  const active=()=>saved() && s.config.model.cloudId===saved().id
  const current=form=>panel.open && panel.contains(form)
  const selectedServices=()=>[...new Set(draft.models.map(m=>provider(m.service)))]
  const serviceKeys=(service,model)=>profiles().filter(p=>draft.keys.has(p.id) &&
    cloudKeySupports(p,service,model)).map(p=>p.id)
  function clear() {
    pending?.abort()
    pending=null
    const input=$('#cloud-key',panel)
    if(input) input.value=''
  }
  panel.addEventListener('close',clear)
  panel.addEventListener('click',e=>{
    if(e.target.closest('.model-nav button,#cloud-plan [data-action=recommend]')) clear()
  })
  function show() {
    const prior=saved()?.routes||[]
    const keys=new Set(prior.flatMap(r=>r.keyIds))
    const primary=profiles().find(p=>p.service==='openrouter')||profiles()[0]
    if(primary && !prior.length) keys.add(primary.id)
    draft={keys,models:prior.length?prior.map(match).filter(Boolean):
      options.filter(m=>primary?cloudKeySupports(primary,m.service,m.id):m.service===cloudProviders[0].id)}
    render()
  }
  function listKeys() {
    return profiles().map(p=>{
      const used=active() && saved().routes.some(r=>r.keyIds.includes(p.id))
      return '<div class="cloud-profile"><label><input type="checkbox" data-cloud-profile="'+esc(p.id)+'" '+
        (draft.keys.has(p.id)?'checked':'')+'><span>'+esc(p.name)+'<small>'+esc(provider(p.service).name)+
        '</small></span></label>'+(used?'':ib('cloud-remove','trash',tr('Удалить ключ','Remove key')+' · '+p.name,p.id))+'</div>'
    }).join('')
  }
  function render(message='') {
    clear()
    const first=!profiles().length
    modal('Модели',modelNav('cloud')+'<form id="cloud-plan">'+
      '<div class="cloud-heading"><h3>'+tr('Облачные сервисы','Cloud services')+'</h3>'+
      (active()?button('cloud-off','',tr('Отключить облако','Disconnect cloud'),'','secondary'):'')+'</div>'+
      info('Скачивать модели не нужно. Тарифы и лимиты зависят от сервиса. Непрерывный режим доступен только локально.',
        'No model downloads. Each service sets its rates and limits. Continuous mode is local only.')+
      (first?keyFields(s,true):'<section class="cloud-profiles">'+listKeys()+
        '<details><summary>'+icon('plus',16)+tr('Добавить сервис или ещё один ключ','Add a service or another key')+'</summary>'+keyFields(s)+'</details></section>')+
      '<div role="status" aria-live="polite"></div>'+
      '<p class="cloud-note" id="cloud-switch-help" hidden>'+
      tr('В чате выберите «Авто» для переключения между сервисами при сбое или укажите один сервис, чтобы запросы шли только ему.',
        'In chat, choose Auto to switch services on failure, or pick one service to send requests only to it.')+'</p>'+
      '<details id="cloud-queue" '+(first?'':'open')+'><summary><span>'+tr('Порядок моделей','Model order')+
      '</span><span id="cloud-summary"></span></summary>'+
      info('При лимите, недоступности или тайм-ауте Free Code попробует следующую выбранную модель. Если история не помещается, старые сообщения не войдут в этот запрос.',
        'On a quota limit, unavailable service or timeout, Free Code tries the next selected model. Older messages may be left out of that request if needed.')+
      '<div id="cloud-models"></div>'+
      info('Для каждого сервиса можно выбрать до восьми ключей. Они чередуются и делят общую квоту.',
        'Select up to eight keys per service. Rotating keys does not raise a shared quota.')+'</details>'+
      '<div class="cloud-consent">'+
      '<div id="cloud-recipients"></div>'+
      check('cloud-free','Я использую бесплатный тариф или доступные кредиты выбранных сервисов. На платном тарифе возможны списания.',
        'I use the selected services’ free tiers or credits. Paid accounts may incur charges.')+
      check('cloud-consent','Разрешаю выбранным сервисам получать запросы, историю, вложения, контекст проекта и результаты инструментов, включая снимки экрана.',
        'I allow the selected services to receive prompts, history, attachments, project context and tool results, including screenshots.')+
      '</div><div class="actions">'+
      button('recommend','monitor',tr('Локальные модели','Local models'),'','secondary')+
      '<button class="primary" type="submit">'+(active()?tr('Сохранить выбор','Save changes'):
        tr('Подключить облако','Connect cloud'))+'</button></div></form>','wide cloud-dialog')
    const form=$('#cloud-plan')
    const key=$('#cloud-key',form)
    const service=$('#cloud-service',form)
    const keyName=$('#cloud-name',form)
    const consent=$('#cloud-consent',form)
    const free=$('#cloud-free',form)
    const submit=$('button[type=submit]',form)
    const add=$('[data-action=cloud-add-key]',form)
    const unused=cloudProviders.find(p=>!profiles().some(row=>row.service===p.id))
    if(unused) service.value=unused.id
    function fields() {
      const p=provider(service.value)
      key.value=keyName.value=''
      keyName.placeholder=p.name+' '+(1+profiles().filter(x=>x.service===p.id).length)
      $('#cloud-get',form).href=p.keysUrl
      const note=$('#cloud-access',form)
      note.textContent=p.accessNote?tr(p.accessNote.ru,p.accessNote.en):''
      note.hidden=!note.textContent
      if(first) draft.models=options.filter(m=>m.service===p.id)
    }
    function available() {
      return options.filter(m=>first?m.service===service.value:serviceKeys(m.service,m.id).length)
    }
    function validate() {
      const entered=!!key.value.trim()
      add.disabled=!entered
      submit.disabled=!draft.models.length || !consent.checked || (!free.disabled && !free.checked) || (first?!entered:entered)
    }
    function update() {
      free.checked=consent.checked=false
      for(const row of profiles()) {
        const box=$('[data-cloud-profile="'+row.id+'"]',form)
        box.disabled=!box.checked && serviceKeys(row.service).length>=8
      }
      const pool=available()
      draft.models=draft.models.filter(m=>pool.includes(m))
      const selected=selectedServices()
      free.closest('label').hidden=free.disabled=!selected.some(p=>p.freeTierRequired)
      $('#cloud-switch-help',form).hidden=selected.length<2
      $('#cloud-recipients',form).textContent=selected.length?
        tr('Получатели','Recipients')+' · '+selected.map(p=>p.name).join(', '):
        tr('Выберите ключ и модель','Select a key and a model')
      $('#cloud-models',form).innerHTML=modelRows(pool,draft.models)
      $('#cloud-summary',form).textContent=draft.models.map(m=>m.name).join(' → ') ||
        tr('Выберите ключ и модель','Select a key and a model')
      validate()
    }
    fields()
    update()
    if(!first) $('.cloud-profiles details',form).ontoggle=e=>{
      if(!e.target.open) {
        key.value=keyName.value=''
        validate()
      }
    }
    form.oninput=e=>{
      if(e.target===key || e.target===keyName) consent.checked=false
      validate()
    }
    form.onchange=e=>{
      const el=e.target
      if(el===service) fields()
      else if(el.dataset.cloudProfile) {
        const id=el.dataset.cloudProfile
        const p=profiles().find(row=>row.id===id)
        const had=serviceKeys(p.service).length
        if(el.checked) draft.keys.add(id)
        else draft.keys.delete(id)
        if(!had && el.checked) draft.models.push(...options.filter(m=>cloudKeySupports(p,m.service,m.id)))
      } else if(el.dataset.cloudModel) {
        const m=options.find(m=>m.code===el.dataset.cloudModel)
        if(el.checked) draft.models.push(m)
        else draft.models=draft.models.filter(v=>v!==m)
      } else return validate()
      update()
      if(el.dataset.cloudModel) $('[data-cloud-model="'+el.dataset.cloudModel+'"]',form)?.focus()
    }
    form.moveModel=(code,direction)=>{
      const list=draft.models
      const index=list.findIndex(m=>m.code===code),to=index+direction
      if(index<0 || to<0 || to>=list.length) return
      list.splice(to,0,list.splice(index,1)[0])
      update()
      $('[data-cloud-model="'+code+'"]',form)?.focus()
    }
    $('[role=status]',form).textContent=message
    if(first) key.focus({preventScroll:true})
  }
  async function busy(form,work) {
    if(!current(form) || pending) return
    const ctrl=pending=new AbortController()
    const status=$('[role=status]',form)
    form.inert=true
    form.setAttribute('aria-busy','true')
    status.innerHTML='<span class="spinner"></span>'+tr('Проверяю…','Checking…')
    try {
      await work(ctrl.signal)
    } catch(error) {
      if(current(form) && !ctrl.signal.aborted) {
        if(form.dataset.saved) render(error.message)
        else {
          status.textContent=error.message
          status.scrollIntoView({block:'nearest'})
        }
      }
    } finally {
      if(ctrl===pending) pending=null
      form.inert=false
      form.removeAttribute('aria-busy')
    }
  }
  async function addKey(form,signal) {
    const service=$('#cloud-service',form).value
    const input=$('#cloud-key',form)
    const name=$('#cloud-name',form)
    const key=input.value.trim()
    if(!key) throw Error(tr('Введите ключ','Enter an API key'))
    const saved=await api('cloudKey',{service,name:name.value.trim()||name.placeholder,key},signal)
    input.value=''
    form.dataset.saved='true'
    const had=serviceKeys(service).length
    await app.refresh()
    signal.throwIfAborted()
    const first=!draft.models.length || !draft.models.some(m=>m.service===service)
    if(had>=8) throw Error(tr('Ключ сохранён. Чтобы выбрать его, отключите один из восьми ключей этого сервиса.',
      'Key saved. Deselect another key first to stay within the eight-key limit.'))
    draft.keys.add(saved.id)
    const known=options.filter(m=>m.service===service && saved.models.includes(m.id))
    if(!had && first) draft.models.push(...known)
    const count=draft.models.length
    if(!had) draft.models=draft.models.filter(m=>m.service!==service || known.includes(m))
    if(!known.length || draft.models.length!==count) throw Error(tr('Список доступных моделей изменился. Проверьте выбор.',
      'Available models changed. Review your selection.'))
  }
  function connect(form) {
    const first=!profiles().length
    const freeTier=$('#cloud-free',form).checked
    if(!draft.models.length || !$('#cloud-consent',form).checked || (selectedServices().some(p=>p.freeTierRequired) && !freeTier)) return
    if(!first && $('#cloud-key',form).value.trim()) return
    return busy(form,async signal=>{
      if(first) await addKey(form,signal)
      const routes=draft.models.map(m=>({service:m.service,model:m.id,keyIds:serviceKeys(m.service,m.id)}))
      try { await api('cloudConnect',{routes,consent:true,freeTier},signal) }
      finally { await app.refresh() }
      if(current(form) && !signal.aborted) {close();notify(tr('Облако подключено','Cloud connected'))}
    })
  }
  function remove(id) {
    const p=profiles().find(row=>row.id===id)
    if(!p) return
    clear()
    app.confirm(tr('Удалить ключ?','Remove key?'),p.name+' · '+provider(p.service).name+'\n'+
      tr('Ключ удалится с этого ПК. Отозвать его можно у поставщика.','This removes the key from this PC. Revoke it with your provider.'),
      tr('Удалить','Remove'),async()=>{
        await api('apiRemove',{id})
        await app.refresh()
        show()
      })
  }
  return {actions:{'cloud-mode':show,'cloud-remove':remove,
    'cloud-up':(code,btn)=>btn.form.moveModel(code,-1),'cloud-down':(code,btn)=>btn.form.moveModel(code,1),
    'cloud-add-key':(_,btn)=>busy(btn.form,async signal=>{
      await addKey(btn.form,signal)
      if(current(btn.form)) render(tr('Ключ добавлен. Проверьте выбор моделей.','Key added. Review your models.'))
    }),
    'cloud-off':(_,btn)=>busy(btn.form,async signal=>{
      await api('apiDisconnect',{},signal)
      await app.refresh()
      if(current(btn.form)) show()
    })},forms:{'cloud-plan':connect}}
}
