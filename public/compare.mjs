import { $, api, stream, esc, panel, fmtSize, field, area, notify } from './ui.mjs'
import { locale } from './i18n.mjs'

const tr=(ru,en)=>locale()==='ru'?ru:en
const title=role=>role==='code'?tr('Программирование','Coding'):tr('Анализ','Analysis')
const action=(op,text,primary=false)=>'<button type="button" class="'+(primary?'primary':'secondary')+'" data-compare="'+op+'">'+esc(text)+'</button>'
const lines=text=>text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean)
const duration=seconds=>seconds>=3600?(seconds/3600).toFixed(1)+tr(' ч',' h'):seconds>=120?Math.round(seconds/60)+tr(' мин',' min'):seconds+tr(' с',' s')

let estimateController,timeout
export function scheduleEstimate(prompt,project,draft) {
  clearTimeout(timeout)
  estimateController?.abort()
  let out=$('#task-estimate')
  if (!out) {
    out=document.createElement('small')
    out.id='task-estimate'
    prompt.after(out)
  }
  out.hidden=true
  const text=prompt.value.trim()
  if (!project || !text || text.startsWith('/')) return
  const ctrl=estimateController=new AbortController()
  timeout=setTimeout(async()=>{
    try {
      const result=await api('taskEstimate',{project,text,create:!!draft.create,attachments:draft.files},ctrl.signal)
      if (ctrl.signal.aborted || prompt.value.trim()!==text || !result.models.length) return
      const {range,free,models}=result
      const time=range?'≈ '+duration(range.min)+' – '+duration(range.max)+' · '+
        (range.samples?tr('по истории, ','local history, ')+range.samples:tr('грубая оценка','rough estimate')):tr('Время неизвестно','No ETA')
      const disk=free==null?'':tr('Свободно ','Free ')+fmtSize(free)
      out.textContent=[models.join(' + '),time,disk].filter(Boolean).join(' · ')
      out.title=tr('Ориентир для текста и кода. Резерв под результат ','Text and code only. Suggested output space ')+fmtSize(result.textBudget)+
        tr('. Без загрузки моделей, пакетов и медиа.','. Excludes models, packages and media.')
      out.hidden=false
    } catch { /* An estimate must never prevent sending a draft. */ }
  },400)
}

function diagnosticReport(data) {
  const {hardware:h}=data
  const keys={quick:tr('Лёгкий','Light'),balanced:tr('Средний','Medium'),max:tr('Топовый','Top')}
  const reasons={gpu:tr('Видеопамяти или поддержки GPU может не хватить. Часть работы перейдёт на процессор.','GPU support or VRAM may be insufficient. Some work may run on CPU.'),
    cpu:tr('Вычисления на процессоре ограничены числом потоков или поддержкой AVX2.','CPU work may be limited by thread count or AVX2 support.')}
  const free=tr('Свободно','Free')
  return '<p>'+esc([h.cpu,h.threads+tr(' потоков',' threads'),free+' RAM '+fmtSize(h.freeRamBytes)+' / '+fmtSize(h.ramBytes),
    h.freeDiskBytes==null?'':free+' SSD/HDD '+fmtSize(h.freeDiskBytes),...h.gpus.map(g=>g.name+' '+fmtSize(g.vramBytes)),
    (data.elapsedMs/1000).toFixed(1)+tr(' с',' s')].filter(Boolean).join(' · '))+'</p>'+
    '<div class="compare-kits">'+data.kits.map(k=>{
      const limits=[k.missingDisk?tr('Не хватает на диске ','More disk needed ')+fmtSize(k.missingDisk):'',
        k.missingRam?tr('Не хватает RAM ','More RAM needed ')+fmtSize(k.missingRam):'',
        ...k.constraints.map(key=>reasons[key])].filter(Boolean)
      return '<article><strong>'+esc(keys[k.key])+(k.key===data.recommended?' ✓':'')+'</strong>'+
        (k.candidate?'<small>'+tr('Кандидат · тест не пройден','Candidate · no passing test')+'</small>':'')+
        '<p>'+esc(k.models.join(' + '))+'</p>'+
        '<small>'+esc([tr('Скачать ','Download ')+fmtSize(k.download),'RAM ≈ '+fmtSize(k.needed),
          k.fits?tr('Помещается','Fits'):tr('Не помещается','Does not fit')].join(' · '))+'</small>'+
        '<p>'+esc(limits.join(' ')||tr('Явных ограничений не найдено.','No obvious bottleneck.'))+'</p>'+
        (k.alternative?'<small>'+esc(tr('Поместится ','Fits ')+k.alternative.models.join(' + ')+
          (k.alternative.selection.vision?tr(' с распознаванием изображений',' with vision'):'')+
          ' · '+fmtSize(k.alternative.cost.total))+'</small>'+action('kit-'+k.key,tr('Выбрать вариант','Select alternative')):'')+'</article>'
    }).join('')+'</div>'
}

