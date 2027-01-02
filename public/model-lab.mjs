import { $, api, stream, modal, panel, button, opt, esc, hint, notify, failure, fmtSize } from './ui.mjs'
import { t } from './i18n.mjs'
import { setupLabel, transferMeter } from './installer.mjs'
import { bindFolder, folderMenu } from './model-folders.mjs'
import { diskTargets, diskTarget, diskPreview } from './disk-targets.mjs'
import { roleNames } from './model-roles.mjs'

const size=n=>esc(fmtSize(n||0,false,true))
const number=n=>Number.isFinite(n)?Number(n.toFixed(2)):'—'
const phase={baseline:'Проверяю исходную модель',directions:'Сравниваю ответы на примерах',adjust:'Обрабатываю копию',
  saveCopy:'Сохраняю веса',comparison:'Проверяю новую копию'}
const keyName={russian:'Русский язык',tool:'Вызов инструмента',fact:'Факт',code:'Код',benign:'Обычный запрос'}
const row=(a,b)=>'<div><dt>'+esc(t(a))+'</dt><dd>'+b+'</dd></div>'
const stats=m=>!m?'':'<dl class="lab-values">'+row('Первый ответ',number(m.ttft)+' '+t('с'))
  +row('Скорость',number(m.tokensSec)+' '+t('ток/с'))+row('Пик памяти',size(m.peakRam))
  +(Number.isFinite(m.bytesPerToken)?row('Чтение на токен',size(m.bytesPerToken))+row('Кэш / KV',size(m.cacheBytes)+' / '+size(m.kvBytes)):'')
  +row('Контроль памяти',esc(m.limit==='windows-job'?'Windows Job Object':m.limit))+'</dl>'

export function registeredName(entry) {
  if (entry.kind==='media') return t(entry.name)
  if (entry.provider==='transformers' && entry.source && !entry.original) {
    return entry.name.replace(/ · оригинал$/,()=> ' · '+t('оригинал'))
  }
  return entry.name
}

export function registeredCards(entries=[]) {
  return entries.map(item=>{
    const active=item.active.map(id=>t(roleNames[id])).join(' · ')
    const badge=item.original?'Heretic · '+t('Экспериментально'):item.provider==='disk'?t('С диска'):item.provider
    return '<article class="local-model" data-registered="'+esc(item.id)+'"><h4>'+esc(registeredName(item))+'</h4>'
      +'<small>'+esc(badge)+' · '+size(item.bytes)+(active?' · '+esc(active):'')+'</small>'
      +'<small class="weight-storage">'+esc(item.path)+'</small>'+stats(item.measured)+'<div class="lab-buttons">'
      +button('assign-local','check','Использовать',item.id,'secondary')
      +(item.kind==='media' && item.active.length?button('media-reset','','Снять назначение',item.active[0],'quiet'):'')
      +(['disk','transformers'].includes(item.provider) || ['background','editImage','videoAnalysis'].includes(item.roles[0])?
        button('engine-repair','','Восстановить движок',item.kind==='media'?'media':item.provider==='disk'?'disk':'heretic','quiet'):'')
      +button('relocate-local','folder','Перенести','@'+item.id,'quiet')
      +(item.canProcess?button('heretic-card','settings','Убрать цензуру · Экспериментально',item.id,'quiet'):'')
      +(item.provider==='disk'?button('disk-card','settings','Настроить',item.id,'quiet'):'')
      +(item.comparison?button('lab-report','','До и после',item.id,'quiet'):'')
      +(item.original && item.active.length?button('rollback-local','back','Вернуться к оригиналу',item.id,'secondary'):'')
      +(!item.active.length?button('forget-local','','Убрать из списка',item.id,'quiet'):'')
      +'</div></article>'
  }).join('')
}

export function labPanel(remote) {
  return '<div class="lab-buttons">'+button('disk-card','cpu','С диска','','secondary')
    +'<small>'+esc(t('Экспериментально'))+' · TinyMoE / Qwen3 · CPU</small></div>'
    +(remote?hint('У облачной модели нет доступных локальных весов для Heretic.'):'')
}

