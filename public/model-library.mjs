import { $, api, stream, modal, panel, icon, ib, button, opt, esc, hint, notify, fmtSize } from './ui.mjs'
import { t } from './i18n.mjs'
import { setupLabel, transferMeter } from './installer.mjs'
import { modelNav } from './model-nav.mjs'
import { deviceLabel, roles } from './model-setup.mjs'
import { tierNames, pluginAllowed } from './capabilities.mjs'
import { spaceShortfall, tooLargeForRAM } from './model-sizes.mjs'

const label=key=>esc(t(key))
const task={code:'Программирование',analysis:'Разговор и анализ',image:'Создание изображений'}
const roleName=id=>t(roles.find(row=>row[0]===id)?.[1]||task[id])
const symbol=m=>({code:'code',analysis:'chat',image:'image'})[m.role]
const size=n=>esc(fmtSize(n,false,true))

const types=[['all','Все модели'],...Object.entries(tierNames),['image',task.image]]
const lowMemory=(m,data,vision=false)=>m.role!=='image' && tooLargeForRAM(m.bytes+(vision?m.vision:0),data.ram)

function card(m,data) {
  const active=!!m.roles.length
  const badges=[m.capability && t(tierNames[m.capability]),m.device?.toUpperCase(),
    !active && t(task[m.role]),m.visionReady && t('Распознавание изображений')].filter(Boolean)
  const state=m.present && !m.ready?t('Не полностью'):active?m.roles.map(roleName).join(' · '):''
  const short=spaceShortfall(m.remaining,data.free)
  const warning=short?t('Нужно освободить')+' '+fmtSize(short,false,true):
    !m.ready && lowMemory(m,data)?t('Для этой модели может не хватить памяти'):''
  let controls=''
  if (active) controls+=button('disconnect-local','','Отключить',m.id,'quiet')
  else if (m.ready) controls+=button('connect-local','check','Подключить',m.id,'secondary')
  if (active && m.ready && m.role!=='image') controls+=ib('connect-local','settings','Назначить для',m.id)
  if (m.id!=='starter' && (!m.ready || (m.vision && !m.visionReady))) {
    const title=m.ready?'Скачать распознавание изображений':m.present?'Продолжить загрузку':'Скачать'
    controls+=m.ready?ib('download-local','eye',title,m.id):button('download-local','download',title,m.id,'secondary')
  }
  if (m.present && !active) controls+=ib('delete-local','trash','Удалить',m.id)
  return '<li class="weight-row" data-local="'+esc(m.id)+'">'
    +'<div class="weight-kind">'+icon(symbol(m),19)+'</div><div class="weight-info">'
    +'<strong dir="auto">'+esc(m.name)+'</strong><small>'+esc(badges.join(' · '))+'</small>'
    +(state?'<small class="weight-state">'+icon(active && m.ready?'checkCircle':'danger',14)+esc(state)+'</small>':'')
    +(warning?'<small class="weight-warning">'+icon('danger',14)+esc(warning)+'</small>':'')+'</div>'
    +'<bdi>'+size(m.present?m.stored:m.bytes)+'</bdi><div class="weight-controls">'+controls+'</div></li>'
}

