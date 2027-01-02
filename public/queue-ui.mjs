import { $, area, ib, icon, button, close, modal, panel, esc, submit, failure } from './ui.mjs'
import { t, locale } from './i18n.mjs'
import { remoteRecipients } from './capabilities.mjs'
import { cloudChatConfig } from './cloud-catalog.mjs'
import { MessageQueue, creationTarget } from './queue.mjs'

export function queueUI({s,tasks,run,interrupt}) {
  const box=$('#message-queue')
  let queue,editing
  // A queued message can outlive a settings change. Never persist models
  // or consent in sessionStorage. Reloaded items always start paused.
  const recipients=new WeakMap()
  const target=item=>remoteRecipients(cloudChatConfig(s.config,s.remote?.cloud,item.chat),!!s.projects.find(p=>p.id===item.project)?.pin)
  const changed=item=>recipients.has(item) && recipients.get(item)!==target(item)
  function remember(chat) {
    for(const item of queue.list(chat))recipients.set(item,target(item))
  }
  function sync() {
    if (!queue) queue=new MessageQueue(sessionStorage,s.chats)
    else queue.prune(s.chats)
  }
  function context(item) {
    const labels=[item.create,s.catalog.find(p=>p.id===item.skill)?.name,...item.files].filter(Boolean)
    return labels.length?'<small>'+icon('clip',13)+'<bdi class="ellipsis">'+esc(labels.join(' · '))+'</bdi></small>':''
  }
  function render() {
    if (!queue) return
    const task=tasks.get(s.id)
    const items=queue.list(s.id).filter(item=>item.id!==task?.queued)
    $('#enqueue').hidden=!task && !items.length
    box.hidden=!items.length
    if (!items.length) { box.replaceChildren(); return }
    const switched=items.some(changed)
    if(switched)queue.paused.add(s.id)
    const paused=queue.paused.has(s.id)
    const scroll=box.querySelector('ol')?.scrollTop || 0
    box.innerHTML='<div class="queue-header">'+icon('chat',15)+'<strong>'+esc(t('Очередь сообщений'))+' · '+items.length+'</strong>'
      +'<span class="spacer"></span>'+(paused?button('queue-resume','play','Продолжить очередь'):ib('queue-pause','pause','Приостановить очередь'))+'</div>'
      +(switched?'<small>'+esc(locale()==='ru'?'Получатель изменился. Проверьте модель перед продолжением.':
        'Recipient changed. Check the model before resuming.')+'</small>':'')
      +'<ol>'+items.map((item,i)=>'<li><span class="queue-number">'+(i+1)+'</span>'
        +'<button type="button" class="queue-text" data-action="queue-edit" data-id="'+esc(item.id)+'" title="'+esc(t('Изменить сообщение'))+'"><bdi class="ellipsis">'+esc(item.text)+'</bdi>'+context(item)+'</button>'
        +ib('queue-edit','compose','Изменить сообщение',item.id)
        +ib('queue-remove','close','Убрать из очереди',item.id)
        +'<button type="button" class="queue-now" data-action="queue-now" data-id="'+esc(item.id)+'" title="'+esc(t(task?'Остановить и отправить':'Отправить сейчас'))+'" aria-label="'+esc(t('Отправить сейчас'))+'">'+icon('up',15)+'<span>'+esc(t('Отправить сейчас'))+'</span></button>'
        +'</li>').join('')+'</ol>'
    $('ol',box).scrollTop=scroll
  }
  function advance(chat) {
    if (tasks.has(chat) || queue.paused.has(chat) || editing?.chat===chat) return
    const item=queue.list(chat)[0]
    if (!item || !s.chats.some(c=>c.id===chat && c.project===item.project)) return
    if(changed(item)) { queue.paused.add(chat); render(); return }
    // Keep the entry in storage until the server confirms the user message.
    // The run function acquires the per-chat lock synchronously.
    run(item.text,item.files,{skill:item.skill,create:creationTarget(item)},item).catch(error=>{
      if(queue.find(chat,item.id)) {queue.paused.add(chat);render()}
      failure(error)
    })
  }
  function enqueue(row,draft) {
    const item=queue.add(row,draft)
    recipients.set(item,target(item))
    render()
    const list=$('ol',box)
    if (list) list.scrollTop=list.scrollHeight
  }
  function accepted(chat,task) {
    if (task.queued) queue.remove(chat,task.queued)
  }
  function finished(chat,task) {
    if (!queue.list(chat).length) return
    if (!task.interrupt && !task.completed || task.interrupt==='pause' ||
       task.queued && queue.find(chat,task.queued)) queue.paused.add(chat)
    advance(chat)
  }
  panel.addEventListener('close',()=>{
    if (!editing) return
    const {chat}=editing
    editing=null
    advance(chat)
  })
  const actions={
    'queue-edit':id=>{
      const item=queue.find(s.id,id)
      if (!item) return
      editing=item
      modal('Изменить сообщение','<form id="edit-queued">'+area('text','Изменить сообщение',item.text,5)
        +'<div class="queued-context">'+context(item)+'</div>'+submit()+'</form>')
      const input=$('textarea',panel)
      input.maxLength=64000
      input.required=true
      input.focus()
    },
    'queue-remove':id=>{queue.remove(s.id,id);render()},
    'queue-now':id=>{
      const item=queue.prioritize(s.id,id)
      if(!item) return
      recipients.set(item,target(item))
      render()
      if (tasks.has(s.id)) return interrupt(s.id,'now')
      advance(s.id)
    },
    'queue-pause':()=>{queue.paused.add(s.id);render()},
    'queue-resume':()=>{remember(s.id);queue.paused.delete(s.id);render();advance(s.id)}
  }
  const forms={
    'edit-queued':(_,data)=>{
      if (!editing) return
      queue.edit(editing.chat,editing.id,data.text)
      render()
      close()
    }
  }
  return {sync,render,enqueue,accepted,finished,actions,forms,hasPending:()=>!!queue?.items.length}
}
