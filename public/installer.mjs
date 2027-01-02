import { $, panel, close, api, stream, esc, button, icon, notify, fmtSize } from './ui.mjs'
import { t, locale, catalogText } from './i18n.mjs'

const phases={checking:'Проверяю',download:'Скачиваю',verify:'Проверка',extract:'Распаковываю',test:'Проверяю запуск'}
const externalSites=new Set(['https://unity.com/download','https://create.roblox.com/docs/studio/setup','https://www.google.com/chrome/'])
const sharedRuntime={animation:'video',video:'animation',layout:'web',web:'layout'}

export const setupLabel=event=>t(phases[event.phase] || 'Подготовка…')+' · '+event.component

// Each file has its own starting offset, especially after a resumed download.
export function transferMeter() {
  let first
  return (event,now=performance.now())=>{
    const {component,phase,bytes,loaded}=event
    if (phase!=='download' || !Number.isFinite(loaded) || !bytes || loaded>=bytes) {
      first=undefined
      return ''
    }
    if (!first || first.component!==component || first.bytes!==bytes || loaded<first.loaded) {
      first={component,bytes,loaded,now}
      return ''
    }
    const elapsed=(now-first.now)/1000
    if (elapsed<2 || loaded<=first.loaded) return ''
    const rate=(loaded-first.loaded)/elapsed
    const seconds=Math.ceil((bytes-loaded)/rate)
    const unit=(amount,name,digits=0)=>new Intl.NumberFormat(locale(),{
      style:'unit',unit:name,maximumFractionDigits:digits
    }).format(amount)
    const speed=rate<100000?unit(rate/1000,'kilobyte-per-second',1):unit(rate/1e6,'megabyte-per-second',1)
    const time=seconds>=3600?unit(seconds/3600,'hour',1):seconds>=60?unit(Math.ceil(seconds/60),'minute'):unit(seconds,'second')
    return speed+' · '+t('До конца файла')+' ≈ '+time
  }
}

function size(bytes) {
  return new Intl.NumberFormat(locale(),{style:'unit',unit:'megabyte',maximumFractionDigits:0}).format(Math.ceil(bytes/1e6))
}

export function requirement(s,id) {
  const plan=s.plans?.[id]
  if (!plan?.component) return ''
  const saved=s.components?.[id]
  const paths=s.config?.paths
  const image=id==='image' && paths
  const changed=id==='speech' && saved?.language && saved.language!==locale() ||
    image && (saved?.backend==='native' && (paths.sdEngine==='webui' || (!saved.engine && paths.imageDevice==='auto') ||
      (saved.quality||'fast')!==paths.imageQuality ||
      (saved.requestedDevice||'auto')!==paths.imageDevice) || paths.sdEngine==='native' && saved?.backend!=='native')
  const shared=s.components?.[sharedRuntime[id]]
  const component=changed ? null : saved || shared
  if ((s.installed.includes(id) || shared) && component) {
    if (component.launcher && s.config?.permissions?.launch!=='deny') {
      const label=component.launcher==='hub'?'Unity Hub':t('Открыть установщик')+' · '+component.installer
      return button('launch-package','play',label,id,'package-link quiet')
    }
    if (externalSites.has(component.external)) {
      return '<a class="package-link" href="'+esc(component.external)+'" target="_blank" rel="noopener noreferrer">'+icon('download',14)+esc(t('Скачать')+' '+component.component)+'</a>'
    }
    const device=component.device && !component.component?.includes(component.device.toUpperCase())?' · '+component.device.toUpperCase():''
    return '<span class="package-note">'+icon('check',14)+esc(component.component+device)+'</span>'
  }
  const bytes=s.starter && !component && !(id==='image' && s.config?.paths?.sdEngine==='webui')
    ? plan.sizes?.[paths?.imageQuality]?.[paths?.imageDevice] ?? plan.byLanguage?.[locale()] ?? plan.bytes : 0
  if (!bytes) return ''
  const title=image && paths.imageQuality==='photo'?'Stable Diffusion · Realistic Vision':plan.component
  return '<span class="package-note">'+icon('download',14)+esc(title+' · '+t('до')+' '+size(bytes))+'</span>'
}