export function modelLibrary(app) {
  let data,controller
  const {s}=app
  const find=id=>data.models.find(row=>row.id===id)

  function list() {
    const installed=data.models.filter(m=>m.present || m.roles.length).sort((a,b)=>b.roles.length-a.roles.length)
    const other=data.models.filter(m=>!m.present && !m.roles.length)
    const order=['top','medium','basic',undefined]
    const priority=m=>spaceShortfall(m.remaining,data.free)?2:lowMemory(m,data)?1:0
    other.sort((a,b)=>priority(a)-priority(b) || order.indexOf(a.capability)-order.indexOf(b.capability) || a.bytes-b.bytes)
    const used=installed.reduce((n,m)=>n+m.stored,0)
    const custom=[['default',s.config.model],...roles.slice(1).map(([id])=>[id,s.config.routing[id]])]
      .filter(([id,m])=>m && m.provider!=='remote' && (m.model||m.gguf) && !installed.some(row=>row.roles.includes(id)))
    const files=custom.map(([role,profile])=>'<p class="hint">'+esc(roleName(role))+' · '+esc(profile.model||profile.gguf)+'</p>').join('')
    const query='<label class="weight-search">'+icon('search',17)+'<input type="search" id="weight-search" autocomplete="off" placeholder="'+label('Поиск по названию')+'" aria-label="'+label('Поиск по названию')+'"></label>'
    modal('Модели',modelNav('library')+'<section id="model-library">'
      +'<div class="weight-head"><h3>'+label('Загруженные модели')+'</h3>'+ib('library','refresh','Обновить список')+'</div>'
      +'<div class="weight-sizes"><span>'+label('На диске')+' · '+size(used)+'</span><span>'+label('Свободно на диске')+' · '+size(data.free)+'</span></div>'
      +(installed.length?'<ul class="weight-rows">'+installed.map(m=>card(m,data)).join('')+'</ul>':hint('Здесь появятся модели, скачанные через Free Code.'))
      +(files?'<div class="external-models">'+files+hint('Внешние файлы и серверы управляются через раздел «Своя модель».')+'</div>':'')
      +'<div class="weight-head"><h3>'+label('Каталог моделей')+'</h3>'+query+'</div>'
      +'<div class="weight-filters"><select id="weight-tier" aria-label="'+label('Каталог моделей')+'">'+opt(types,'all')+'</select>'
      +'<label><input id="weight-fit" type="checkbox">'+label('Только те, что поместятся на диск')+'</label></div>'
      +'<div id="weight-catalog" aria-live="polite"></div>'
      +'</section>','wide')
    const search=$('#weight-search'),tier=$('#weight-tier'),fit=$('#weight-fit')
    function filter() {
      const q=search.value.toLowerCase().trim()
      const matches=other.filter(m=>{
        if (tier.value!=='all' && tier.value!==(m.capability || m.role)) return false
        if (fit.checked && spaceShortfall(m.remaining,data.free)) return false
        return [m.name,m.capability && t(tierNames[m.capability]),t(task[m.role]),m.device]
          .filter(Boolean).join(' ').toLowerCase().includes(q)
      })
      $('#weight-catalog').innerHTML=matches.length?'<ul class="weight-rows">'+matches.map(m=>card(m,data)).join('')+'</ul>':hint('Ничего не найдено')
    }
    search.oninput=filter
    tier.onchange=fit.onchange=filter
    filter()
  }
  async function show() {
    modal('Модели',modelNav('library')+'<div class="machine-loading line"><span class="spinner"></span>'+label('Подготовка…')+'</div>','wide')
    const loading=$('.machine-loading',panel)
    try {
      const result=await api('library')
      if (!loading.isConnected || !panel.open) return
      data=result
      list()
    } catch (error) {
      if (loading.isConnected) loading.innerHTML=hint(error.message)+button('library','refresh','Повторить запрос','','secondary')
    }
  }

  function setup(id,connect) {
    const m=find(id)
    const image=m.role==='image'
    const main=s.config.model
    const hasLocal=main.provider!=='remote' && !!(main.model || main.gguf)
    const options=roles.filter(([key])=>key==='default'||hasLocal && (key!=='vision'||m.visionReady))
    const preferred=m.roles[0] || (m.role==='code' && hasLocal?'code':'default')
    const select=connect && !image && options.length>1 ? '<label class="field">'+label('Назначить для')
      +'<select name="role">'+opt(options,preferred)+'</select></label>':''
    const withVision=connect || m.ready || (!spaceShortfall(m.remaining+m.visionRemaining,data.free) && !lowMemory(m,data,true))
    const vision=m.vision && (connect?m.visionReady:!m.visionReady)
      ?'<label class="vision-option"><input name="vision" type="checkbox"'+(withVision?' checked':'')+'>'+label('Распознавание изображений')
        +(!connect?' <small>+ '+size(m.visionRemaining)+'</small>':'')+'</label>':''
    modal(connect?'Подключить':'Скачать модель','<form id="weight-form" data-id="'+esc(id)+'" data-connect="'+connect+'">'
      +'<div class="weight-name">'+icon(symbol(m),20)+'<strong>'+esc(m.name)+'</strong></div>'
      +'<p class="hint">'+label(task[m.role])+(m.device?' · '+esc(m.device.toUpperCase()):'')
      +(m.parts>1?' · '+label('Части')+' · '+m.parts:'')+'</p>'+select+vision
      +'<div id="weight-preview" role="status"></div><div class="actions">'+button('library','','Отмена','','secondary')
      +'<button type="submit" class="primary">'+icon(connect?'check':'download',16)+label(connect?'Подключить':'Скачать')+'</button></div></form>','','library')
    const form=$('#weight-form')
    const {role,vision:visual}=form.elements
    form.onchange=()=>{
      if (visual) {
        visual.disabled=!!(m.ready && !connect) || role?.value==='vision'
        if (visual.disabled) visual.checked=true
      }
      const bytes=m.remaining+(visual?.checked?m.visionRemaining:0)
      const short=spaceShortfall(bytes,data.free)
      const exceeds=lowMemory(m,data,visual?.checked)
      const limited=connect && image && !pluginAllowed(main,'image')
      $('#weight-preview').innerHTML=(!connect?hint(t('Скачать')+' · '+fmtSize(bytes,false,true)+'\n'+t('Свободно на диске')+' · '+fmtSize(data.free)):'')
        +(connect && !image && (!role || role.value==='default')?hint('Основная модель заменит текущий комплект. Скачанные файлы сохранятся.'):'')
        +(limited?hint('Для изображений нужна средняя или топовая модель'):'')
        +(!connect && short?hint(t('Нужно освободить')+' '+fmtSize(short,false,true)):'')
        +(exceeds?hint('Для этой модели может не хватить памяти'):'')
      $('button[type=submit]',form).disabled=limited || (connect?exceeds:!!short)
    }
    form.onchange()
  }

  async function run(form) {
    if (controller) throw Error(t('Загрузка уже запущена'))
    const {id}=form.dataset
    const connect=form.dataset.connect==='true'
    const params={id,role:form.elements.role?.value||'default',vision:!!form.elements.vision?.checked}
    const ctrl=controller=new AbortController()
    const meter=transferMeter()
    modal(connect?'Подключаюсь…':'Скачать модель','<section class="package-progress" id="weight-progress"><strong>'+esc(find(id).name)+'</strong>'
      +'<progress max="100" aria-label="'+label('Подготовка…')+'"></progress><small role="status"></small><small class="speed"></small>'
      +'<div class="actions">'+button('cancel-weight','stop','Отмена','','secondary')+'</div></section>')
    const box=$('#weight-progress')
    let result
    try {
      await stream(connect?'activateLocal':'downloadLocal',params,event=>{
        if (event.type==='library') result=event.result
        if (event.type!=='setup' || !box.isConnected) return
        const progress=$('progress',box)
        $('small',box).textContent=setupLabel(event)
        $('.speed',box).textContent=meter(event)||''
        if (Number.isFinite(event.percent)) progress.value=event.percent
        else progress.removeAttribute('value')
      },ctrl.signal)
      if (!result) throw Error(t('Установка не завершена'))
      await app.refresh()
      if (panel.open && box.isConnected) await show()
      notify(t(connect?'Модель подключена':'Модель скачана')+(result.device?' · '+deviceLabel(result):''))
    } catch (e) {
      if (panel.open && box.isConnected) await show()
      if (!ctrl.signal.aborted) throw e
      notify('Установка отменена')
    } finally { if(controller===ctrl) controller=null }
  }

  function confirm(id,disconnect) {
    const m=find(id)
    const title=disconnect?'Отключить модель?':'Удалить модель?'
    const message=disconnect?'Файлы останутся на диске. Модель перестанет использоваться в чате.':'Веса модели и незавершённые загрузки будут удалены с этого компьютера.'
    const note=m.roles.includes('default')?' '+t('Вместе с основной моделью отключатся дополнительные назначения.'):''
    app.confirm(title,m.name+' · '+fmtSize(m.stored)+'\n'+t(message)+note,disconnect?'Отключить':'Удалить',async()=>{
      await api(disconnect?'disconnectLocal':'removeLocal',{id,confirm:true})
      await app.refresh()
      await show()
      notify(disconnect?'Модель отключена':'Модель удалена')
    })
  }
  panel.addEventListener('close',()=>controller?.abort())
  return {actions:{library:show,'download-local':id=>setup(id,false),'connect-local':id=>setup(id,true),
    'disconnect-local':id=>confirm(id,true),'delete-local':id=>confirm(id,false),'cancel-weight':()=>controller?.abort()},
    forms:{'weight-form':run}}
}
