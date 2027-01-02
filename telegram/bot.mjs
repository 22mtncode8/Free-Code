const menus=new Map()
const efforts={low:'Низкое',medium:'Среднее',high:'Высокое',max:'Максимальное'}
const labels={device:'Компьютер',project:'Папка',chat:'Чат',model:'Модель',effort:'Усилие'}
const button=(text,callback_data)=>({text,callback_data})
const clip=value=>String(value).slice(0,48)

export async function handleBot({message,callback_query:query},{call,act,user,url,cache=menus}) {
  const text=message?.text?.trim()||''
  const data=query?.data||'status'
  if (query) await call('answerCallbackQuery',{callback_query_id:query.id}).catch(()=>{})
  if (text==='/paysupport') return call('sendMessage',{chat_id:user,text:'По вопросам оплаты обратитесь к владельцу бота через описание профиля. Укажите номер операции Telegram Stars.'})
  const [action,index,page]=data.split(':')
  let info=await act('status')
  const source={device:info.device,session:info.state?.session}
  const submit=(action,value)=>act(action,value,source)
  const rows=[]
  const options=key=>{
    if(key==='device') return info.devices
    const list=info.state?.[key+'s']||[]
    if(key==='chat') return list.filter(chat=>chat.project===info.state.project)
    if(key==='effort') return list.map(id=>({id,name:efforts[id]||id}))
    return list
  }
  let notice=''
  const command=/^\/(project|chat)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text)
  let naming=cache.get(user)?.naming
  const active=info.devices.find(d=>d.id===info.device)
  const namingRequest=action==='createProject'||action==='createChat'||command
  const replyToName=naming && text && !text.startsWith('/')
  if (!namingRequest && !replyToName) naming=null
  try {
    if(query && action!=='status') {
      const current=cache.get(user)
      if(!current || current.id!==query.message?.message_id || current.device!==info.device ||
        current.session!==source.session || !(current.until>Date.now())) throw Error('Обновите меню через /start.')
    }
    if(namingRequest || replyToName) {
      if(!active?.online) throw Error('Компьютер отключён.')
      if(namingRequest) {
        const kind=command?(command[1].toLowerCase()==='chat'?'createChat':'createProject'):action
        naming={kind,...source,project:info.state?.project,until:Date.now()+300000}
      }
      if(naming.until<=Date.now() || naming.device!==info.device || naming.session!==source.session || naming.kind==='createChat' && (!naming.project || naming.project!==info.state?.project)) {
        naming=null
        throw Error('Нажмите кнопку создания заново. ПК, проект или срок ввода изменились.')
      }
      const name=(command?command[2]||'':text).trim()
      if (name) {
        if(name.length>100 || /[\x00-\x1f]/.test(name)) throw Error('Введите название в одну строку до 100 символов.')
        const value=naming.kind==='createChat'?JSON.stringify({name,project:naming.project}):name
        info=await submit(naming.kind,value)
        naming=null
        notice='Отправлено. Через несколько секунд нажмите «Обновить».'
      }
    } else if (/^(?:пришли|покажи|сделай|отправь) (?:мне )?(?:скриншот(?: экрана| рабочего стола)?|снимок экрана)[.!]?$/iu.test(text) && info.device) {
      info=await submit('screenshot')
      notice='Подтвердите снимок и отправку на ПК.'
    } else if (text && !text.startsWith('/') && info.device) {
      info=await submit('task',text)
      notice='Задача отправлена.'
    } else if (action==='screenshot') {
      info=await submit('screenshot')
      notice='Подтвердите снимок и отправку на ПК.'
    } else if (Object.hasOwn(labels,action) && index) {
      const menu=cache.get(user)
      const item=menu?.choices.get(data)
      if (item && menu.device===info.device) info=await submit(action,item)
      else notice='Выберите вариант заново.'
    }
  } catch (error) {
    notice=error.message
  }
  const choices=new Map()
  const pc=info.devices.find(d=>d.id===info.device)
  const state=info.state||{}
  const lines=['Free Code · '+(pc?pc.name:'Подключение')]
  if (pc) {
    lines.push(pc.online?'🟢 На связи · CPU '+(state.cpu??'—')+'% · RAM '+(state.ram??'—')+'%':'⚪ Нет соединения')
    for (const key of ['project','chat','model','effort']) {
      const value=options(key).find(v=>(v.id??v)===state[key])
      lines.push(labels[key]+' · '+(value?.name||value||'—'))
    }
    if (info.last) lines.push(String(info.last).slice(-800))
    if(!naming) lines.push(state.access?.tasks?'Напишите задачу сообщением.':'Подтвердите ID и выберите права телефона на ПК.')
  }
  if(!naming) lines.push('Для привязки отправьте число с экрана Free Code.')
  if (notice) lines.push(notice)
  if (naming) {
    lines.push(naming.kind==='createChat'?'Введите название чата в выбранном проекте.':'Введите название нового проекта.')
    rows.push([button('Отмена','status')])
  } else if (Object.hasOwn(labels,action) && !index) {
    const list=options(action)
    const start=Number(page||0)*8
    const token=crypto.randomUUID().slice(0,8)
    list.slice(start,start+8).forEach((item,i)=>{
      const key=action+':'+token+i
      choices.set(key,item.id??item)
      rows.push([button(clip(item.name??item),key)])
    })
    if(state.access?.create && (action==='project' || action==='chat')) rows.push([action==='project'?button('＋ Проект','createProject'):button('＋ Чат','createChat')])
    const nav=[]
    if(start>0) nav.push(button('←',action+'::'+(start/8-1)))
    if(start+8<list.length) nav.push(button('→',action+'::'+(start/8+1)))
    if(nav.length) rows.push(nav)
    rows.push([button('К панели','status')])
  } else {
    if(pc) {
      rows.push([button('Компьютеры','device'),button('↻ Обновить','status')])
      if(pc.online && state.project) {
        rows.push([button('Папка','project'),button('Чат','chat')])
        if(state.access?.create) rows.push([button('＋ Проект','createProject'),button('＋ Чат','createChat')])
        if(state.access?.settings) rows.push([button('Модель','model'),button('Усилие','effort')])
        if(state.access?.screenshots) rows.push([button('Снимок экрана','screenshot')])
      }
    }
    if(info.premium && url) rows.push([{text:'Открыть Mini App',web_app:{url}}])
    if(!info.premium) rows.push([button('Mini App и несколько ПК · 100 ⭐ навсегда','buy')])
  }
  const args={chat_id:user,text:lines.join('\n'),reply_markup:{inline_keyboard:rows}}
  let id=cache.get(user)?.id||query?.message?.message_id
  if(id) {
    try {await call('editMessageText',{...args,message_id:id})}
    catch(error) {
      if (/message to edit not found|message can.t be edited/i.test(error.message)) id=null
      else if (!/message is not modified/i.test(error.message)) throw error
    }
  }
  if(!id) id=(await call('sendMessage',args)).message_id
  cache.set(user,{id,choices,device:info.device,session:state.session,until:Date.now()+300000,naming})
}
