import { $, api, stream, panel, esc, button, field, hint, fmtSize, ib } from './ui.mjs'
import { t } from './i18n.mjs'
import { dialogSignal } from './studio-dialog.mjs'

const action=(name,label,primary=false)=>'<button type="button" class="'+(primary?'primary':'secondary')+
  '" data-studio="'+name+'">'+esc(t(label))+'</button>'
const numeric=(name,label,value='',attrs='')=>field(name,label,value,'','type="number" '+attrs)
const output=(path,suffix)=>field('output','Имя нового файла',path.replace(/\.[^./]+$/,'')+suffix)
const status='<div class="studio-status" role="status"></div>'
const control=(root,name)=>$('[name="'+name+'"]',root)
const click=(root,name)=>$('[data-studio="'+name+'"]',root)

export function enhancePreview(project,path,blob,refresh) {
  const type=blob.type.split('/')[0]
  const setup=/\.py$/i.test(path)?pythonPanel:/\.(?:png|jpe?g|webp)$/i.test(path)?imagePanel:
    ['audio','video'].includes(type)?mediaPanel:null
  if(!setup)return
  const root=document.createElement('section')
  root.className='studio'
  panel.classList.add('studio-panel')
  const preview=$('.preview',panel)
  preview.after(root)
  const signal=dialogSignal(panel,root)
  const call=(action,args={})=>api('studio',{action,project,input:path,...args},signal)
  const message=text=>{
    const target=$('.studio-status',root)
    target.textContent=text
    if(text && text!=='…')target.scrollIntoView({block:'nearest'})
  }
  const saved=result=>{
    if(!root.isConnected || signal.aborted)return
    $('.studio-status',root).innerHTML=button('preview','file',result.path,result.path,'secondary')+
      '<small>'+esc(fmtSize(result.bytes))+'</small>'
    refresh().catch(error=>message(error.message))
  }
  async function run(task){
    if(root.hasAttribute('aria-busy'))return
    message('…')
    root.setAttribute('aria-busy','true')
    const controls=root.querySelectorAll('input,button:not([data-studio=stop])')
    for(const element of controls)element.inert=true
    try {await task()}
    catch(error) {
      if(!signal.aborted){
        message(error.message)
        if(/ffmpeg|ffprobe|unknown encoder|decoder not found/i.test(error.message)){
          $('.studio-status',root).insertAdjacentHTML('beforeend',button('settings','settings','Настройки','','secondary'))
        }
      }
    } finally {
      for(const element of controls)element.inert=false
      root.removeAttribute('aria-busy')
    }
  }
  setup({project,path,preview,blob,root,call,signal,message,run,saved})
}

