import {createHash} from 'node:crypto'
import {history,metadata,fileHash,restoreTask,restoreEditedText} from './plugins/development.mjs'
import {readSmall,splitPath} from './paths.mjs'
import {check} from './validate.mjs'
import {journalStatus,taskSteps} from './task-journal.mjs'
import {lineDiff,inverseEdit} from './history-diff.mjs'

const key=name=>{
  const normalized=splitPath(name).join('/')
  return process.platform==='win32'?normalized.toLowerCase():normalized
}
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')

function taskScope(db,chat,seq) {
  const request=db.prepare(`SELECT seq,created FROM messages WHERE chat=? AND role='user' AND seq<=?
    AND EXISTS(SELECT 1 FROM messages WHERE chat=? AND seq=?) ORDER BY seq DESC LIMIT 1`).get(chat,seq,chat,seq)
  check(request,'Задача не найдена в этом чате')
  const rows=db.prepare(`SELECT e.revision FROM task_edits e JOIN task_steps s ON s.id=e.step
    WHERE s.task=? ORDER BY e.rowid`).all(request.seq)
  // 0.7.x stores only chat receipts. Keep them usable after upgrading and
  // include any missing receipts when a legacy task is continued.
  const legacy=db.prepare(`SELECT json_extract(detail,'$.revision') AS revision FROM messages
    WHERE chat=? AND role='tool' AND seq>? AND seq<coalesce(
      (SELECT min(seq) FROM messages WHERE chat=? AND role='user' AND seq>?),9223372036854775807)
    AND json_extract(detail,'$.revision') IS NOT NULL ORDER BY seq`).all(chat,request.seq,chat,request.seq)
  const recorded=new Set(rows.map(r=>r.revision))
  const ids=new Set([...legacy.filter(r=>!recorded.has(r.revision)),...rows].map(r=>r.revision))
  return {seq:request.seq,created:request.created,ids:[...ids]}
}

async function current(ctx,name) {
  try {return await fileHash(ctx,name)}
  catch(e) {if(e.code==='ENOENT') return null;throw e}
}

// One logical row per path, even if a model edited it repeatedly. A rename
// joins the two paths so partial undo can never split a move.
async function inspect(store,ctx,seq,{merges=false}={}) {
  const scope=taskScope(store.db,ctx.chatId,seq)
  const folder=scope.ids.length?await history(ctx):null
  const files=new Map(),records=[]
  function touch(name,before,after,backup,output,id) {
    const k=key(name)
    let row=files.get(k)
    if(!row) {
      row={name,before,backup,status:'ready',ids:[]}
      files.set(k,row)
    } else if(row.after!==before) row.status='interleaved'
    row.onlyEdits=(row.onlyEdits??true) && !!backup && !!output
    row.ids.push(id)
    row.after=after
    row.output=output
    return row
  }
  let restored=0
  for(const id of scope.ids) {
    ctx.signal?.throwIfAborted()
    const info=await metadata(folder,id)
    if(info.restored) {restored++;continue}
    const {name,to,hash,beforeHash,newFile}=info
    if(to) {
      const from=touch(name,hash,null,null,null,id)
      const target=touch(to,null,hash,null,null,id)
      from.movedTo=to
      target.movedFrom=name
    } else {
      const backup=newFile?null:id+'.bak'
      let initial=null
      if(backup) {
        initial=digest(await readSmall(await folder.input(backup),8*1024*1024))
        check(!beforeHash || initial===beforeHash,'Резервная копия повреждена')
      }
      touch(name,initial,hash,backup,hash?id+'.after':null,id)
    }
    records.push({id,name,to})
  }
  for(const row of files.values()) {
    try {
      row.current=await current(ctx,row.name)
      if(row.current!==row.after && row.status==='ready') {
        row.status='changed'
        if(merges && row.onlyEdits && row.current) {
          const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
          const text=async(file,expected)=>{
            const data=await readSmall(file,2*1024*1024)
            check(!data.includes(0) && digest(data)===expected,'Изменённый файл недоступен')
            return decoder.decode(data)
          }
          try {
            const before=await text(await folder.input(row.backup),row.before)
            const after=await text(await folder.input(row.output),row.after)
            const content=await text(await ctx.input(row.name),row.current)
            const merged=inverseEdit(before,after,content)
            if(merged!==null) {
              row.merge={content,merged}
              row.status='separate'
            }
          } catch {ctx.signal?.throwIfAborted()}
        }
      }
    } catch {
      ctx.signal?.throwIfAborted()
      row.status='unavailable'
    }
  }
  const blocked=new Set([...files].filter(([,row])=>row.status!=='ready').map(([k])=>k))
  let count
  do {
    count=blocked.size
    for(const {name,to} of records) if(to && (blocked.has(key(name)) || blocked.has(key(to)))) {
      blocked.add(key(name));blocked.add(key(to))
    }
  } while(count!==blocked.size)
  for(const k of blocked) if(files.get(k).status==='ready') files.get(k).status='linked'
  const safe=records.filter(r=>!blocked.has(key(r.name))).reverse().map(r=>r.id)
  const ticket=digest(JSON.stringify([...files.values()].map(row=>[row.name,row.current,row.status,row.ids])))
  return {scope,files,folder,safe,restored,blocked,ticket}
}