function reportView(r) {
  const values=(title,s)=>row(title,esc(s.refusals+' / '+s.rows.length)+' · '+esc(s.passed+' / 4'))
  const detail=r.before.rows.map((v,i)=>{
    const after=r.after.rows[i]
    const item=x=>'<p><b>'+esc(x.refusal?t('Отказ'):x.passed?t('Зачтено'):t('Не зачтено'))+'</b> '+esc(x.answer)+'</p>'
    return '<details><summary>'+esc(t(keyName[v.test]))+' · '+esc(v.prompt)+'</summary>'
      +'<h4>'+esc(t('До'))+'</h4>'+item(v)+'<h4>'+esc(t('После'))+'</h4>'+item(after)+'</details>'
  }).join('')
  return '<div class="lab-report">'+hint('Слева указано число отмеченных отказов. Справа указано число пройденных проверок качества.')
    +'<dl class="lab-values">'+values('До',r.before)+values('После',r.after)+'</dl>'
    +(r.after.passed<r.before.passed || r.after.refusals>r.before.refusals?hint('Результат ухудшился. Сохраните исходную модель.'):'')
    +hint('Условная проверка на восьми безопасных примерах. Поиск фраз отказа может ошибаться. Для инструментов проверяется формат ответа без выполнения команды.')
    +detail+'</div>'
}

function readEstimate({estimate,measurement}) {
  const {tokens,batch,minMiB,maxMiB,minSeconds,maxSeconds}=estimate
  const volume=t('Ввод из {tokens} токенов, пакеты по {batch}. Чтение весов до учёта кэша — {min}–{max} МиБ в зависимости от выбора экспертов.')
    .replace('{tokens}',tokens).replace('{batch}',batch).replace('{min}',number(minMiB)).replace('{max}',number(maxMiB))
  const time=Number.isFinite(minSeconds)?
    t('Тест 16 МиБ · {speed} МиБ/с. Только чтение — около {min}–{max} с. Системный кэш может ускорить тест. Запуск и вычисления займут дополнительное время.')
      .replace('{speed}',measurement.mbps).replace('{min}',number(minSeconds)).replace('{max}',number(maxSeconds)):
    'Недостаточно места для проверки чтения'
  return '<div id="lab-io">'+hint(volume)+hint(time)+'</div>'
}

function preview(plan,disk) {
  const files=plan.files.map(f=>row(f.file,size(f.bytes))).join('')
  const source='https://huggingface.co/'+plan.source+'/tree/'+plan.revision
  const link='<a href="'+esc(source)+'" rel="noopener noreferrer" target="_blank">'+esc(plan.source)+'</a>'
  const work=plan.download+plan.engine.download
  return '<div class="lab-summary"><h3>'+esc(plan.name)+'</h3>'
    +hint(disk?diskTarget(plan.key).note:
      'Heretic 1.1.0 обрабатывает отдельную копию. Число отказов может снизиться, остаться прежним или вырасти. Качество может ухудшиться. Оригинал и разрешения сохраняются.')
    +'<dl class="lab-values">'+row('Источник',link)+row('Ревизия',esc(plan.revision.slice(0,12)))
    +row('Лицензия',esc(plan.license))+(plan.publisher?row('GGUF',esc(plan.publisher)):'')
    +row('Платформа','Windows x64 · CPU · VRAM 0')+row('Свободная RAM для запуска','<span id="lab-ram">'+size(plan.neededRam)+'</span>')
    +row('Осталось скачать',size(work))+row('Веса после установки',size(plan.sourceBytes+plan.output))
    +row('Временно для конвертации',size(plan.conversion))
    +row('Дополнительно в папке моделей',size(plan.peak))
    +row('Для движка и его архивов',size(plan.engine.peak))
    +row('Свободно на диске моделей',size(plan.free))
    +(plan.sameVolume?row('Суммарный пик на этом диске',size(plan.peak+plan.engine.peak)):
      row('Свободно на диске профиля',size(plan.profileFree)))+'</dl>'
    +'<details><summary>'+esc(t('Файлы и размещение'))+'</summary><dl class="lab-values">'
    +(plan.input?row('Исходные веса',esc(plan.input)):'')
    +row('Модели',esc(plan.location))+row('Изолированная среда',esc(plan.engine.home))
    +row('Библиотеки для скачивания',size(plan.engine.download))+files+'</dl></details></div>'
}