function form(options,app) {
  if (options.models.length<2) return '<p>'+tr('Подключите две локальные языковые модели в библиотеке или настройте разные модели для чата и кода. Внешние API не участвуют.','Connect two local language models or use different chat and coding profiles. Remote APIs are excluded.')+'</p>'
  const picker=(id,label,index)=>'<label class="field">'+label+'<select name="'+id+'">'+options.models.map((m,i)=>
    '<option value="'+esc(m.id)+'"'+(i===index?' selected':'')+'>'+esc(m.name+' · '+m.provider)+'</option>').join('')+'</select></label>'
  const canRead=app.s.config.permissions.read!=='deny' && app.s.config.mode!=='chat'
  return '<div class="compare-form"><div class="compare-pair">'+picker('left',tr('Модель A','Model A'),0)+picker('right',tr('Модель B','Model B'),1)+'</div>'+
    '<label class="field">'+tr('Тип задачи','Task type')+'<select name="role"><option value="code">'+title('code')+'</option><option value="analysis">'+title('analysis')+'</option></select></label>'+
    area('task',tr('Одинаковый запрос','Same task'),$('#prompt').value.slice(0,6000),3)+
    field('output',tr('Результат в копии проекта','Output in each copy'),'result.js','index.html')+
    (canRead?area('files',tr('Исходные файлы из проекта','Project files')+' · '+app.project().name,'',2,'src/main.js')+
      action('files',tr('Выбрать файлы','Choose files'))+'<div class="compare-files" hidden></div>'+
      '<small>'+tr('До шести путей по одному в строке. Кнопка запуска разрешает прочитать эти файлы и передать их обеим локальным моделям. Не включайте секреты.','Up to six relative paths, one per line. Starting authorizes reading these files and sharing them with both local models. Exclude secrets.')+'</small>':'')+
    area('checks',tr('Ожидаемые фрагменты ответа, по одному в строке','Expected answer fragments, one per line'),'',2)+
    '<small>'+tr('Две временные копии. Модели отвечают по очереди без инструментов и выполнения сгенерированного кода. Исходный проект не меняется.','Two temporary copies. Sequential responses without tools or code execution. Your project stays unchanged.')+'</small>'+
    action('run',tr('Начать сравнение','Start comparison'),true)+'</div>'
}

