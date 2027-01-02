import { $, $$, api, panel, modal, field, hint, esc } from './ui.mjs'
import { t } from './i18n.mjs'
import { dialogSignal } from './studio-dialog.mjs'

const label=(key,value)=>'<span>'+esc(t(key))+' <b>'+esc(value)+'</b></span>'
const mark=value=>value===true?'✓':value===false?'×':'—'
const control=(key,title,style='secondary')=>'<button type="button" class="'+style+'" data-visit="'+key+'">'+esc(t(title))+'</button>'

function render(root,report){
  const snapshots=report.snapshots||[]
  root.innerHTML=(report.history?hint(report.rejected?'Сохранена предыдущая версия':'Завершено'):'')+
    (report.problems||[]).map(hint).join('')+
    '<div class="visitor-pick">'+snapshots.map(row=>control(row.width,row.width+' px')).join('')+'</div>'+
    '<div class="visitor-view"></div>'+
    '<details class="visitor-notes" '+(report.ok===true?'':'open')+'><summary>'+esc(t('Подробности'))+'</summary>'+hint(report.summary)+'</details>'
  const view=$('.visitor-view',root)
  const buttons=$$('[data-visit]',root)
  const select=width=>{
    const row=report.widths.find(row=>row.width===width)
    const shot=snapshots.find(pair=>pair.width===width)
    if(!row?.visitor || !shot)return
    for(const button of buttons)button.setAttribute('aria-pressed',String(Number(button.dataset.visit)===width))
    const {focused,clicked,changed,keyboardTarget,animations,reduced}=row.visitor
    const picture=(text,image)=>'<figure><figcaption>'+esc(t(text))+'</figcaption>'+
      '<button class="visitor-zoom" type="button" aria-pressed="false"><img alt="'+esc(t(text))+
      '" width="'+width+'" height="800" src="data:image/jpeg;base64,'+esc(image)+'"></button></figure>'
    view.innerHTML='<div class="visitor-facts">'+[
      label('Tab',mark(focused)),label('Клик',mark(clicked)),label('Отклик',mark(clicked?changed:null)),
      label('Слабый контраст',row.contrastChecked?row.lowContrast+' / '+row.contrastChecked:'—'),
      label('Анимации',animations),label('prefers-reduced-motion',reduced),label('JavaScript',report.errors.length?'×':'✓')
    ].join('')+'</div>'+
      (keyboardTarget===false?hint('Элемент недоступен через Tab.'):'' )+
      (!clicked?hint('Подходящая кнопка не найдена.'):!changed?hint('После клика изменения не обнаружены.'):'' )+
      '<div class="visitor-shots">'+picture(report.history?'До правки':'До клика',shot.before)+
      picture(report.history?'После правки':'После клика',shot.after)+'</div>'
    for(const button of $$('.visitor-zoom',view))button.onclick=()=>{
      const zoomed=button.getAttribute('aria-pressed')==='true'
      for(const other of $$('.visitor-zoom',view))other.setAttribute('aria-pressed',String(other===button && !zoomed))
      button.scrollIntoView({block:'nearest'})
    }
  }
  for(const button of buttons)button.onclick=()=>select(Number(button.dataset.visit))
  if(snapshots.length)select(snapshots[0].width)
}

export function visitorDialog(project,path,comparison){
  modal('Как посетитель','<section class="visitor"><strong>'+esc(path)+'</strong>'+
    hint('В отдельном браузере проверим Tab, клик, контраст и анимации. Снимки останутся на этом ПК.')+
    field('visit-label','Текст кнопки','',t('Автоматически'),'maxlength="100"')+
    '<div class="actions">'+control('history','Сравнить версии')+control('run','Запустить','primary')+'</div>'+
    '<div class="visitor-output" role="status"></div></section>','big')
  const root=$('.visitor',panel),output=$('.visitor-output',root)
  const signal=dialogSignal(panel,root)
  const buttons=$$('[data-visit]',root)
  for(const button of buttons)button.onclick=async()=>{
    for(const el of buttons)el.disabled=true
    output.textContent=t('Проверяю результат')+'…'
    try {
      const report=await api('visitorCheck',{project,path,approved:true,history:button.dataset.visit==='history',comparison,
        label:$('[name=visit-label]',root).value},signal)
      render(output,report)
      output.scrollIntoView({block:'nearest'})
    } catch(error) {
      if(!signal.aborted)output.textContent=error.message
    } finally {for(const el of buttons)el.disabled=false}
  }
  if(comparison)$('[data-visit=history]',root).click()
}
