import { $, api, stream, close, modal, panel, button, opt, esc, hint, notify, failure, fmtSize } from './ui.mjs'
import { locale, t } from './i18n.mjs'
import { roleNames } from './model-roles.mjs'
import { setupLabel, transferMeter } from './installer.mjs'

const tr=(ru,en)=>locale()==='ru'?ru:en
const title=()=>tr('Добавить с диска','Add from disk')
export const importButton=()=>button('model-import','folderPlus',title(),'','secondary')
const parse=value=>value.split(/\r?\n/).map(x=>x.trim().replace(/^"([^"]+)"$/,'$1')).filter(Boolean)
const row=(label,text)=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(text)+'</dd></div>'

function summary(p) {
  const size=p.files.length+' · '+fmtSize(p.bytes)
  const name=p.provider==='llama'?'GGUF · llama.cpp CPU':p.provider
  const hash=p.verified?tr('Совпадение SHA-256 с каталогом','SHA-256 matches catalog'):
    tr('Происхождение не подтверждено. Запускайте только доверенные веса.','Origin unconfirmed. Only run weights you trust.')
  const download=p.duplicate||p.reconnect?0:p.download
  return '<h3>'+esc(p.name)+'</h3><dl class="import-summary">'+
    row(tr('Формат','Format'),[name,p.architecture].filter(Boolean).join(' · '))+
    row(tr('Назначения','Tasks'),p.roles.map(k=>t(roleNames[k])).join(' · '))+
    (p.parameters||p.estimatedParameters?row(tr('Параметры','Parameters'),(p.parameters?'':'≈ ')+Number(p.parameters||p.estimatedParameters).toLocaleString(locale())):'')+
    row(tr('Файлы','Files'),size)+row(tr('Папка','Folder'),p.root)+
    row(tr('Движок, докачать до','Runtime, download up to'),fmtSize(download||0))+
    (p.free!=null?row(tr('Свободно в профиле','Profile disk free'),fmtSize(p.free)):'')+
    row(tr('Источник','Origin'),[hash,p.publisher,p.revision].filter(Boolean).join(' · '))+'</dl>'+
    (p.reconnect?hint(tr('Прежняя копия недоступна или изменена. Все SHA-256 совпали с записью в библиотеке. Заменить путь и сохранить назначения? Прежняя папка ','The old copy is missing or changed. Every hash matches the saved model. Replace the path and keep assignments? Previous folder ')+p.reconnect):
      p.duplicate?hint(tr('Эта модель уже в библиотеке. Повторный запуск не нужен.','This model is already in your library. No repeat probe needed.')):
      p.configurationOnly?hint(tr('Проверим файлы и настройки движка без генерации. Первый запуск модели состоится при создании изображения или видео.',
        'Checks files and runtime settings without generating media. The model first runs when you create an image or video.')):
      p.trialImageSize?hint(tr('На CPU создадим и проверим временный PNG размером ','The CPU will generate and check a temporary PNG at ')+
        p.trialImageSize+' × '+p.trialImageSize+tr(' пикселей. После проверки файл удалится.',' pixels. It is deleted after the test.')):
      p.provider==='llama' && p.bytes>p.freeRam?hint(tr('Веса больше доступной RAM. Пробный запуск может быть медленным.','Weights exceed free RAM. The trial may be slow.')):'')+
    '<details><summary>SHA-256</summary>'+p.files.map(f=>'<p>'+esc(f.file)+' · '+esc(fmtSize(f.bytes))+'<br><code>'+esc(f.sha)+'</code></p>').join('')+'</details>'
}

