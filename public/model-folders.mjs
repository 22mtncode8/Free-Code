import { $, api, esc, failure, fmtSize, icon, notify } from './ui.mjs'
import { t } from './i18n.mjs'

export function folderMenu(data,selected=data.folderId,{omit,title='Папка загрузки'}={}) {
  if (!data.folders) return ''
  const options=data.folders.filter(f=>f.id!==omit).map(f=>{
    const note=f.online?fmtSize(f.free,false,true)+' '+t('свободно'):t('Диск недоступен')
    return '<option value="'+esc(f.id)+'"'+(f.id===selected?' selected':'')+(f.online?'':' disabled')+'>'
      +esc((f.id===data.defaultFolder?'★ ':'')+f.path+' · '+note)+'</option>'
  }).join('')
  return '<div class="model-folders"><label>'+esc(t(title))
    +'<select name="folderId" dir="ltr" required>'+(options||'<option value="">'+esc(t('Выберите другую папку'))+'</option>')+'</select></label>'
    +'<button type="button" class="secondary" data-folder-picker title="'+esc(t('Выбрать папку'))+'">'
    +icon('folder',16)+esc(t('Выбрать'))+'</button></div>'
}

export function bindFolder(root,onPick) {
  const box=$('[data-folder-picker]',root)
  if (!box) return
  const select=$('[name=folderId]',root)
  select.addEventListener('change',()=>Promise.resolve(onPick(select.value)).catch(failure))
  box.onclick=async()=>{
    box.disabled=true
    try {
      const id=await api('addModelFolder')
      if (id && box.isConnected) await onPick(id)
    } catch (error) { failure(error) }
    finally { box.disabled=false }
  }
}

export async function saveFolder(id) {
  await api('defaultModelFolder',{folderId:id})
  notify('Папка загрузки сохранена')
}
