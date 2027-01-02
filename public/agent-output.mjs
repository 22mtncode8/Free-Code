import { $, api, button, esc, hint } from './ui.mjs'
import { locale } from './i18n.mjs'
const label=(ru,en)=>locale()==='ru'?ru:en

export function windowApproval(args) {
  return '<strong>'+esc(args.path)+'</strong><pre class="info" dir="ltr">'+
    esc([args.interpreter,...args.args].map(s=>JSON.stringify(s)).join(' '))+'\n'+esc(args.cwd)+'\nSHA-256 '+esc(args.sha256)+'</pre>'+
    hint(label('Проверьте код и зависимости. Python получит ваши права в Windows. Free Code проверит появление окна, вы сможете остановить программу над чатом.',
      'Review the code and dependencies first. Python runs with your Windows permissions. Free Code will check for a window. You can stop the program above the message box.'))
}

export function runningWindows(state) {
  const box=$('#python-windows')
  if(!box)return
  const windows=state.pythonWindows||[]
  box.hidden=windows.length===0
  const markup=windows.map(({project,path,windowVerified})=>{
    const title=state.projects.find(p=>p.id===project)?.name
    const name=windowVerified?'Python':label('Запуск Python','Starting Python')
    return '<div><span class="ellipsis" dir="auto">'+esc([name,title,path].filter(Boolean).join(' · '))+'</span>'+
      button('stop-python-window','stop',label('Остановить','Stop'),project,'secondary')+'</div>'
  }).join('')
  if(box.innerHTML!==markup)box.innerHTML=markup
}

export async function windowStatus(state) {
  state.pythonWindows=await api('pythonWindows')
  runningWindows(state)
}

export function animationCard(media,config) {
  if(!media || config.permissions.read!=='allow' || config.mode!=='agent') return ''
  const facts=[media.format.toUpperCase()]
  if(media.width && media.height)facts.push(media.width+'×'+media.height)
  if(media.frames)facts.push(label('Кадры','Frames')+' '+media.frames)
  if(media.durationMs)facts.push((media.durationMs/1000).toLocaleString(locale())+label(' с',' s'))
  return '<div class="results">'+button('preview','play',media.path,media.path)+'</div>'+hint(facts.join(' · '))
}
