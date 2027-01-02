// Save only data that can come from the composer. Never replay a saved
// plugin action, approval, model setting or checkpoint as a queued message.
const key='free-code-queue-v1'
const path=value=>typeof value==='string' && value.length>0 && value.length<=2048 &&
  !value.split(/[\\/]/).some(part=>!part || part==='.' || part==='..' || /[:\x00-\x1f]/.test(part))
const validText=value=>typeof value==='string' && value.trim() && value.length<=64000

export function creationTarget({create,website}) {
  if (!create) return
  return website===true && /\.html?$/i.test(create)?{path:create,website:true}:{path:create}
}

function entry(data,chats) {
  if (!data || !chats.some(c=>c.id===data.chat && c.project===data.project) ||
      typeof data.id!=='string' || !/^[a-z0-9-]{1,60}$/i.test(data.id) || !validText(data.text) ||
      !Array.isArray(data.files) || data.files.length>6 || !data.files.every(path) ||
      (data.skill!==undefined && (typeof data.skill!=='string' || data.skill.length>180)) ||
      (data.create!==undefined && !path(data.create))) return
  const {id,chat,project,text,files,skill,create}=data
  return {id,chat,project,text,files:[...files],skill,create,...(creationTarget(data)?.website?{website:true}:{})}
}

export class MessageQueue {
  items=[]
  paused=new Set()

  constructor(storage,chats) {
    this.storage=storage
    let list
    try { list=JSON.parse(storage.getItem(key)) } catch {}
    if (!Array.isArray(list)) return
    const ids=new Set()
    for (const raw of list) {
      const item=entry(raw,chats)
      if (!item || ids.has(item.id)) continue
      ids.add(item.id)
      this.items.push(item)
      // Reload closes the previous stream. Never infer that its work
      // succeeded, or automatically dispatch stored text at startup.
      this.paused.add(item.chat)
    }
    this.save()
  }
  save() {
    if (this.items.length) this.storage.setItem(key,JSON.stringify(this.items))
    else this.storage.removeItem(key)
  }
  prune(chats) {
    if (!this.items.length) return
    const valid=this.items.filter(item=>chats.some(c=>c.id===item.chat && c.project===item.project))
    if (valid.length===this.items.length) return
    this.items=valid
    this.save()
  }
  list(chat) {
    return this.items.filter(item=>item.chat===chat)
  }
  find(chat,id) {
    return this.items.find(item=>item.chat===chat && item.id===id)
  }
  add(row,draft) {
    const next=entry({...draft,chat:row.id,project:row.project,id:crypto.randomUUID()},[row])
    if (!next) throw Error('Проверьте текст и вложения')
    this.items.push(next)
    try { this.save() }
    catch {
      this.items.pop()
      throw Error('Очередь заполнена')
    }
    return next
  }
  remove(chat,id) {
    this.items=this.items.filter(item=>item.chat!==chat || item.id!==id)
    if (!this.list(chat).length) this.paused.delete(chat)
    this.save()
  }
  edit(chat,id,text) {
    const item=this.find(chat,id)
    if (!item || !validText(text)) throw Error('Проверьте текст и вложения')
    const previous=item.text
    item.text=text
    try { this.save() }
    catch { item.text=previous; throw Error('Очередь заполнена') }
  }
  prioritize(chat,id) {
    const item=this.find(chat,id)
    if (!item) return
    this.items.splice(this.items.indexOf(item),1)
    this.items.unshift(item)
    this.paused.delete(chat)
    this.save()
    return item
  }
}
