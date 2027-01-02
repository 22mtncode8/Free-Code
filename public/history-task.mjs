import {$,api,esc,modal,close,hint,notify,panel,failure} from './ui.mjs'

const kinds={edit:'Изменён',delete:'Удалён',move:'Перемещён',create:'Создан',same:'Без итоговых изменений'}
const status={changed:'Изменён после задачи',linked:'Связан с изменённым файлом',unavailable:'Нет доступа',
  interleaved:'Изменялся между шагами',separate:'Ручные правки в других строках'}
const steps={done:'Выполнено',failed:'Ошибка',uncertain:'Проверьте результат',started:'Нет отметки о завершении'}
const phases={done:'Завершено',failed:'Завершено с ошибкой',running:'Прервано',paused:'Остановлено',legacy:'Версии из прежнего профиля'}

function diffBody(diff) {
  if(diff.notice) return hint(diff.notice)
  const rows=diff.rows.map(({kind,a,b,text,noNewline})=>
    '<div class="'+(kind==='+'?'plus':kind==='-'?'minus':'')+'"><span>'+esc(a)+'</span><span>'+esc(b)+
    '</span><b>'+kind+'</b><code>'+esc(text)+(noNewline?'<small> · нет переноса строки</small>':'')+'</code></div>')
  return '<p class="history-count">+'+diff.added+' &nbsp; −'+diff.removed+'</p>'+
    (diff.exact?'':hint('Большой блок показан как замена целиком.'))+
    (diff.truncated?hint('Предпросмотр сокращён. Полные версии сохранены в истории.'):
      '')+'<div class="history-diff" dir="ltr" tabindex="0">'+rows.join('')+'</div>'
}

export async function showTaskHistory({chat,seq,confirm,refresh,continueTask}) {
  const task=await api('taskHistory',{chat,seq})
  const conflicts=task.files.filter(row=>!['ready','separate'].includes(row.status))
  const separate=task.files.filter(row=>row.status==='separate')
  const external=task.steps.some(step=>step.kind==='external')
  const unresolved=task.steps.some(step=>step.kind!=='read' && ['started','uncertain'].includes(step.status))
  const files=task.files.map((file,i)=>'<details data-file="'+i+'"><summary><strong dir="auto">'+esc(file.name)+
    '</strong> · '+esc(kinds[file.kind])+(file.status!=='ready'?' · '+esc(status[file.status]):'')+
    '</summary><div class="versions"></div></details>').join('')
  const entries=task.steps.map(step=>'<li><time>'+esc(new Date(step.started).toLocaleTimeString())+
    '</time><code>'+esc(step.tool)+'</code><span>'+esc(steps[step.status])+'</span></li>').join('')
  modal('История задачи',
    '<section class="task-history">'+hint(new Date(task.created).toLocaleString()+' · '+phases[task.status])+
    '<h3>Файлы · '+task.files.length+'</h3>'+
    (task.restored?hint('Уже отменено версий · '+task.restored):'')+
    (conflicts.length?hint('Файлы с конфликтами останутся без изменений. Проверьте их перед продолжением.'):'')+
    (files||hint('В истории этой задачи нет активных версий файлов.'))+
    (entries?'<details class="history-steps"><summary>Журнал шагов · '+task.steps.length+'</summary><ol>'+entries+'</ol></details>':'')+
    (external?hint('Откат версий не отменяет команды терминала, работу других программ и внешние действия.'):'')+
    (unresolved?hint('Для одного или нескольких действий результат неизвестен. Проверьте их вручную. Повтор с теми же параметрами будет заблокирован.'):'')+
    (separate.length?'<label class="row"><input type="checkbox" id="merge-history">Отменить также правки задачи в файлах с отдельными ручными изменениями. Ручные строки останутся.</label>':'')+
    '<div class="actions">'+(task.safeCount || separate.length?'<button type="button" class="secondary" id="undo-history">'+
      (conflicts.length?'Отменить только правки без конфликтов':'Отменить правки задачи')+'</button>':'')+
    (continueTask && !task.restored && !conflicts.length && !separate.length?'<button type="button" class="primary" id="continue-history">Продолжить задачу</button>':'')+
    '</div></section>','history-dialog')
  for(const item of panel.querySelectorAll('[data-file]')) item.ontoggle=async()=>{
    if(!item.open || item.dataset.loaded) return
    const box=$('.versions',item)
    const file=task.files[Number(item.dataset.file)]
    box.textContent='Сравниваю версии…'
    item.dataset.loaded='1'
    try { box.innerHTML=diffBody(await api('taskDiff',{chat,seq:task.seq,path:file.name})) }
    catch(error) {box.textContent=error.message;delete item.dataset.loaded}
  }
  const undo=$('#undo-history',panel)
  const checkbox=$('#merge-history',panel)
  if(checkbox) {
    checkbox.onchange=()=>{undo.disabled=!task.safeCount && !checkbox.checked}
    checkbox.onchange()
  }
  if(undo) undo.onclick=()=>{
    const merge=!!checkbox?.checked
    const names=task.files.filter(row=>row.status==='ready' || (merge && row.status==='separate')).map(row=>row.name)
    confirm('Отменить правки задачи?', 'Будут восстановлены исходные версии, а новые файлы перемещены в корзину Free Code. '+
      'Файлы для отмены · '+names.join(', '),'Отменить правки',async()=>{
      const restored=await api('restoreTask',{chat,seq:task.seq,safeOnly:!!(conflicts.length || separate.length),expected:names,ticket:task.ticket,merge})
      await refresh()
      notify('Восстановлено файлов · '+restored.length)
    })
  }
  const resume=$('#continue-history',panel)
  if(resume) resume.onclick=async()=>{
    close()
    try {await continueTask(task.seq)} catch(error) {failure(error)}
  }
}
