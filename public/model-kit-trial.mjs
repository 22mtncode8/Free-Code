import { $, esc, stream, icon } from './ui.mjs'
import { locale } from './i18n.mjs'

const tr=(ru,en)=>locale()==='ru'?ru:en
const names=()=>({verify:'SHA-256',ru:tr('Русский язык','Russian'),code:tr('Написание кода','Coding'),
  fix:tr('Исправление ошибки','Bug fix'),tool:tr('Чтение файла','File read'),vision:tr('Зрение','Vision')})
const reason=id=>({answer:tr('ответ не совпал','answer mismatch'),inference:tr('ошибка запуска','inference error'),
  limit:tr('лимит ответа','reply limit')})[id]||''

export function trialLabel(report,reason) {
  if (report) return report.passed?tr('Тест пройден','Test passed'):tr('Тест не пройден','Test failed')
  return reason||tr('Кандидат · без теста','Candidate · untested')
}
const details=report=>'<details><summary>'+esc(trialLabel(report))+' · '+report.checks.filter(row=>row.passed).length+
  ' / '+report.checks.length+' · '+(report.ms/1000).toFixed(1)+tr(' с',' s')+'</summary>'+
  report.checks.map(row=>'<p>'+esc([row.passed?'✓':'×',row.model,names()[row.id],reason(row.reason),
    row.cards?row.cards+' GPU':row.device?.toUpperCase(),(row.ms/1000).toFixed(1)+tr(' с',' s')].filter(Boolean).join(' · '))+'</p>').join('')+'</details>'

export function trialPanel(form,data,selection,canRun,start) {
  const panel=$('#model-trial',form)
  const {analysis,code,vision}=selection
  const model=data.models.find(m=>m.id===analysis)
  if (model.standalone || !model.projector) {
    panel.replaceChildren()
    return
  }
  const key=['quick','balanced','max'].find(k=>{
    const p=data.presets[k]
    return p.analysis===analysis && p.code===code && p.vision===vision
  })
  const report=data.trials?.[key]
  const needed=!vision || model.download || model.visionDownload || code && data.models.find(m=>m.id===code)?.download
  const message=!vision?tr('Для полной проверки включите распознавание изображений.','Enable vision for the full check.'):
    needed?tr('Проверка станет доступна после загрузки языковых моделей и модуля зрения.','Download the language models and vision projector before testing.'):
    tr('Тест использует локальные примеры. Загрузки, отправки файлов и смены назначений нет.','Uses local examples. No downloads, uploads or reassignment.')
  const candidate=key && key!=='quick' && !report?.passed
  const note=candidate?tr('Пока тест не пройден, этот комплект устанавливается только вручную. ','Until it passes, this kit is available for manual installation only. '):''
  panel.innerHTML=(report?details(report):'')+'<span>'+esc(note+message)+'</span>'+
    (needed?'':'<div class="line wrap"><button type="button" class="secondary">'+icon('checkCircle',16)+
      esc(tr('Проверить комплект','Test kit'))+'</button><small role="status"></small></div>')
  const button=$('button',panel)
  if (!button) return
  button.disabled=!canRun
  button.onclick=()=>start(form,selection)
}

export async function runKitTrial(form,selection,folderId,ctrl) {
  const area=$('#model-trial',form)
  const status=$('small',area)
  const button=$('button',area)
  const controls=[...form.querySelectorAll('fieldset:not(:disabled),button[type=submit]:not(:disabled)')]
  const previous=button.onclick
  const label=button.innerHTML
  for (const control of controls) control.disabled=true
  button.textContent=tr('Остановить','Stop')
  button.onclick=()=>ctrl.abort()
  let report
  try {
    status.textContent=tr('Проверяю…','Checking…')
    await stream('checkModelKit',{selection,folderId,confirm:true},event=>{
      if (event.type==='kitCheck' && event.started) status.textContent=event.model+' · '+names()[event.id]
      if (event.type==='kitResult') report=event.result
    },ctrl.signal)
    if (!report) throw Error(tr('Проверка не завершена.','Incomplete test.'))
    area.querySelector('details')?.remove()
    area.insertAdjacentHTML('afterbegin',details(report))
    status.textContent=tr('Рекомендации обновятся при открытии вкладки.','Reopen the tab to refresh suggestions.')
    return report
  } catch (error) {
    status.textContent=ctrl.signal.aborted?tr('Остановлено','Stopped'):error.message
  } finally {
    for (const control of controls) control.disabled=false
    button.onclick=previous
    button.innerHTML=label
  }
}