function imagePanel({path,preview,root,call,message,run,saved}){
  const pair=document.createElement('div')
  pair.className='studio-compare'
  pair.innerHTML='<figure><div class="studio-crop"><span hidden></span></div><figcaption></figcaption></figure>'+
    '<figure hidden><img alt="'+esc(t('Предпросмотр'))+'"><figcaption></figcaption></figure>'
  preview.replaceWith(pair)
  const crop=$('.studio-crop',pair),box=$('span',crop),after=$('figure:last-child',pair)
  crop.prepend(preview)
  preview.draggable=false
  const format=(w,h)=>w+' × '+h+' px'
  const dimensions=()=>{$('figcaption',pair).textContent=t('Оригинал')+' · '+format(preview.naturalWidth,preview.naturalHeight)}
  preview.onload=dimensions
  if(preview.complete)dimensions()
  root.innerHTML=hint('Выделите область мышью или введите размеры в пикселях.')+
    '<div class="studio-grid">'+numeric('x','X',0,'min="0"')+numeric('y','Y',0,'min="0"')+
    numeric('width','Ширина','','min="1"')+numeric('height','Высота','','min="1"')+'</div>'+
    '<div class="studio-grid">'+numeric('resizeWidth','Новая ширина','','min="1" max="8192"')+
    numeric('resizeHeight','Новая высота','','min="1" max="8192"')+
    '<label class="studio-check"><input type="checkbox" name="removeBackground">'+esc(t('Убрать фон'))+'</label>'+
    numeric('tolerance','Допуск',36,'min="0" max="160" disabled')+'</div>'+
    '<label class="studio-check"><input type="checkbox" name="enhance">'+esc(t('Увеличить назначенной моделью'))+'</label>'+
    output(path,'-edit.png')+'<div class="actions">'+action('reset','Отменить правку')+action('render','Предпросмотр')+
    action('save','Сохранить',true)+'</div>'+status
  const input=name=>control(root,name)
  const save=click(root,'save')
  let ticket,anchor
  save.disabled=true
  function values(){
    const args={removeBackground:input('removeBackground').checked,enhance:input('enhance').checked}
    for(const name of ['x','y','width','height','resizeWidth','resizeHeight','tolerance']){
      if(input(name).value!=='')args[name]=input(name).valueAsNumber
    }
    return args
  }
  function invalidate(){
    ticket=null
    save.disabled=true
    after.hidden=true
    $('img',after).removeAttribute('src')
    message('')
    const {x=0,y=0,width,height,removeBackground}=values()
    input('tolerance').disabled=!removeBackground
    const w=preview.naturalWidth,h=preview.naturalHeight
    box.hidden=!(w && h && (x || y || width || height))
    if(box.hidden)return
    box.style.left=x/w*100+'%'
    box.style.top=y/h*100+'%'
    box.style.width=(width || w-x)/w*100+'%'
    box.style.height=(height || h-y)/h*100+'%'
  }
  root.oninput=event=>{if(event.target.name!=='output')invalidate()}
  const point=event=>{
    const rect=preview.getBoundingClientRect()
    const axis=(v,limit)=>Math.max(0,Math.min(limit-1,Math.floor(v*limit)))
    return {x:axis((event.clientX-rect.left)/rect.width,preview.naturalWidth),
      y:axis((event.clientY-rect.top)/rect.height,preview.naturalHeight)}
  }
  crop.onpointerdown=event=>{
    if(event.button!==0 || !preview.naturalWidth || root.hasAttribute('aria-busy'))return
    const start=point(event)
    invalidate()
    anchor=start
    crop.setPointerCapture(event.pointerId)
  }
  crop.onpointermove=event=>{
    if(!anchor || !crop.hasPointerCapture(event.pointerId))return
    const {x,y}=point(event)
    input('x').value=Math.min(x,anchor.x)
    input('y').value=Math.min(y,anchor.y)
    input('width').value=Math.abs(x-anchor.x)+1
    input('height').value=Math.abs(y-anchor.y)+1
    invalidate()
  }
  crop.onlostpointercapture=()=>{anchor=null}
  click(root,'reset').onclick=()=>{
    for(const el of root.querySelectorAll('input:not([name=output])')){
      el.value=el.defaultValue
      el.checked=el.defaultChecked
    }
    invalidate()
  }
  click(root,'render').onclick=()=>run(async()=>{
    const args=values()
    const result=await call('imagePreview',args)
    if(JSON.stringify(values())!==JSON.stringify(args)){invalidate();return}
    ticket=result.ticket
    $('img',after).src='data:image/png;base64,'+result.data
    $('figcaption',after).textContent=t('Предпросмотр')+' · '+format(result.width,result.height)
    after.hidden=false
    save.disabled=false
    message(result.method.includes('enhance')?t('Увеличено моделью'):result.method==='edge'?t('Однотонный фон по краям'):result.method==='model'?t('Модель'):'')
  })
  save.onclick=()=>run(async()=>{
    save.disabled=true
    saved(await call('imageSave',{ticket,output:input('output').value}))
  })
}

function mediaPanel({path,root,preview,call,message,run,saved}){
  const video=preview.tagName==='VIDEO'
  root.innerHTML='<div class="studio-row">'+numeric('start','Начало, с',0,'step="0.01" min="0"')+
    action('from','↓')+numeric('end','Конец, с','','step="0.01" min="0"')+action('to','↓')+action('play','Фрагмент')+'</div>'+
    output(path,video?'-clip.mp4':'-clip.wav')+
    '<div class="actions">'+action('clip','Сохранить',true)+'</div>'+status
  const start=control(root,'start'),end=control(root,'end')
  const seconds=n=>Math.round(n*100)/100
  const ready=()=>{
    if(!end.value && Number.isFinite(preview.duration))end.value=seconds(Math.min(preview.duration,600))
  }
  const unsupported=()=>{
    message(t('Браузер не поддерживает кодек. Укажите границы и сохраните фрагмент через FFmpeg.'))
    for(const name of ['play','from','to'])click(root,name).disabled=true
  }
  preview.onloadedmetadata=ready
  preview.onerror=unsupported
  if(preview.error)unsupported()
  else ready()
  for(const [name,target] of [['from',start],['to',end]]){
    const button=click(root,name)
    button.title=button.ariaLabel=target.parentElement.textContent+' · '+t('Текущее время')
    button.onclick=()=>{target.value=seconds(preview.currentTime)}
  }
  const range=()=>{
    const a=start.valueAsNumber,b=end.valueAsNumber
    if(!(a>=0 && b>a && b-a<=600))throw Error(t('Укажите фрагмент длительностью до 600 секунд.'))
    return {start:a,end:b}
  }
  let frame
  const watch=()=>{
    if(!root.isConnected || preview.paused)return
    if(preview.currentTime>=end.valueAsNumber){preview.pause();return}
    frame=requestAnimationFrame(watch)
  }
  preview.onpause=()=>cancelAnimationFrame(frame)
  click(root,'play').onclick=()=>run(async()=>{
    cancelAnimationFrame(frame)
    preview.currentTime=range().start
    await preview.play()
    watch()
    message('')
  })
  click(root,'clip').onclick=()=>run(async()=>{
    preview.pause()
    saved(await call('trim',{...range(),output:control(root,'output').value}))
  })
}

