import { paths } from './paths.mjs'
import { check, number } from './validate.mjs'
import { playBrowser } from './diagnostics/browser.mjs'
import { checkEntry, serveGame } from './diagnostics/local.mjs'

const denied='Проверьте разрешения проекта'
const missing='Укажите локальный HTML в папке игры'
const tools=new Set(['files.create','code.edit'])
const canRead=(store,project,chat,root,confirmation)=>{
  const config=store.config()
  return config.mode!=='chat' && store.get('installed').includes('files') &&
    (config.permissions.read==='allow' || confirmation && config.permissions.read==='ask') &&
    store.chat(chat).project===project && store.project(project).root===root
}

function canCapture(config,confirmed) {
  return config.mode==='agent' && ['browser','web','launch'].every(key=>
    config.permissions[key]==='allow' || confirmed && config.permissions[key]==='ask')
}

// Links and screenshots are session data. Neither the chat database nor the
// model receives preview keys. A separate origin isolates each served site.
export class SitePreviews {
  constructor(store) {
    this.store=store
    this.entries=new Map()
    this.closed=false
  }

  async open({chat,seq,capture=false,confirmed=false},signal) {
    const store=this.store
    check(!this.closed && typeof confirmed==='boolean' && typeof capture==='boolean',denied)
    signal.throwIfAborted()
    const {project}=store.chat(chat)
    const {root}=store.project(project)
    const [message]=store.messages(chat,1,number(seq,1,Number.MAX_SAFE_INTEGER-1)+1)
    check(message?.seq===seq && message.role==='tool' && !message.detail.failed &&
      tools.has(message.detail.tool) && typeof message.detail.path==='string',missing)
    const entry=checkEntry(message.detail.path)
    const permitted=()=>canRead(store,project,chat,root,confirmed)
    check(permitted() && (!capture || canCapture(store.config(),confirmed)),denied)
    const files=paths(root)
    await files.input(entry)
    const key=JSON.stringify([chat,entry])
    let item=this.entries.get(key)
    if (!item || !item.allowed()) {
      if (item) await this.drop(key)
      const lifetime=new AbortController()
      const current={...files,root,signal:lifetime.signal}
      const site=await serveGame(current,entry,{shared:true,permitted})
      if (this.closed || signal.aborted || this.entries.has(key)) {
        await site.close()
        signal.throwIfAborted()
        item=this.entries.get(key)
        check(item && !this.closed,denied)
      } else {
        item={site,allowed:permitted,lifetime,project}
        this.entries.set(key,item)
      }
    }
    while (this.entries.size>12) await this.drop(this.entries.keys().next().value)
    clearTimeout(item.timer)
    item.timer=setTimeout(()=>this.drop(key).catch(()=>{}),60*60*1000)
    item.timer.unref?.()
    const result={url:item.site.url,entry}
    if (capture) {
      const current={...files,root,settings:store.config().paths,home:store.home,chatId:chat,
        signal:AbortSignal.any([signal,item.lifetime.signal])}
      check(permitted() && canCapture(store.config(),confirmed),denied)
      const snapshot=await playBrowser({entry,keys:[],waitMs:450},current,true)
      current.signal.throwIfAborted()
      check(permitted() && canCapture(store.config(),confirmed),denied)
      if (snapshot.screenshot) result.screenshot=snapshot.screenshot
      else result.warning=snapshot.summary
    }
    return result
  }

  async drop(key) {
    const item=this.entries.get(key)
    if (item) {
      this.entries.delete(key)
      clearTimeout(item.timer)
      item.lifetime.abort()
      await item.site.close()
    }
  }

  async clear(project) {
    await Promise.all([...this.entries].filter(([,item])=>!project || item.project===project).map(([key])=>this.drop(key)))
  }

  async close() {
    this.closed=true
    await this.clear()
  }
}
