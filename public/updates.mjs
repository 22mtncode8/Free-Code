import { $, api, stream, modal, panel, close, button, esc, hint, icon, failure } from './ui.mjs'
import { t } from './i18n.mjs'

const notes = entries => entries?.length ? entries.map(entry=>
  '<article class="release-note"><h3>v'+esc(entry.version)+' · '+esc(entry.title)+'</h3><ul>'
  +entry.changes.map(text=>'<li>'+esc(text)+'</li>').join('')+'</ul></article>').join('')
  : hint('Пока нет описания изменений.')

export function updateUI({s,busy}) {
  let checking=false, installing=false, announced=false, progress='', installError=''
  const view=()=>$('#update-view')

  function render() {
    const state=s.updates
    $('#composer').inert=installing || !!state?.installing
    const trigger=$('#app-update')
    const version=state?.available?.version || state?.currentVersion
    const label=installing || state?.installing ? 'Загрузка обновления…' : state?.available ? 'Обновить Free Code' : 'Обновления'
    trigger.classList.toggle('has-update',!!state?.available)
    trigger.innerHTML=icon(state?.available?'download':'refresh',18)+'<span>'+esc(t(label))+'</span>'
      +(version?'<small>v'+esc(version)+'</small>':'')
    const body=view()
    if (body) {
      const expanded=body.querySelector('details')?.open
      const focus=body.contains(document.activeElement)?document.activeElement.dataset.action:null
      const offset=body.querySelector('pre')?.scrollTop
      body.innerHTML=contents()
      const details=body.querySelector('details')
      if (expanded && details) {
        details.open=true
        details.querySelector('pre').scrollTop=offset || 0
      }
      if (focus) body.querySelector('[data-action="'+focus+'"]')?.focus({preventScroll:true})
    }
  }
  function contents() {
    const state=s.updates
    if (!state) return hint('Проверка ещё не выполнялась.')
    const available=state.available
    let content='<p class="update-version">'+esc(t('Установлена версия'))+' <b>v'+esc(state.currentVersion)+'</b></p>'
    if (state.source && state.checkedAt) content+=hint(t('Последняя проверка')+' · '+state.source+' · '+new Date(state.checkedAt).toLocaleString())
    if (available) {
      content+='<section class="update-offer"><h3>'+esc(t('Доступна версия'))+' '+esc(available.version)+'</h3>'
        +(available.notes?'<details><summary>'+esc(t('Просмотреть изменения'))+'</summary><pre class="release-description">'+esc(available.notes)+'</pre></details>':'')
      if (state.canInstall) {
        content+=hint('После установки Free Code перезапустится. Чаты, настройки и модели сохранятся.')
          +button('install-update','download','Обновить и перезапустить','','primary')
      } else {
        content+=hint('Закройте Free Code. Для ZIP или исходников распакуйте новый выпуск в отдельную папку. Для установленной копии запустите установщик.')
          +'<a class="update-download" href="'+esc(available.url)+'" target="_blank" rel="noopener noreferrer">'+esc(t('Скачать новую версию'))+'</a>'
      }
      content+='</section>'
    } else if (!state.error && state.checkedAt) content+=hint('Установлена актуальная версия.')
    else if (!state.error) content+=hint('Проверка ещё не выполнялась.')
    if (state.error) content+='<p class="update-error" role="status">'+esc(t('Не удалось проверить обновления. Попробуйте позже.'))+'</p>'
    if (installError) content+='<p class="update-error" role="alert">'+esc(installError)+'</p>'
    if (installing || state.installing) {
      content+='<p class="update-progress" role="status"><span class="spinner"></span>'+esc(progress || t('Загрузка обновления…'))+'</p>'
    } else content+='<div class="actions">'+button('check-updates','refresh',checking?'Проверяем обновления…':state.error?'Проверить снова':'Проверить обновления','','secondary')+'</div>'
    content+='<section class="update-history"><h3>'+esc(t('История изменений'))+'</h3>'+notes(state.history)+'</section>'
    return content
  }
  function disabled() {
    const install=$('[data-action=install-update]',panel)
    if (install) install.disabled=checking || installing || !!s.updates?.installing
    const check=$('[data-action=check-updates]',panel)
    if (check) check.disabled=checking
  }
  function paint() {render();disabled()}
  async function check(force=false) {
    if (checking || installing || s.updates?.installing) return
    checking=true
    if (force) installError=''
    paint()
    try {s.updates=await api('checkUpdates',{force})}
    catch {if (s.updates) s.updates={...s.updates,error:true}}
    finally {checking=false;paint()}
  }
  async function open() {
    s.updates=await api('updateState')
    render()
    modal('Обновления','<div id="update-view">'+contents()+'</div>','updates-dialog')
    disabled()
  }
  async function install() {
    if (checking || installing || s.updates?.installing) return
    if (busy()) {
      installError=t('Сначала завершите задачи, отправьте сообщения из очереди и сохраните черновики.')
      paint()
      return
    }
    installing=true
    installError=''
    progress=''
    paint()
    let launched=false
    try {
      await stream('installUpdate',{},event=>{
        if (event.type==='updateProgress') {
          progress=event.phase==='verify'?t('Проверка SHA-256…'):
            t('Загрузка обновления…')+(Number.isFinite(event.percent)?' '+Math.max(0,Math.min(100,event.percent))+'%':'')
          paint()
        }
        if (event.type==='update') {
          s.updates=event.result
          launched=event.result.launched===true
          progress=t('Установщик запущен. Free Code перезапустится после обновления.')
          paint()
        }
      })
      if (launched) setTimeout(()=>window.close(),300)
    } catch (error) {
      if (!launched) installError=error.message || t('Обновление не установлено. Попробуйте ещё раз.')
    } finally {
      if (!launched) {
        installing=false
        if (s.updates) s.updates={...s.updates,installing:false}
      }
      paint()
    }
  }
  function maybeWhatsNew() {
    if (announced || !s.updates?.whatsNew?.length || panel.open || $('#approval').open || busy()) return
    announced=true
    modal('Что нового', '<div id="whats-new">'+notes(s.updates.whatsNew)+'</div><div class="actions">'
      +button('update-history','','История изменений','','secondary')+button('close','','Понятно','','primary')+'</div>','updates-dialog')
    // Acknowledge only after the release notes are actually visible.
    api('dismissWhatsNew').then(state=>{s.updates=state;paint()}).catch(failure)
  }
  function start() {
    paint()
    maybeWhatsNew()
    check().catch(failure)
    panel.addEventListener('close',()=>setTimeout(maybeWhatsNew,0))
    $('#approval').addEventListener('close',()=>setTimeout(maybeWhatsNew,0))
    setInterval(()=>{maybeWhatsNew();check().catch(failure)},60*60*1000)
    window.addEventListener('focus',()=>{maybeWhatsNew();check().catch(failure)})
  }
  return {render:paint,start,maybeWhatsNew,actions:{
    updates:open,'update-history':async()=>{close();await open()},
    'check-updates':()=>check(true),'install-update':install
  }}
}
