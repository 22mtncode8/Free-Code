import { $, button, esc, icon, modal, opt } from './ui.mjs'
import { t, locale } from './i18n.mjs'
import { taskModes } from './choices.mjs'
import { cloudInUse, continuousAllowed, localOnlyNotice } from './capabilities.mjs'

const label=key=>esc(t(key))
export const durations=[['60','До 1 часа'],['120','До 2 часов']]
export const continuousNotice=()=>locale()==='ru'?localOnlyNotice:'Continuous mode is only available for local models.'
export const modesFor=config=>taskModes.filter(([id])=>id!=='continuous'||config.mode==='agent' && continuousAllowed(config))
const stages={
  planning:'Уточняю задачу и составляю план',working:'Выполняю этап плана',review:'Проверка результата',
  testing:'Запускаю тесты',repairing:'Исправляю ошибки по результатам тестов',
  completed:'Завершено',stopped:'Остановлено',timeout:'Время истекло',blocked:'Ожидает продолжения',
  stalled:'Ожидает продолжения',failed:'Ожидает продолжения'
}
const testStates={
  running:'Запускаю тесты',failed:'Тесты не пройдены',passed:'Тесты пройдены',
  missing:'Тесты проекта не найдены',blocked:'Автоматическая проверка прервана',changed:'Проверки проекта изменились'
}

function testProgress(tests,live) {
  if (!tests || !Object.hasOwn(testStates,tests.status)) return ''
  const {runs,fixes,passed,total}=tests
  const counted=Number.isSafeInteger(total) && total>0 && Number.isSafeInteger(passed) && passed>=0 && passed<=total
  let status=tests.status
  if (status==='running' && !live) status='blocked'
  if (status==='passed' && (!(runs>0) || tests.verified===false || tests.failures>0 || (counted && passed!==total))) status='blocked'
  const symbol=status==='running'?'repeat':status==='passed'?'checkCircle':status==='missing'?'terminal':'danger'
  return '<div class="plan-tests"><div class="test-state">'+icon(symbol,16)+'<strong>'+label(testStates[status])+'</strong>'
    +(counted && (status==='passed' || status==='failed')?'<span>'+label('Пройдено')+' · <bdi dir="ltr">'+esc(passed)+' / '+esc(total)+'</bdi></span>':'')+'</div>'
    +(tests.label?'<div dir="auto" class="test-label">'+esc(tests.label)+'</div>':'')
    +'<div class="test-counts"><span>'+label('Запусков тестов')+' · '+esc(runs)+'</span>'
    +'<span>'+label('Исправлений')+' · '+esc(fixes)+'</span></div></div>'
}

// Live elapsed time comes from the same clock as the server deadline. Saved
// plans display the last checkpoint, even if the chat is reopened days later.
export function planElapsed(state,live=false) {
  const ms=live?Math.min(state.deadline,Date.now())-state.startedAt:state.elapsedMs
  if (!Number.isFinite(ms)) return ''
  const seconds=Math.floor(Math.max(ms,0)/1000)
  return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':')
}

export function planProgress(state,live=false) {
  if (!state) return ''
  const {tasks,phase,index,actions,reviews,deadline,minutes}=state
  const stage=!live && ['testing','repairing'].includes(phase)?stages.stalled:stages[phase]
  const items=tasks.map(({status,title,summary,check},i)=>
    '<li class="'+(status==='done'?'done':i===index?'current':'next')+'">'
    +(status==='done'?icon('checkCircle',17):'<bdi>'+(i+1)+'</bdi>')
    +'<div><strong dir="auto">'+esc(title)+'</strong><small dir="auto">'+esc(summary||check)+'</small></div></li>').join('')
  const time=live?new Date(deadline).toLocaleTimeString(locale(),{hour:'2-digit',minute:'2-digit'}):''
  const elapsed=planElapsed(state,live)
  const proof=phase==='completed' && (state.fileVerified || state.terminalCommands)
    ? '<div class="plan-proof">'+(state.fileVerified?'<span>'+icon('checkCircle',15)+label('Файл перечитан после записи')+'</span>':'')
      +'<span>'+icon('terminal',15)+label('Команд в терминале')+' · '+esc(state.terminalCommands)+'</span>'
      +(state.arithmetic?'<span>'+label('Расчёт по формуле без запуска кода')+' · <code dir="ltr">'+esc(state.arithmetic.example)+'</code></span>':'')+'</div>':''
  return '<details class="plan-progress"'+(live?' open':'')+'><summary>'+icon('repeat',17)
    +'<strong>'+label(stage||'План работы')+'</strong><bdi>'+(tasks.length?esc(index)+' / '+tasks.length:'')+'</bdi></summary>'
    +(state.brief?'<p dir="auto">'+esc(state.brief)+'</p>':'')+(items?'<ol>'+items+'</ol>':'')
    +(!proof && state.arithmetic?'<p><code dir="ltr">'+esc(state.arithmetic.example)+'</code></p>':'')
    +'<div class="plan-facts"><span>'+label('Действия')+' · '+esc(actions)+'</span><span>'+label('Проверки модели')+' · '+esc(reviews)
    +'</span>'+(elapsed?'<span>'+label('Время работы')+' · <time class="plan-elapsed" dir="ltr">'+elapsed+'</time></span>':'')
    +'<span>'+label(minutes===120?'До 2 часов':'До 1 часа')+(time?' · '+esc(time):'')+'</span></div></details>'
    +testProgress(state.tests,live)+proof
}

export function timeDialog(config,resume=false) {
  if(cloudInUse(config)) return modal('Непрерывный','<p>'+esc(continuousNotice())+'</p>'+button('close','','Закрыть','','secondary'))
  modal(resume?'Продолжить работу?':'Непрерывный',
    '<form id="time-limit" data-resume="'+resume+'"><p class="hint">'+label(resume?
      'Начнётся новый сеанс с сохранённого этапа. Уже выполненные действия могут потребовать повторной проверки.':
      taskModes.find(([id])=>id==='continuous')[3])+'</p>'+
    '<label class="field">'+label('Время работы')+'<select name="minutes">'+opt(durations,String(config.continuousMinutes))+'</select></label>'
    +'<p class="hint">'+label('Работа завершится раньше, если задача решена. Разрешения проекта сохраняются.')+'</p>'
    +'<div class="actions">'+button('close','','Отмена','','secondary')
    +'<button class="primary" type="submit">'+label(resume?'Продолжить по плану':'Применить')+'</button></div></form>')
  $('#time-limit select').focus()
}