export function modelImport(app,library) {
  let active,plan
  panel.addEventListener('close',()=>active?.abort())
  function show() {
    plan=null
    const types=[['file',tr('Файл','File')],['parts',tr('Части модели','Model parts')],['folder',tr('Папка','Folder')]]
    modal(title(),'<div id="import-local">'+
      hint(tr('Подключите модель на месте. Исходные веса останутся в выбранной папке. Назначение в настройках можно выбрать после проверки.',
        'Connect existing weights in place. Files stay in the selected folder. Assign tasks after verification.'))+
      '<div class="line wrap"><select id="import-kind" aria-label="'+esc(tr('Тип источника','Source type'))+'">'+opt(types,'file')+'</select>'+
      (app.s.windows?button('browse-import','folder',tr('Обзор','Browse'),'','secondary'):'')+'</div>'+
      '<label class="field">'+esc(tr('Полный путь, по одному в строке','Absolute paths, one per line'))+
      '<textarea rows="3" id="import-paths" spellcheck="false" placeholder="D:\\Models\\model.gguf"></textarea></label>'+
      '<small id="import-help"></small><div class="import-progress" role="status"></div><section id="import-preview"></section>'+
      '<div class="actions">'+button('cancel-import','stop',tr('Отмена','Cancel'),'','secondary')+
      button('inspect-import','search',tr('Проверить файлы','Check files'),'','primary')+'</div></div>','wide','library')
    const kind=$('#import-kind'),field=$('#import-paths')
    const reset=()=>{
      plan=null
      $('#import-preview').textContent=''
      $('.import-progress').textContent=''
      const start=$('[data-action=inspect-import]')
      start.textContent=tr('Проверить файлы','Check files')
      start.disabled=!parse(field.value).length
      $('#import-help').textContent=kind.value==='parts'?tr('Выберите все части одной модели. Номера должны идти без пропусков.','Select every part of one model. No gaps in numbering.'):
        kind.value==='folder'?tr('Для Safetensors выберите папку с весами, config.json и токенизатором. Код из папки не запускается.','For Safetensors select the weights, config.json and tokenizer folder. Folder scripts are not executed.'):
        tr('GGUF, ONNX или поддерживаемые веса медиа. Для разделённого GGUF соседние части найдутся автоматически.','GGUF, ONNX or supported media weights. Adjacent GGUF shards are detected automatically.')
    }
    kind.onchange=()=>{field.value='';reset()}
    field.oninput=reset
    reset()
  }
  async function browse() {
    if (active) return
    const kind=$('#import-kind').value
    const field=$('#import-paths')
    const ctrl=active=new AbortController()
    try {
      const result=await api('pick',{kind:kind==='folder'?'folder':kind==='parts'?'modelParts':'modelFile'},ctrl.signal)
      if (!field.isConnected || !result?.length || kind!==$('#import-kind')?.value) return
      field.value=Array.isArray(result)?result.join('\n'):result
      field.oninput()
    } catch (error) { failure(error) }
    finally { active=null }
  }
  async function inspect() {
    if (active) return
    if (plan?.duplicate) return library()
    const root=$('#import-local')
    const status=$('.import-progress',root)
    const start=$('[data-action=inspect-import]',root)
    const cancel=$('[data-action=cancel-import]',root)
    const kind=$('#import-kind').value,paths=parse($('#import-paths').value)
    const ctrl=active=new AbortController()
    const meter=transferMeter()
    const preview=!plan
    const request=preview?{kind,paths,confirmRead:true}:{ticket:plan.ticket,approved:true,reconnect:!!plan.reconnect}
    const controls=[...root.querySelectorAll('button,input,textarea,select')].filter(el=>el!==cancel)
    for (const el of controls) el.disabled=true
    cancel.textContent=tr('Остановить','Stop')
    status.textContent=tr('Проверяю…','Checking…')
    try {
      let result
      await stream(preview?'inspectLocalFiles':'importLocalFiles',request,event=>{
        if (event.type==='setup') status.textContent=[setupLabel(event),event.component,
          event.count?event.index+' / '+event.count:'',event.phase==='download'?meter(event):''].filter(Boolean).join(' · ')
        if (event.type==='importPreview' || event.type==='imported') result=event.result
      },ctrl.signal)
      if (!root.isConnected || ctrl.signal.aborted) return
      if (!result) throw Error(tr('Нет результата проверки','No verification result'))
      if (!preview) {
        await app.refresh()
        await library()
        const message=result.reconnected?tr('Путь обновлён','Path updated'):
          result.duplicate?tr('Модель уже в библиотеке','Already in library'):
          result.configurationOnly?tr('Модель добавлена. Проверены файлы и настройки без генерации','Model added. Files and settings checked without generation'):
          result.trialImageSize?tr('Модель добавлена. Пробное изображение создано и проверено','Model added. Test image generated and checked'):
          tr('Модель добавлена','Model added')
        notify(message+' · '+result.name)
        return
      }
      plan=result
      $('#import-preview',root).innerHTML=summary(plan)
      status.textContent=''
      start.textContent=plan.reconnect?tr('Заменить путь','Replace path'):plan.duplicate?tr('В библиотеку','Library'):
        plan.configurationOnly?(plan.download?tr('Скачать движок и проверить настройки','Download runtime and check settings'):tr('Проверить настройки и добавить','Check settings and add')):
        plan.download?tr('Скачать движок и проверить','Download runtime and test'):tr('Запустить тест и добавить','Test and add')
    } catch (error) {
      plan=null
      status.textContent=ctrl.signal.aborted?tr('Остановлено','Stopped'):error.message
      start.textContent=tr('Проверить файлы','Check files')
      $('#import-preview',root).textContent=''
    } finally {
      active=null
      for (const el of controls) el.disabled=false
      cancel.textContent=tr('Отмена','Cancel')
    }
  }
  return {'model-import':show,'browse-import':browse,'inspect-import':inspect,'cancel-import':()=>active?active.abort():close()}
}