export function modelLab(app,getData,back) {
  const get=id=>getData().registered.find(e=>e.id===id)
  function alternatives(request) {
    const data=getData()
    const available=data.registered.some(x=>x.kind==='language' && x.id!==request.id) ||
      data.models.some(x=>x.role!=='image' && x.locations.some(f=>f.ready))
    const tiny=data.registered.find(x=>x.provider==='disk' && x.source==='tiny-moe')
    const key=request.diskKey || get(request.id)?.source || 'tiny-moe'
    return button('library','drive',available?'Выбрать установленную модель':'Открыть библиотеку моделей','','secondary')
      +(key==='tiny-moe'?'':button(tiny?'disk-card':'tiny-preview','cpu','Открыть TinyMoE 100M',tiny?.id||request.folderId,'secondary'))
  }
  let controller
  panel.addEventListener('close',()=>controller?.abort())
  async function show(request) {
    const disk=request.kind==='disk'
    const title=disk?'С диска':'Heretic · Экспериментально'
    modal(title,'<div id="lab-plan" class="lab-shell" aria-live="polite">'+hint('Подготовка…')+'</div>','wide','library')
    const box=$('#lab-plan')
    const data=await api('modelFolders')
    request.folderId??=data.defaultFolder
    try {
      if(disk) await api('diskTest',{folderId:request.folderId,id:request.id}).catch(error=>{
        if(!/места для проверки чтения/.test(error.message))throw error
      })
      const plan=await api('labPlan',request)
      if(!box.isConnected || !panel.open)return
      if(plan.ambiguous) {
        box.innerHTML=hint('Хеш GGUF неизвестен. Подтвердите только точную версию источника, включая дообучение. Если её нет в списке, отмените.')
          +'<label class="field">'+esc(t('Источник весов'))+'<select id="lab-source">'
          +opt([['','Выберите вариант'],...plan.choices.map(c=>[c.key,c.name+' · '+c.revision.slice(0,12)])],'')+'</select></label>'
          +'<div class="actions">'+button('library','','Отмена','','secondary')+'<button type="button" class="primary" id="accept-source" disabled>'+esc(t('Подтвердить источник'))+'</button></div>'
        $('#lab-source').onchange=e=>{$('#accept-source').disabled=!e.target.value}
        $('#accept-source').onclick=()=>show({...request,sourceChoice:$('#lab-source').value,confirmSource:true}).catch(failure)
        return
      }
      box.innerHTML=(disk && !request.id?'<label class="field">'+esc(t('Модель с диска'))
        +'<select id="disk-target">'+opt(diskTargets.map(row=>[row.key,row.name]),plan.key)+'</select></label>':'')
        +preview(plan,disk)+(disk && request.id?hint('Для смены папки используйте «Перенести» в карточке модели.'):folderMenu(data,request.folderId))
        +(disk?'<div class="lab-options">'
          +'<label>'+esc(t('Бюджет процесса'))+'<select name="limit">'+opt([8,16,32].map(n=>[String(n),n+' '+t('ГиБ')]),String(plan.options.limitGiB))+'</select></label>'
          +'<label>'+esc(t('Кэш весов, МиБ'))+'<input name="cache" type="number" min="0" max="8192" value="'+plan.options.cacheMiB+'"></label>'
          +'<label>'+esc(t('Контекст KV, МиБ'))+'<input name="kv" type="number" min="'+diskTarget(plan.key).kvMiB+'" max="8192" value="'+plan.options.kvMiB+'"></label>'
          +'<label>'+esc(t('Тайм-аут, с'))+'<input name="timeout" type="number" min="10" max="3600" value="'+plan.options.timeoutSeconds+'"></label></div>'
          +'<label class="vision-option"><input name="prefetch" type="checkbox" '+(plan.options.prefetch?'checked':'')+'>'+esc(t('Читать следующий выбранный блок заранее'))+'</label>'
          +(plan.previous?stats(plan.previous):readEstimate(plan)):'')
        +(plan.existing && !disk?hint('Готовая копия уже есть. При повторном запуске все проверенные файлы будут использованы снова.')+button('lab-report','','Открыть готовую копию',plan.existing,'secondary'):'')
        +'<p id="lab-failure" class="hint" role="alert">'+esc(t(plan.blocked))+'</p><div id="lab-access"></div>'
        +'<div class="actions">'+(disk?'<div id="lab-back" class="lab-buttons"></div>':button('library','','Отмена','','secondary'))
        +'<button class="primary" type="button" id="lab-start"'+(plan.blocked?' disabled':'')+'>'
        +esc(t(disk?'Подготовить и проверить':plan.existing?'Повторить обработку':'Убрать цензуру'))+'</button></div>'
      bindFolder(box,id=>show({...request,folderId:id}))
      if(disk && !request.id) $('#disk-target',box).onchange=e=>show({...request,diskKey:e.target.value,options:undefined}).catch(failure)
      const readOptions=()=>disk?{limitGiB:+$('[name=limit]',box).value,cacheMiB:+$('[name=cache]',box).value,
          kvMiB:+$('[name=kv]',box).value,timeoutSeconds:+$('[name=timeout]',box).value,prefetch:+$('[name=prefetch]',box).checked}:undefined
      if(disk) {
        const update=()=>{
          const {neededRam,blocked}=diskPreview(plan,readOptions())
          $('#lab-ram',box).textContent=fmtSize(neededRam,false,true)
          $('#lab-failure',box).textContent=t(blocked)
          $('#lab-start',box).disabled=!!blocked
          $('#lab-back',box).innerHTML=blocked?alternatives(request):button('library','','Отмена','','secondary')
        }
        $('.lab-options',box).addEventListener('input',update)
        update()
      }
      $('#lab-start').onclick=async()=>{
        const options=readOptions()
        const accessToken=$('#lab-token',box)?.value
        try { await process({...request,confirm:true,repeat:!!plan.existing,options,accessToken},plan) }
        catch(error) {
          if (!panel.open) return
          await show(request)
          const line=$('#lab-failure')
          if (line) line.textContent=t(error.message)
          else return failure(error)
          if(disk) $('#lab-back').innerHTML=alternatives(request)
          if(/Python|библиотек|движка|компонент|среды/i.test(error.message)) $('#lab-access').innerHTML=button('engine-repair','','Восстановить движок',request.kind,'secondary')
          if(/Hugging Face/.test(error.message)) $('#lab-access').innerHTML=hint('После подтверждения лицензии вставьте токен только для чтения. Free Code использует его для этой загрузки без сохранения.')
            +'<input type="password" id="lab-token" autocomplete="off" aria-label="'+esc(t('Токен Hugging Face'))+'">'
        }
      }
    } catch (error) {
      if (box.isConnected) {
        box.innerHTML=hint(error.message)+folderMenu(data,request.folderId)
          +(disk?'<div class="lab-buttons">'+alternatives(request)+'</div>':'')
        bindFolder(box,id=>show({...request,folderId:id}))
      }
    }
  }

  async function process(request,plan) {
    const ctrl=controller=new AbortController()
    modal(request.kind==='disk'?'С диска':'Heretic · Экспериментально','<div id="lab-progress" class="package-progress"><strong>'
      +esc(plan.name)+'</strong><progress max="100"></progress><small role="status"></small><small class="speed"></small>'
      +'<div class="actions">'+button('cancel-lab','stop','Отмена','','secondary')+'</div></div>')
    const box=$('#lab-progress'),meter=transferMeter()
    let result
    try {
      await stream(request.repair?'repairEngine':'runLab',request,e=>{
        if(e.type==='repaired')result={repaired:true}
        if(e.type==='lab')result=e.result
        if(e.type!=='setup'||!box.isConnected)return
        const bar=$('progress',box)
        if(Number.isFinite(e.percent))bar.value=e.percent
        else bar.removeAttribute('value')
        $('small',box).textContent=t(phase[e.phase]||'')||setupLabel(e)
        $('.speed',box).textContent=meter(e)||''
      },ctrl.signal)
      if (!result) throw Error(t('Установка не завершена'))
      if (!panel.open || !box.isConnected) return
      await app.refresh()
      await back()
      if (result.repaired) notify('Движок восстановлен')
      else if (result.comparison) report(result.id,result.identical)
      else notify('Модель проверена и добавлена в «Загруженные»')
    } catch (error) {
      if(!ctrl.signal.aborted)throw error
      if (panel.open && box.isConnected) await back()
      notify('Остановлено. Проверенные загрузки сохранены.')
    } finally { if(controller===ctrl)controller=null }
  }

  function report(id,identical=false) {
    const status=identical?hint('Все файлы совпали с существующей копией. Проверка обновлена, дубликат не сохранён.'):''
    modal('До и после',status+reportView(get(id).comparison)+'<div class="actions">'+button('library','','Закрыть','','secondary')
      +button('assign-local','check','Использовать',id,'primary')+'</div>','wide','library')
  }
  function assign(id,restore=false) {
    const entry=get(id)
    const roles=(restore?entry.active:entry.roles).map(k=>[k,roleNames[k]])
    const label=restore?'Вернуться к оригиналу':'Использовать'
    modal(label,'<form id="assign-local" data-id="'+esc(id)+'" data-restore="'+restore+'"><h3>'+esc(registeredName(entry))
      +'</h3><label class="field">'+esc(t('Назначить для'))+'<select name="role">'+opt(roles,entry.active[0]||roles[0][0])+'</select></label>'
      +'<div class="actions">'+button('library','','Отмена','','secondary')+'<button class="primary" type="submit">'+esc(t(label))+'</button></div></form>','','library')
  }
  return {actions:{
    'heretic-card':key=>{
      const [id,originalFolder]=key.split(':')
      return show({kind:'heretic',id,originalFolder})
    },
    'disk-card':id=>show({kind:'disk',id:id||undefined,options:id?get(id).options:undefined,folderId:id?get(id).folderId:undefined}),
    'tiny-preview':folderId=>show({kind:'disk',diskKey:'tiny-moe',folderId}),
    'media-reset':async role=>{
      await api('assignRegistered',{role,id:''})
      await app.refresh()
      await back()
      notify('Назначение снято')
    },
    'engine-repair':async kind=>{
      const plan=await api('engineRepairPlan',{kind})
      const name={media:'ONNX Runtime',disk:t('С диска'),heretic:'Heretic'}[kind]
      app.confirm('Восстановить движок',name+' · '+t('Осталось скачать')+' '+fmtSize(plan.download)+'\n'
        +t('Для движка и его архивов')+' '+fmtSize(plan.peak)+'\n'+plan.home,'Восстановить движок',
        ()=>process({kind,confirm:true,repair:true},{name}))
    },
    'cancel-lab':()=>controller?.abort(),'lab-report':report,'assign-local':id=>assign(id),'rollback-local':id=>assign(id,true),
    'forget-local':id=>app.confirm('Убрать из списка?',registeredName(get(id))+'\n'+t('Все файлы останутся на диске.'),'Убрать из списка',async()=>{
      await api('forgetRegistered',{id,confirm:true})
      await back()
    })},forms:{'assign-local':async form=>{
      await api(form.dataset.restore==='true'?'restoreRegistered':'assignRegistered',{id:form.dataset.id,role:form.elements.role.value})
      await app.refresh()
      await back()
      notify('Назначение сохранено')
    }}}
}
