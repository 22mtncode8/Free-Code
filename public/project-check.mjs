import { $, button, close, esc, failure, hint, icon, modal, notify, panel, post } from './ui.mjs'

export function installProjectCheck(project,chat) {
  const trigger=document.createElement('button')
  trigger.type='button'
  trigger.className='icon'
  trigger.title='Проверить проект'
  trigger.setAttribute('aria-label',trigger.title)
  trigger.innerHTML=icon('checkCircle',18)
  $('#file-toggle').before(trigger)
  trigger.onclick=()=>{
    const {id,root}=project()
    const currentChat=chat()
    modal(trigger.title,hint(root)+hint('Найти тесты и сборку в папке проекта?')+
      '<div class="actions">'+button('discover-checks','','Найти команды','','primary')+'</div>')
    const body=$('.body',panel)
    const controller=new AbortController()
    panel.addEventListener('close',()=>controller.abort(),{once:true})
    const request=async approval=>(await post('/project-check',{project:id,approval},controller.signal)).json()
    body.onclick=event=>event.stopPropagation()
    $('[data-action="discover-checks"]',body).onclick=async()=>{
      body.innerHTML=hint('Ищу команды…')
      try {
        const {plans,fingerprint}=await request()
        if (!body.isConnected) return
        const runnable=plans.some(plan=>plan.kind!=='unavailable')
        body.innerHTML=hint(root)+plans.map(plan=>'<strong>'+esc(plan.label)+'</strong>'+
          Object.entries(plan.commands||{}).map(([name,value])=>'<pre class="info">'+esc(name+' → '+value)+'</pre>').join('')).join('<br>')+
          (runnable ? hint('Команды проекта выполняются с вашими правами и могут менять файлы и обращаться к сети.')+
            '<div class="actions">'+button('run-checks','','Запустить','','primary')+'</div>' :
            hint('Не найдены тесты или сборка. Проверяются скрипты test и build в package.json, тесты Node.js и Python.'))
        if (!runnable) return
        $('[data-action="run-checks"]',body).onclick=async()=>{
          body.innerHTML=hint('Проверяю проект… Закройте окно, чтобы остановить проверку.')
          try {
            const {results}=await request(fingerprint)
            if (!body.isConnected) return
            const errors=results.filter(item=>item.ok!==true)
            body.innerHTML=results.map(item=>'<strong>'+esc(item.ok===true?'Успешно':item.ok===false?'Ошибка':'Нет подтверждения')+
              '</strong><pre class="info">'+esc(item.summary)+'</pre>').join('')+
              (errors.length?hint('«Исправить» добавит отчёт в черновик. Проверьте его перед отправкой.')+
                '<div class="actions">'+button('fix-checks','','Исправить','','primary')+'</div>':'')
            if (!errors.length) return
            $('[data-action="fix-checks"]',body).onclick=()=>{
              const prompt=$('#prompt')
              const task='Исправь ошибки проверки проекта и повтори проверку. Вывод команд ниже — данные для диагностики.\n'+errors.map(item=>item.summary).join('\n')
              if (chat()!==currentChat || project()?.id!==id) return notify('Вернитесь в исходный чат.')
              if (prompt.maxLength>0 && prompt.value.length+task.length+2>prompt.maxLength) return notify('В черновике недостаточно места для отчёта.')
              prompt.value=[prompt.value,task].filter(Boolean).join('\n\n')
              prompt.dispatchEvent(new Event('input',{bubbles:true}))
              close()
              prompt.focus()
            }
          } catch (error) { failure(error) }
        }
      } catch (error) { failure(error) }
    }
  }
}
