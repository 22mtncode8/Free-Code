import { $, $$, api, panel, modal, close, esc, button, field, hint, fmtSize, failure, notify } from './ui.mjs'
import { t } from './i18n.mjs'
import { dialogSignal } from './studio-dialog.mjs'
import { browserFiles, maxFiles, maxFile, checkContents } from './studio-files.mjs'

const sizes=new Map()
export function attachmentSize(name){
  return sizes.has(name)?' · '+fmtSize(sizes.get(name)):''
}

function encodeFile(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(reader.result.split(',')[1])
    reader.onerror=()=>reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function choose(list,app,chat,project) {
  const available=maxFiles-app.draft().files.length
  if(available<=0)throw Error(t('Можно прикрепить до 6 файлов'))
  const {entries,skipped,folder,truncated,ticket}=list
  if(!entries.length)throw Error(t('Подходящих файлов нет.'))
  const rows=entries.map(({name,size},index)=>{
    const enabled=size<=maxFile
    const checked=enabled && !folder && entries.length<=available
    return '<label><input type="checkbox" value="'+index+'" '+(enabled?'':'disabled')+(checked?' checked':'')+'>'+
      '<span dir="auto">'+esc(name)+'</span><small>'+esc(fmtSize(size))+'</small></label>'
  }).join('')
  modal('Прикрепить файл',
    hint('До 6 файлов по 8 МБ. Выбранные файлы будут скопированы в проект.')+
    (skipped?hint(t('Скрытый, служебный или конфиденциальный файл')+' · '+skipped):'')+
    (truncated?hint(t('Выберите более узкую папку проекта')+' · 2000+'):'' )+
    (entries.length>6?field('filter','Поиск','','','type="search" autofocus'):'')+
    '<div class="studio-list">'+rows+'</div><div class="actions"><strong class="studio-total" aria-live="polite"></strong>'+
    button('close','','Отмена','','secondary')+'<button class="primary" type="button" id="studio-attach">'+esc(t('Добавить в чат'))+'</button></div>','wide')
  const root=$('.studio-list',panel), submit=$('#studio-attach',panel)
  const filter=$('[name=filter]',panel)
  const boxes=$$('input',root)
  const selected=()=>boxes.filter(box=>box.checked).map(box=>Number(box.value))
  const update=()=>{
    const indices=selected()
    $('.studio-total',panel).textContent=indices.length+' / '+available+' · '+fmtSize(indices.reduce((sum,i)=>sum+entries[i].size,0))
    submit.disabled=!indices.length || indices.length>available
  }
  if(filter)filter.oninput=()=>{
    const key=filter.value.trim().toLowerCase()
    boxes.forEach((box,i)=>{box.parentElement.hidden=!entries[i].name.toLowerCase().includes(key)})
  }
  root.onchange=update
  update()
  const signal=dialogSignal(panel,root)
  const save=(action,payload)=>api('studio',{action,project,...payload},signal)
  submit.onclick=async()=>{
    const indices=selected()
    if(!indices.length || indices.length>available || chat!==app.s.id)return
    submit.disabled=true
    root.inert=true
    try {
      const chosen=indices.map(index=>entries[index])
      const attach=(name,i)=>{
        if(chat!==app.s.id || !root.isConnected)return
        if(sizes.size>=300)sizes.delete(sizes.keys().next().value)
        sizes.set(name,chosen[i].size)
        app.attachExisting(name)
      }
      if(ticket){
        const names=await save('clipboardSave',{ticket,indices})
        names.forEach(attach)
      } else {
        const batch=crypto.randomUUID()
        const checked=[]
        for(const entry of chosen){
          signal.throwIfAborted()
          const bytes=await entry.file.arrayBuffer()
          checkContents(new Uint8Array(bytes))
          checked.push(new Blob([bytes]))
        }
        for(const [i,{name}] of chosen.entries()){
          const [path]=await save('importFile',{batch,name,data:await encodeFile(checked[i])})
          attach(path,i)
        }
      }
      if(root.isConnected){close();$('#prompt').focus()}
      if(!$('#files').hidden)await app.browse()
    } catch(error) {
      if(root.isConnected)close()
      failure(error)
    }
  }
}

export function bindStudio(app){
  const prompt=$('#prompt'),composer=$('#composer')
  let awaiting=false,fallback
  async function insert(transfer,native){
    if(awaiting || panel.open || !app.project())return
    const chat=app.s.id,project=app.project().id
    awaiting=true
    try {
      // Capture DataTransfer handles synchronously. Chrome sometimes exposes a
      // pasted Explorer directory as an empty file instead of a directory.
      const browser=transfer?browserFiles(transfer).catch(error=>({error})):null
      const system=native?await api('studio',{action:'clipboard',project}):null
      const list=system || await browser
      if(!list || chat!==app.s.id || panel.open)return
      if(list.error)throw list.error
      choose(list,app,chat,project)
    } catch(error) {failure(error)}
    finally {awaiting=false}
  }
  const windows=/Windows/i.test(navigator.userAgent)
  prompt.addEventListener('keydown',event=>{
    if(!windows || !event.isTrusted || !event.ctrlKey || event.code!=='KeyV' || event.repeat)return
    // FileDropList alone can produce no browser paste event. A real user
    // gesture schedules one lookup, cancelled immediately for text and images.
    clearTimeout(fallback)
    fallback=setTimeout(()=>{if(document.activeElement===prompt)insert(null,true)},120)
  })
  prompt.addEventListener('paste',event=>{
    clearTimeout(fallback)
    const transfer=event.clipboardData
    if(!transfer)return
    const files=transfer.types.includes('Files') || transfer.files.length
    if(!files && transfer.types.length)return
    event.preventDefault()
    // A real Explorer file can also be called image.png. Do not lose its
    // parent-directory checks by guessing the clipboard source from a name.
    insert(transfer,windows && event.isTrusted)
  })
  composer.ondragover=event=>event.preventDefault()
  composer.ondrop=event=>{
    event.preventDefault()
    if(event.dataTransfer.types.includes('Files'))insert(event.dataTransfer,false)
    else notify('Прикрепить файл')
  }
}
