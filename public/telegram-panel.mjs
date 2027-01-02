import { $, api, panel, modal, esc, hint, notify, opt } from './ui.mjs'

const options=[
  ['tasks','Получать задачи в выбранном проекте'],
  ['create','Создавать чаты и новые проекты в папке Free Code, переключаясь на них'],
  ['settings','Показывать и менять активную локальную модель и усилие на ПК'],
  ['screenshots','Запрашивать снимок всех мониторов']
]
const actions={connection:'Привязка',access:'Права',command:'Команда',task:'Задача',chat:'Чат',project:'Проект',
  createChat:'Создание чата',createProject:'Создание проекта',screenshot:'Снимок',effort:'Усилие',model:'Модель'}
const outcomes={started:'начато',confirmed:'подтверждено',completed:'выполнено',blocked:'отклонено или прервано',
  revoked:'отозвано',legacy:'старая версия отключена',changed:'изменены'}

export async function telegramPanel() {
  const status=await api('telegramStatus')
  modal('Telegram',`<h3>Управление с телефона</h3>
    <div id="tg-state"></div>
    <div class="actions"><button type="button" class="secondary" id="tg-stop">Отключить и остановить</button>
    <button type="button" class="primary" id="tg-link">Получить код</button></div>
    <details id="tg-audit"><summary>Журнал действий на ПК</summary><div></div></details>`)
  const box=$('#tg-state'),link=$('#tg-link'),stop=$('#tg-stop')
  let previous,revision
  function draw(info) {
    if (!box.isConnected) return
    const log=JSON.stringify(info.audit)
    if(log!==revision) {
      revision=log
      $('#tg-audit div').innerHTML=info.audit.map(row=>hint(new Date(row.time).toLocaleString()+' · '+
        (actions[row.action]||'Действие')+' · '+(outcomes[row.result]||'—'))).join('') || hint('Действий пока нет.')
    }
    link.hidden=!!info.url
    stop.hidden=!info.url
    const layout=JSON.stringify([info.url,info.device,info.code,info.owner,info.linked,info.access,info.projects,info.error])
    if(layout===previous) {
      if($('#tg-online')) $('#tg-online').textContent=info.online?'● На связи':'○ Нет соединения'
      return
    }
    previous=layout
    if(!info.url) {
      box.innerHTML=(info.error?hint(info.error):'')+
        '<label class="field">HTTPS-адрес сервера бота<input id="tg-url" type="url" value="https://free-code-remote.freecode-kv842.workers.dev"></label>'+
        hint('Один ПК и кнопки бота бесплатны. Mini App и несколько ПК доступны за 100 ⭐ навсегда.')+
        hint('Доверяйте только проверенному серверу. Он видит ваши запросы, названия разрешённого проекта и чатов, нагрузку, переданные ответы и снимки. У бота нет сквозного шифрования.')
      return
    }
    box.innerHTML=hint(info.url)
    if(info.code) {
      box.innerHTML+='<div class="row"><h2 dir="ltr" id="tg-code" tabindex="0">'+esc(info.code)+'</h2><button class="secondary" type="button" id="tg-copy">Скопировать код</button></div>'+
        hint('Отправьте число в личный чат @freecodemanagerbot или вашего собственного бота. Код одноразовый, до '+new Date(info.expires).toLocaleTimeString()+'.')
      const copy=$('#tg-copy')
      copy.onclick=async()=>{
        if(info.expires<=Date.now()) return notify('Код истёк.')
        try {
          await navigator.clipboard.writeText(info.code)
          copy.textContent='Скопировано'
          setTimeout(()=>{copy.textContent='Скопировать код'},1800)
        } catch { notify('Выделите число и нажмите Ctrl+C') }
      }
      return
    }
    box.innerHTML+='<h3>Telegram ID · '+esc(info.owner)+'</h3>'
    if(!info.linked) {
      box.innerHTML+=hint('Сверьте ID с ответом бота. Если число отличается или вы не запрашивали привязку, отключите соединение.')+
        '<button type="button" class="primary" id="tg-confirm">Подтвердить этот ID</button>'
      $('#tg-confirm').onclick=()=>change('telegramConfirm',{owner:info.owner,device:info.device})
      return
    }
    box.innerHTML+='<strong id="tg-online">'+(info.online?'● На связи':'○ Нет соединения')+'</strong>'+
      hint(info.persistent?'Ключ защищён Windows для текущего пользователя.':'Ключ хранится только до закрытия Free Code.')+
      '<label class="field">Проект для телефона<select id="tg-project">'+opt([['','Только статус подключения'],...info.projects.map(p=>[p.id,p.name])],info.access.project)+'</select></label>'+
      '<fieldset id="tg-options"><legend>Права телефона</legend>'+options.map(([key,title])=>
        '<label class="row"><input type="checkbox" id="tg-'+key+'" '+(info.access[key]?'checked':'')+'>'+esc(title)+'</label>').join('')+'</fieldset>'+
      hint('Выбор проекта раскрывает серверу названия проекта и чатов. Запуск программ, изменения, съёмку и отправку ответов нужно подтверждать на ПК. Сохранение прервёт текущую задачу с телефона.')+
      '<button class="primary" type="button" id="tg-save">Сохранить права</button>'
    const project=$('#tg-project')
    project.onchange=()=>{$('#tg-options').disabled=!project.value}
    project.onchange()
    $('#tg-save').onclick=()=>{
      const profile={project:project.value}
      for(const [key] of options) profile[key]=$('#tg-'+key).checked
      change('telegramAccess',{profile,device:info.device,owner:info.owner})
    }
  }
  async function change(op,args) {
    link.disabled=true
    const submit=$('#tg-save')||$('#tg-confirm')
    if(submit) submit.disabled=true
    try {
      draw(await api(op,args))
      if(op==='telegramAccess') notify('Права телефона сохранены')
    } catch(error) { notify(error.message) }
    finally {
      link.disabled=false
      if(submit) submit.disabled=false
    }
  }
  link.onclick=()=>change('telegramPair',{url:$('#tg-url').value.trim()})
  stop.onclick=()=>change('telegramDisconnect')
  panel.onTelegramState=draw
  draw(status)
}