function resultCard(row,checks,index) {
  const name='<strong>'+esc((index?'B · ':'A · ')+row.name)+'</strong>'
  const stats='<small>'+esc((row.device?row.device.toUpperCase()+' · ':'')+duration(Math.round(row.elapsedMs/100)/10)+' · '+tr('Пик RAM всего ПК ','System RAM peak ')+fmtSize(row.peakSystemBytes)+
    ' · Δ '+fmtSize(row.peakDeltaBytes))+'</small>'
  if (!row.ok) return '<article>'+name+stats+'<p>'+esc(row.error==='timeout'?tr('Истекло время','Timed out'):row.error==='truncated'?
    tr('Ответ оборван','Incomplete answer'):tr('Модель не ответила или не прошла проверку.','Model or validation failure.'))+'</p></article>'
  const report=row.report
  const status=report?tr('Статическая проверка','Static checks')+' · '+report.errors.length+tr(' ошибок, ',' errors, ')+report.warnings.length+tr(' предупреждений',' warnings'):
    tr('Синтаксис не проверялся','Syntax not checked')
  const problems=report?[...report.errors,...report.warnings].slice(0,6).map(i=>'<small>'+esc(i.line+' · '+i.message)+'</small>').join(''):''
  const files=row.files.map(f=>'<small>'+esc(f.path+' · '+fmtSize(f.before)+' → '+fmtSize(f.after)+(f.kind==='unchanged'?tr(' · без изменений',' · unchanged'):''))+'</small>').join('')
  return '<article>'+name+stats+files+'<p>'+esc(status)+'</p>'+problems+
    (checks.length?'<p>'+tr('Совпадений ','Matches ')+row.checks.filter(Boolean).length+' / '+checks.length+'</p>'+
      checks.map((c,i)=>'<small>'+esc((row.checks[i]?'✓ ':'✗ ')+c)+'</small>').join(''):'')+
    '<pre tabindex="0">'+esc(row.answer)+'</pre>'+action('winner-'+index,tr('Назначить победителем','Choose winner'))+'</article>'
}