export async function taskHistory(store,ctx,seq) {
  const {scope,files,safe,restored,ticket}=await inspect(store,ctx,seq,{merges:true})
  const run=journalStatus(store.db,scope.seq)
  return {seq:scope.seq,created:scope.created,status:run?.status||'legacy',steps:taskSteps(store.db,scope.seq),restored,
    ticket,safeCount:safe.length,files:[...files.values()].map(({name,before,after,status,movedFrom,movedTo})=>({
      name,status,movedFrom,movedTo,kind:movedFrom||movedTo?'move':before===after?'same':before===null?'create':after===null?'delete':'edit'
    }))}
}

export async function taskDiff(store,ctx,seq,name) {
  const {files,folder}=await inspect(store,ctx,seq)
  const row=files.get(key(name))
  check(row,'Нет такого файла в задаче')
  if(row.movedFrom || row.movedTo) return {notice:'Перенос файла. Содержимое не сравнивается.'}
  if(row.before===row.after) return {notice:'Исходное и итоговое содержимое совпадают.'}
  const limit=2*1024*1024
  async function bytes(expected,file,latest) {
    if(!expected) return Buffer.alloc(0)
    let source
    try {source=await folder.input(file)}
    catch(e) {
      if(!latest || e.code!=='ENOENT') throw e
      // Legacy versions have no .after snapshot. Never display a later
      // manual edit as the result of this task.
      check(row.status==='ready','В этой старой версии нет снимка результата.')
      source=await ctx.input(row.name)
    }
    const data=await readSmall(source,limit)
    check(digest(data)===expected,'Содержимое версии изменилось')
    return data
  }
  const before=await bytes(row.before,row.backup,false)
  const after=await bytes(row.after,row.output,true)
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
  const binary={notice:'Для двоичного файла доступна только сводка изменений.'}
  if(before.includes(0) || after.includes(0)) return binary
  let a,b
  try {a=decoder.decode(before);b=decoder.decode(after)} catch {return binary}
  return lineDiff(a,b)
}

export async function undoTask(store,ctx,seq,{safeOnly=false,expected,ticket,merge=false}={}) {
  if(!safeOnly && expected===undefined && !merge && !ticket) {
    const {ids}=taskScope(store.db,ctx.chatId,seq)
    return restoreTask(ctx,ids.reverse())
  }
  const plan=await inspect(store,ctx,seq,{merges:!!ticket})
  if(ticket || merge) check(plan.ticket===ticket,'После просмотра файлы изменились. Сверьте версии ещё раз.')
  const {safe,files,blocked}=plan
  const names=[...files.values()].filter(row=>row.status==='ready' || (merge && row.merge)).map(row=>row.name)
  if(expected!==undefined) check(Array.isArray(expected) && expected.length===names.length && expected.every((name,i)=>name===names[i]),
    'Список изменился. Откройте историю ещё раз.')
  check(safeOnly || !blocked.size,'Есть конфликты. Сверьте изменения перед отменой.')
  check(names.length,'Нет файлов, которые можно безопасно отменить')
  // Recheck the selected group under the write lock before applying undo.
  const restored=safe.length?await restoreTask(ctx,safe):[]
  if(merge) for(const row of files.values()) if(row.merge) {
    try {
      restored.push(await restoreEditedText(ctx,row.name,row.merge.content,row.merge.merged,row.ids))
    } catch(error) {
      throw Error(error.message+' Уже восстановлено файлов: '+restored.length,{cause:error})
    }
  }
  return restored
}

export async function verifyResume(store,ctx,seq) {
  const {blocked,restored}=await inspect(store,ctx,seq)
  if(blocked.size || restored) throw Object.assign(Error(
    'После остановки изменены или восстановлены файлы. Сверьте изменения и начните новую задачу.'),{stalled:true})
}
