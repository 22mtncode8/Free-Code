const tg=window.Telegram?.WebApp
tg?.ready()
tg?.expand()
const $=q=>document.querySelector(q)
const form=$('main > form')
const dialog=$('dialog')
const nameInput=$('#create input')
const prompt=$('textarea')
const efforts={low:'Низкое',medium:'Среднее',high:'Высокое',max:'Максимальное'}
let busy=false,polling,creating,nextCheck,source
function render({devices,device,state={},last},background) {
  source={device,session:state.session}
  const pc=devices.find(d=>d.id===device)
  form.hidden=!pc
  if (!pc) return 'Введите в чате бота код из Free Code.'
  $('fieldset').disabled=!pc.online || !state.project
  for(const item of form.querySelectorAll('[data-new]')) item.disabled=!state.access?.create
  for(const key of ['#model','#effort']) $(key).disabled=!state.access?.settings
  $('#shot').disabled=!state.access?.screenshots
  prompt.disabled=form.querySelector('button.send').disabled=!state.access?.tasks
  if(dialog.open && (!pc.online || dialog.dataset.device!==device || dialog.dataset.project!==state.project)) dialog.close()
  $('#status').textContent=pc.online?'На связи':'Нет соединения'
  $('#status').classList.toggle('offline',!pc.online)
  if ($('article').textContent!==(last||'')) $('article').textContent=last||''
  for (const key of ['cpu','ram']) {
    const node=$('#'+key)
    const value=pc.online?state?.[key]:null
    node.textContent=Number.isFinite(value)?Math.round(value)+'%':'—'
    node.nextElementSibling.value=value||0
  }
  for (const select of form.querySelectorAll('select')) {
    const key=select.id
    let list=key==='device'?devices:state?.[key+'s']||[]
    if(key==='chat') list=list.filter(chat=>chat.project===state.project)
    if(key==='effort') list=list.map(id=>({id,name:efforts[id]||id}))
    const selected=key==='device'?device:state?.[key]
    const signature=JSON.stringify([list,selected])
    if(background && (select===document.activeElement || select.dataset.signature===signature)) continue
    select.dataset.signature=signature
    select.replaceChildren(new Option('Выбрать…','',false,true))
    select.options[0].disabled=true
    for (const item of list) {
      const id=item.id??item
      select.add(new Option(item.name??item,id,false,String(id)===String(selected)))
    }
  }
  return pc.online && !state.project?'Выберите проект и права телефона в Free Code на ПК.':''
}
async function request(action='status',value='',background=false) {
  if (busy) return
  if(background && polling) return
  polling?.abort()
  const controller=new AbortController()
  if(background) polling=controller
  else {
    busy=true
    $('main').inert=true
    $('#notice').textContent='Обновляю…'
  }
  const timer=setTimeout(()=>controller.abort('timeout'),15000)
  try {
    const response=await fetch('/mini',{method:'POST',headers:{'Content-Type':'application/json'},
      redirect:'error',body:JSON.stringify({initData:tg?.initData,action,value,...source,requestId:crypto.randomUUID(),created:Date.now()}),signal:controller.signal})
    const data=await response.json()
    if (!response.ok || data.error) throw Error(data.error||'Проверьте доступ в боте.')
    if(controller.signal.aborted) return
    const note=render(data,background)
    if (action==='task') prompt.value=''
    if(!background || note) $('#notice').textContent=note || (['task','screenshot'].includes(action)?'Подтвердите отправку на ПК.':'')
    if(action==='createProject'||action==='createChat') {
      dialog.close()
      creating={device:data.device,chat:data.state?.chat,until:Date.now()+90000}
      $('#notice').textContent='Создаю…'
    } else if(creating) {
      if(action!=='status' || creating.device!==data.device || creating.chat!==data.state?.chat || !data.state?.chat || Date.now()>creating.until) {
        creating=null
        if(background) $('#notice').textContent=note
      } else $('#notice').textContent='Создаю…'
    }
  } catch (error) {
    if(dialog.open && !background) {
      nameInput.setCustomValidity(error.message||'Нет ответа от сервера')
      nameInput.reportValidity()
    } else if(!background) $('#notice').textContent=error.message||'Нет ответа от сервера'
    else if(!controller.signal.aborted || controller.signal.reason==='timeout') {
      $('#status').textContent='Связь потеряна'
      $('#status').classList.add('offline')
      $('fieldset').disabled=true
    }
  } finally {
    clearTimeout(timer)
    if(background) polling=null
    else {
      busy=false
      $('main').inert=false
      $('#create button.send').disabled=false
    }
    if(!controller.signal.aborted || controller.signal.reason==='timeout') {
      clearTimeout(nextCheck)
      nextCheck=setTimeout(()=>{if(!document.hidden) request('status','',true)},creating?3000:15000)
    }
  }
}
for(const button of form.querySelectorAll('[data-new]')) button.onclick=()=>{
  dialog.dataset.action=button.dataset.new
  dialog.dataset.device=$('#device').value
  dialog.dataset.project=$('#project').value
  $('#createTitle').textContent=button.dataset.new==='createChat'?'Новый чат':'Новый проект'
  nameInput.value=''
  nameInput.setCustomValidity('')
  dialog.showModal()
  nameInput.focus()
}
nameInput.oninput=()=>nameInput.setCustomValidity('')
$('#cancel').onclick=()=>dialog.close()
$('#create').onsubmit=event=>{
  event.preventDefault()
  const name=nameInput.value.trim()
  if(!name) {
    nameInput.setCustomValidity('Введите название')
    return nameInput.reportValidity()
  }
  const {action,project}=dialog.dataset
  $('#create button.send').disabled=true
  request(action,action==='createProject'?name:JSON.stringify({name,project}))
}
form.onchange=({target})=>{if(target.matches('select')) request(target.id,target.value)}
form.onsubmit=e=>{e.preventDefault();if(prompt.value.trim()) request('task',prompt.value.trim())}
$('#refresh').onclick=()=>request()
$('#shot').onclick=()=>request('screenshot')
request()
document.addEventListener('visibilitychange',()=>{if(!document.hidden) request('status','',true)})