export function addComparisonPanel(body,app,data) {
  const section=document.createElement('section')
  section.className='compare-panel'
  section.innerHTML='<div class="line wrap">'+action('pc',tr('Проверить ПК','Check PC'))+
    action('models',tr('Сравнить модели','Compare models'))+'</div><div class="compare-status" role="status"></div><div class="compare-content"></div>'
  $('.machine-heading',body).after(section)
  const status=$('.compare-status',section),content=$('.compare-content',section)
  let session,run,controller,project,diagnostics,entries=[]
  const value=name=>content.querySelector('[name="'+name+'"]')?.value.trim()||''
  content.onchange=event=>{
    if (event.target.name==='role') $('input[name=output]',content).closest('label').hidden=value('role')!=='code'
  }
  section.onclick=async event=>{
    const button=event.target.closest('button[data-compare]')
    if (!button) return
    const op=button.dataset.compare
    if (op==='cancel') {controller?.abort();return}
    if (controller) return
    const ctrl=controller=new AbortController()
    const abort=()=>ctrl.abort()
    const observer=new MutationObserver(()=>{if (!section.isConnected) abort()})
    observer.observe(panel,{subtree:true,childList:true})
    panel.addEventListener('close',abort,{once:true})
    const clear=()=>{controller=null;observer.disconnect();panel.removeEventListener('close',abort)}
    try {
      status.textContent=''
      if (op==='pc') {
        content.innerHTML=''
        status.textContent=tr('Проверяю память, диск и процессор…','Checking memory, storage and CPU…')
        const result=await api('pcDiagnostics',{folderId:data.folderId},AbortSignal.any([ctrl.signal,AbortSignal.timeout(60000)]))
        diagnostics=result
        content.innerHTML=diagnosticReport(result)
        status.textContent=''
      } else if (op.startsWith('kit-')) {
        const preset=diagnostics.kits.find(k=>k.key===op.slice(4))?.alternative?.selection
        const form=$('#model-set',body)
        if (!form || !preset) return
        for (const name of ['analysis','code','device','image']) form.elements[name].value=preset[name]
        form.elements.vision.checked=preset.vision
        form.dispatchEvent(new Event('change'))
        form.scrollIntoView({block:'start'})
      } else if (op==='models') {
        project=app.project()?.id
        if (!project) throw Error(tr('Выберите проект','Choose a project'))
        content.innerHTML=''
        status.textContent=tr('Проверяю локальные модели…','Checking local models…')
        session=await api('comparisonChoices',{},ctrl.signal)
        status.textContent=''
        content.innerHTML=form(session,app)
      } else if (op==='files' || op.startsWith('folder-')) {
        const box=$('.compare-files',content)
        const path=op==='files'?'.':entries[Number(op.slice(7))].path
        if (op==='files' && !box.hidden) {box.hidden=true;return}
        const listing=await api('files',{project,path},ctrl.signal)
        const parent=path.split('/').slice(0,-1).join('/')||'.'
        entries=[...(path==='.'?[]:[{name:'↑',path:parent,dir:true}]),...listing.filter(item=>
          !item.name.startsWith('.') && item.name!=='node_modules' && (item.dir || /\.(?:txt|md|json|[mc]?jsx?|tsx?|py|html?|css|rs|go|java|cpp|cs|lua[u]?|rb|sh|ps1|yml|yaml|toml|sql|xml|csv)$/i.test(item.name)))]
        const chosen=lines(value('files'))
        box.innerHTML='<small>'+esc(path)+'</small>'+entries.map((item,i)=>item.dir?
          action('folder-'+i,item.name+'/'):'<label><input type="checkbox" data-choice="'+i+'"'+(chosen.includes(item.path)?' checked':'')+'>'+esc(item.name)+'</label>').join('')
        box.hidden=false
        box.onchange=e=>{
          const item=entries[Number(e.target.dataset.choice)]
          if (!item || item.dir) return
          const next=new Set(lines(value('files')))
          if (e.target.checked) next.add(item.path)
          else next.delete(item.path)
          if (next.size>6) {
            e.target.checked=false
            status.textContent=tr('Выберите до шести файлов.','Up to six files.')
            return
          }
          status.textContent=''
          $('textarea[name=files]',content).value=[...next].join('\n')
          const output=$('input[name=output]',content)
          if (next.size===1 && output.value==='result.js') output.value=item.path
        }
      } else if (op==='run') {
        const input={ticket:session.ticket,project,left:value('left'),right:value('right'),task:value('task'),role:value('role'),
          files:lines(value('files')),checks:lines(value('checks')),output:value('output'),confirmRead:true}
        if (input.left===input.right || !input.task || input.role==='code' && !input.output)
          throw Error(tr('Выберите две разные модели, укажите задачу и имя результата.','Choose two distinct models and specify your task and output.'))
        status.innerHTML='<span></span>'+action('cancel',tr('Остановить','Stop'))
        for (const el of content.querySelectorAll('input,textarea,select,button')) el.disabled=true
        run=null
        await stream('compareModels',input,event=>{
          if (event.type==='comparisonProgress') $('span',status).textContent=(event.index+1)+'/2 · '+event.name
          if (event.type==='comparisonResult') run=event.result
        },ctrl.signal)
        if (!run) throw Error(tr('Нет результатов','No results'))
        status.textContent=title(run.role)+' · '+tr('Одинаковые исходники','Same inputs')+' · '+run.sources.length
        content.innerHTML='<div class="compare-pair">'+run.results.map((r,i)=>resultCard(r,input.checks,i)).join('')+'</div><small>'+
          tr('Пик и прирост RAM относятся ко всей системе, включая фоновые процессы. Качество ответа оцениваете вы.','Peak and delta include background processes. You judge answer quality.')+
          (run.pinned?tr(' Закрепление проекта имеет приоритет.',' Project pinning takes priority.'):'')+'</small>'
      } else if (op.startsWith('winner-')) {
        const selected=run.results[Number(op.at(-1))]
        if (!button.dataset.confirm) {
          button.dataset.confirm='yes'
          button.textContent=tr('Подтвердить для всех проектов','Confirm for all projects')+' · '+title(run.role)
          return
        }
        await api('comparisonWinner',{ticket:run.ticket,id:selected.id,confirm:true},ctrl.signal)
        await app.refresh()
        content.querySelectorAll('button').forEach(el=>{el.disabled=true})
        status.textContent=title(run.role)+' → '+selected.name
        notify(status.textContent)
      }
    } catch (error) {
      status.textContent=ctrl.signal.aborted?tr('Остановлено','Stopped'):error.message
      if (op==='run') {
        for (const el of content.querySelectorAll('input,textarea,select,button')) el.disabled=false
        if (!ctrl.signal.aborted) {
          try {
            const fresh=await api('comparisonChoices',{},ctrl.signal)
            if (JSON.stringify(fresh.models)===JSON.stringify(session.models)) session=fresh
          } catch { /* Reopen the picker to retry. */ }
        }
      }
    } finally { clear() }
  }
}