function pythonPanel({project,blob,root,call,signal,run,message}){
  root.innerHTML='<div class="path">'+field('interpreter','Python','','python.exe','list="studio-interpreters"')+
    ib('pick','folder','Выбрать','exe:interpreter')+'</div><datalist id="studio-interpreters"></datalist>'+
    '<div class="studio-row">'+field('cwd','Рабочая папка','.')+numeric('timeout','Лимит, с',60,'min="1" max="600"')+'</div>'+
    field('args','Аргументы JSON','[]','["--name", "Free Code"]')+
    '<pre class="studio-command" hidden></pre>'+
    hint('Скрипт получит права вашей учётной записи. Виртуальное окружение изолирует зависимости, но не защищает компьютер.')+
    '<div class="actions">'+action('check','Проверить запуск')+action('launch','Запустить',true)+action('stop','Остановить')+'</div>'+
    '<pre class="studio-log" role="log" hidden></pre>'+status
  const input=name=>control(root,name)
  const command=$('.studio-command',root),log=$('.studio-log',root)
  const start=click(root,'launch'),stop=click(root,'stop'),review=click(root,'check')
  let ticket
  stop.hidden=true
  start.disabled=true
  root.oninput=()=>{
    command.hidden=true
    start.disabled=true
    ticket=null
  }
  $('[data-action=pick]',root).addEventListener('click',()=>root.oninput())
  call('pythonOptions').then(({interpreters})=>{
    $('#studio-interpreters',root).innerHTML=interpreters.map(file=>'<option value="'+esc(file)+'"></option>').join('')
    if(!input('interpreter').value)input('interpreter').value=interpreters[0]||''
  }).catch(error=>{
    if(signal.aborted)return
    message(error.message)
    if(error.message.includes('Терминал'))$('.studio-status',root).insertAdjacentHTML('beforeend',
      button('plugin','plus','Установить','terminal','secondary'))
  })
  review.onclick=()=>run(async()=>{
    root.oninput()
    const plan=await call('pythonPlan',{interpreter:input('interpreter').value,cwd:input('cwd').value,
      timeout:input('timeout').valueAsNumber,args:JSON.parse(input('args').value || '[]')})
    const bytes=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())
    const sha=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
    if(plan.sha!==sha)throw Error(t('Файл изменился. Откройте его заново.'))
    ticket=plan.ticket
    command.textContent=JSON.stringify([plan.interpreter,...plan.args])+'\n'+t('Рабочая папка')+' · '+plan.cwd+
      '\n'+t('Лимит, с')+' · '+plan.timeout+'\nSHA-256 · '+plan.sha
    command.hidden=false
    start.disabled=false
    start.scrollIntoView({block:'nearest'})
    message('')
  })
  stop.onclick=()=>call('pythonStop',{ticket}).catch(error=>message(error.message))
  start.onclick=()=>run(async()=>{
    start.disabled=review.disabled=true
    stop.disabled=true
    stop.hidden=false
    log.textContent=''
    log.hidden=false
    try {
      await stream('studioPython',{project,ticket},event=>{
        if(event.type==='starting')stop.disabled=false
        else if(event.type==='exit'){
          const reason={timeout:'Время истекло',cancel:'Остановлено',permission:'Нет разрешения на запуск программ'}
          message((reason[event.reason]?t(reason[event.reason])+' · ':'')+t('Код завершения')+' '+(event.code??'—'))
        } else if(['stdout','stderr'].includes(event.type)){
          const span=document.createElement('span')
          span.className=event.type
          span.textContent=event.text
          log.append(span)
          log.scrollTop=log.scrollHeight
        }
      },signal)
    } finally {stop.hidden=true;review.disabled=false;ticket=null}
  })
}