export function recovery(s,tool) {
  const id=tool?.split('.')[0]
  if (!s.installed.includes(id)) return ''
  if (tool==='unity.open' || tool==='roblox.open') {
    if (s.components?.[id]?.external) return requirement(s,id)
  } else if (!/^(image\.generate|animation\.render|speech\.say|video\.\w+|review\.git|web\.open|layout\.check)$/.test(tool)) return ''
  return button('install','refresh','Проверить и восстановить',id)
}

// Keep a single progress view alive while the user moves between chat and catalog.
export function installer(app) {
  const {s}=app
  let controller
  async function start(id,cpuFallback=false) {
    if (controller) throw Error(t('Дождитесь окончания загрузки'))
    const ctrl=controller=new AbortController()
    $('#notice')?.setAttribute('hidden','')
    const box=document.createElement('section')
    box.className='package-progress'
    const title=catalogText(id,s.catalog.find(item=>item.id===id)?.name)
    box.innerHTML='<div class="row"><strong>'+esc(title)+'</strong><span class="last" dir="ltr"></span>'
      +button('cancel-plugin','stop','Отмена','','secondary')+'</div><progress max="100" aria-label="'+esc(title)+'"></progress>'
      +'<small role="status">'+esc(t('Подготовка…'))+'</small><small class="speed" hidden></small>'
    const measure=transferMeter()
    const buttons=new Map()
    const mount=()=>{
      const anchor=panel.open ? $('.body',panel) : $('#composer')
      if (anchor && anchor.previousElementSibling!==box) anchor.before(box)
      for (const action of document.querySelectorAll('[data-action="install"],[data-action="install-continue"],[data-action="cpu-continue"]')) {
        if (action.disabled) continue
        buttons.set(action,action.innerHTML)
        action.disabled=true
        if (action.dataset.id===id || action.closest('[data-install-plugin]')?.dataset.installPlugin===id) {
          action.innerHTML='<span class="spinner"></span>'+esc(t('Подготовка…'))
        }
      }
    }
    // Filtering the catalog or switching chats recreates the action buttons.
    // Ignore text changes from the progress indicator itself.
    const observer=new MutationObserver(records=>{
      if (records.some(record=>!box.contains(record.target))) mount()
    })
    observer.observe(panel,{attributes:true,attributeFilter:['open'],childList:true,subtree:true})
    observer.observe($('#thread'),{childList:true,subtree:true})
    mount()
    let completed=false
    try {
      await stream('install',{id,locale:locale(),cpuFallback:cpuFallback===true},event=>{
        if (event.type==='setup') {
          const label=setupLabel(event)
          const speed=$('.speed',box)
          speed.textContent=measure(event)
          speed.hidden=!speed.textContent
          const track=$('progress',box)
          if (Number.isFinite(event.percent)) track.value=event.percent
          else track.removeAttribute('value')
          const ratio=event.bytes ? fmtSize(event.loaded)+' / '+fmtSize(event.bytes)+'  ' : ''
          $('.last',box).textContent=Number.isFinite(event.percent) ? ratio+event.percent+'%' : ''
          if ($('small',box).textContent!==label) $('small',box).textContent=label
        }
        if (event.type==='installed') {
          s.installed=event.installed
          s.components=event.components
          s.config.paths=event.paths
          completed=true
        }
      },ctrl.signal)
      if (!completed) throw Error(t('Установка не завершена'))
      app.renderShell()
      if (id==='telegram') {
        close()
        const chat=await api('telegramGuide',{project:app.project().id})
        await app.refresh()
        await app.select(chat.id??chat)
      }
      return true
    } catch (error) {
      // An interrupted stream can race the final commit, so reconcile with the server.
      await app.refresh().catch(()=>{})
      if (ctrl.signal.aborted) {
        notify('Установка отменена')
        return false
      }
      const [message,...info]=error.message.split(' · ')
      throw Error([t(message),...info].join(' · '))
    } finally {
      controller=null
      observer.disconnect()
      for (const [action,previous] of buttons) {
        action.disabled=false
        action.innerHTML=previous
      }
      box.remove()
    }
  }
  return {start,cancel:()=>controller?.abort()}
}
