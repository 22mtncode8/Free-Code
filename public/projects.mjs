import { $, api, post, close, modal, menu, panel, icon, ib, button, field, pathField, submit, esc, hint, notify, failure } from './ui.mjs'
import { locale, t } from './i18n.mjs'
import { enhancePreview } from './studio.mjs'
import { visitorButton } from './quality-ui.mjs'

function display(kind, name) {
  const fallback=kind==='chat'?'Новый чат':'Мой проект'
  return name===fallback?t(name):name
}

export function projects(app) {
  const {s}=app
  let dir='.', previewUrl, searchTimer, searchId=0
  const files=$('#files')
  const item=(kind,id)=>kind==='project'?s.projects.find(p=>p.id===id):s.chats.find(c=>c.id===id)
  function rename(kind,id) {
    modal('Переименовать',`<form id="rename" data-kind="${kind}" data-id="${id}">
      ${field('name','Название',display(kind,item(kind,id).name),'','required autofocus maxlength="100"')}${submit()}</form>`)
    $('input',panel).select()
  }
  async function remove(kind,id) {
    const label=kind==='chat'?'Удалить чат?':'Убрать проект?'
    const description=kind==='chat'?t('Сообщения удалятся. Файлы и версии сохранятся.'):
      t('Чаты удалятся. Папка и файлы останутся на диске.')+' '+t('Проверьте путь к копиям в истории файлов.')
    app.confirm(t(label),display(kind,item(kind,id).name)+'\n\n'+description,t('Удалить'),async()=>{
      await api('remove',{kind,id})
      await app.refresh()
      await app.select(s.chats.find(c=>c.id===s.id)?.id || s.chats[0].id)
    })
  }
  function search() {
    modal('Поиск по чатам',`<input id="search-box" type="search" autofocus placeholder="${esc(t('Название или текст сообщения'))}" aria-label="${esc(t('Поиск'))}"><div class="list" id="matches"></div>`)
    async function run() {
      const current=++searchId
      const q=$('#search-box')?.value.trim().toLowerCase() || ''
      const found=q?await api('search',{query:q}):[]
      if (!$('#matches') || current!==searchId) return
      const matches=s.chats.filter(c=>display('chat',c.name).toLowerCase().includes(q) || found.some(f=>f.chat===c.id))
      $('#matches').innerHTML=matches.slice(0,50).map(c=>`<button class="row" data-action="select" data-id="${c.id}">${icon('chat')}<div><strong class="ellipsis">${esc(display('chat',c.name))}</strong>
        <small>${esc(display('project',item('project',c.project).name))} · ${esc(found.find(f=>f.chat===c.id)?.snippet||new Date(c.updated).toLocaleDateString(locale()))}</small></div></button>`).join('') || hint('Совпадений нет')
    }
    $('#search-box').oninput=()=>{
      searchId++
      $('#matches').replaceChildren()
      clearTimeout(searchTimer)
      searchTimer=setTimeout(()=>run().catch(failure),120)
    }
    return run()
  }
  const folderMenu=(id,el)=>menu(el,
    button('new-chat','compose','Новый чат',id)+button('reveal','folder','Открыть папку',id)
    +button('history','refresh','История файлов',id)
    +button('rename-project','compose','Переименовать',id)+button('remove-project','trash','Убрать проект',id,'danger'))

  async function browse(next=dir) {
    dir=next
    const project=app.project()
    files.hidden=false
    $('#file-toggle').setAttribute('aria-expanded','true')
    files.innerHTML=`<h3>${esc(t('Файлы'))} <div class="spacer"></div>${ib('reveal','folder','Открыть папку',project.id)}${ib('browse','refresh','Обновить',dir)}${ib('files','close','Закрыть')}</h3>`
    const list=await api('files',{project:project.id,path:dir})
    if (app.project().id!==project.id || dir!==next) return
    const parent=dir.split('/').slice(0,-1).join('/') || '.'
    files.insertAdjacentHTML('beforeend',`<button class="location" data-action="browse" data-id="${esc(parent)}">${icon(dir==='.'?'folder':'back',16)}<span class="ellipsis">${esc(dir==='.'?display('project',project.name):dir)}</span></button>`
      + (list.length?list.map(f=>`<button data-action="${f.dir?'browse':'preview'}" data-id="${esc(f.path)}">${icon(f.dir?'folder':'file',16)}<span class="ellipsis">${esc(f.name)}</span></button>`).join(''):hint('Папка пуста. Добавьте файл в чате или через проводник.')))
  }
  async function preview(path,current=()=>true) {
    const project=app.project().id
    const data=await post('/preview',{project,path})
    const blob=await data.blob()
    const type=blob.type.split('/')[0]
    const tag={image:'img',audio:'audio',video:'video'}[type]
    const text=tag?'':await blob.text()
    // A slow download must not open over another chat, task or dialog.
    if (app.project()?.id!==project || !current()) return
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    previewUrl=tag?URL.createObjectURL(blob):null
    const main=tag?`<${tag} class="preview" alt="${esc(path)}" controls src="${previewUrl}"></${tag}>`:'<pre class="preview">'+esc(text)+'</pre>'
    modal('Предпросмотр','<strong>'+esc(path)+'</strong>'+main+'<div class="actions">'+button('attach-existing','clip','Добавить в чат',path,'secondary')+button('reveal','folder','Открыть папку',project,'secondary')+'</div>','big')
    enhancePreview(project,path,blob,async()=>{if(!files.hidden)await browse()})
    $('.body>.actions',panel).insertAdjacentHTML('afterbegin',visitorButton(s,path))
  }
  panel.addEventListener('close',()=>{if(previewUrl){URL.revokeObjectURL(previewUrl);previewUrl=null}})

  async function history(project) {
    const {entries,folder}=await api('revisions',{project})
    modal('История файлов',hint('Можно вернуть файл, если он больше не менялся.')+hint(t('Резервные копии')+' · '+folder)
      +'<div class="list">'+(entries.map(r=>`<div class="row"><div><strong>${esc(r.name)}</strong><small>${esc(t(r.restored?'Восстановлен':r.deleted?'В корзине':'Изменён'))} · ${new Date(r.created).toLocaleString(locale())}</small></div>${r.restored?'':button('restore','refresh','Восстановить',project+':'+r.id,'secondary last')}</div>`).join('')||hint('Нет сохранённых версий'))+'</div>','wide')
  }
  return {
    actions:{
      'new-project':()=>modal('Добавить проект',`<form id="project-form">
        ${field('name','Название','','Мой проект','autofocus maxlength="100"')}
        ${pathField('folder','Папка проекта','','folder','Выберите папку или введите путь')}
        ${hint('Инструменты работают в этой папке. Оставьте путь пустым, чтобы создать новую.')}
        ${submit('Добавить проект')}</form>`),
      'new-chat':async id=>{
        const chat=await api('newChat',{project:id||app.project().id})
        await app.refresh()
        await app.select(chat.id)
        $('#prompt').focus()
      },
      'project':(id,el)=>folderMenu(id||app.project().id,el),
      'toggle-project':id=>{s.folded.has(id)?s.folded.delete(id):s.folded.add(id);app.renderShell()},
      'chat-menu':(id,el)=>menu(el,button('rename-chat','compose','Переименовать',id||s.id)+button('remove-chat','trash','Удалить чат',id||s.id,'danger')),
      'rename-chat':id=>rename('chat',id),'rename-project':id=>rename('project',id),
      'remove-chat':id=>remove('chat',id),'remove-project':id=>remove('project',id),
      reveal:id=>api('reveal',{project:id||app.project().id}),
      select:id=>{close();return app.select(id)},
      history,search,
      'files':()=>{
        if(files.hidden)return browse('.')
        files.hidden=true
        $('#file-toggle').setAttribute('aria-expanded','false')
      },
      browse,preview:path=>preview(path),
      restore:id=>{
        const [project,revision]=id.split(':')
        const chat=s.chats.find(c=>c.project===project).id
        app.confirm(t('Вернуть предыдущую версию?'),t('Правка будет отменена.')+' '+t('Проект')+' · '+display('project',item('project',project).name),t('Восстановить'),async()=>{
          const name=await api('restore',{id:revision,chat})
          notify(t('Восстановлен')+' · '+name)
          if(!files.hidden)await browse()
        })
      },
      support:()=>modal('Поддержать проект',`<div class="line"><img src="/mark.svg" height="42" alt=""><h3>${esc(t('Спасибо за поддержку!'))}</h3></div>`
        + (s.donation?hint('Донаты помогают развивать Free Code. Оплата на сайте автора.')+`<div class="actions"><a target="_blank" rel="noopener noreferrer" class="primary" href="${esc(s.donation)}">${esc(t('Поддержать автора'))} ↗</a></div>`
          :hint('Автор пока не добавил ссылку для донатов.'))),
    },
    forms:{
      'project-form':async(form,data)=>{
        if (!data.name.trim()&&!data.folder.trim()) throw Error(t('Укажите название или папку проекта'))
        const p=await api('newProject',{name:data.name.trim(),folder:data.folder.trim()})
        await app.refresh()
        close()
        await app.select(s.chats.find(c=>c.project===p.id).id)
      },
      'rename':async(form,data)=>{
        const {kind,id}=form.dataset
        if (data.name!==display(kind,item(kind,id).name)) await api('rename',{kind,id,name:data.name})
        await app.refresh()
        close()
      }
    },
    browse,preview
  }
}
