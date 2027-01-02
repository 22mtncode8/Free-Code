import { checkScreenBytes } from './screen-capture.mjs'
import { cpus, freemem, totalmem } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { allowAction, consume, profile, validId, validOwner } from './telegram-policy.mjs'
import { protect, recover, forget } from './telegram-credential.mjs'
import { library } from './models/library.mjs'
import { efforts } from '../public/choices.mjs'
import { check, string, object } from './validate.mjs'

function origin(address) {
  const url=new URL(address)
  check(url.protocol==='https:' && url.href===url.origin+'/','Укажите HTTPS-адрес сервера без пути')
  return url.origin
}

function sample() {
  const cores=cpus()
  return {
    idle:cores.reduce((n,c)=>n+c.times.idle,0),
    total:cores.reduce((n,c)=>n+Object.values(c.times).reduce((a,b)=>a+b,0),0)
  }
}

async function post(url,route,data,signal) {
  const response=await fetch(url+route,{method:'POST',redirect:'error',
    headers:{'content-type':'application/json'},body:JSON.stringify(data),
    signal:AbortSignal.any([signal,AbortSignal.timeout(route==='/poll'?75000:20000)])})
  if (!response.ok) throw Object.assign(Error('Telegram HTTP '+response.status),{status:response.status})
  return response.json()
}

export class Telegram {
  constructor(api,request=post) {
    this.api=api
    this.store=api.store
    this.request=request
    this.events=new Map()
    const saved=this.store.get('telegram')
    if(saved?.version===2 && saved.ref && !saved.token) this.ready=this.restore(saved)
    else if(saved) {
      this.store.set('telegram',null)
      this.error='Старая привязка отключена. Запросите новый код после обновления сервера.'
      this.audit('connection','legacy')
    }
  }
  audit(action,result) {
    const rows=this.store.get('telegramAudit')||[]
    this.store.set('telegramAudit',[{time:Date.now(),action,result},...rows.slice(0,49)])
  }
  async restore(saved) {
    const controller=this.connecting=new AbortController()
    try {
      const {id,url,owner,ref}=saved
      check(validId(id) && validOwner(owner) && origin(url)===url,'Старая привязка')
      const token=await recover(this.store,saved,controller.signal)
      controller.signal.throwIfAborted()
      check(validId(token),'Не удалось прочитать ключ Telegram')
      this.start({id,url,owner,ref,token,access:profile(this.store,saved.access),session:crypto.randomUUID()})
    } catch {
      if(!controller.signal.aborted) {
        this.error='Не удалось восстановить ключ Telegram. Выполните привязку заново.'
        this.store.set('telegram',null)
        this.audit('connection','blocked')
        const removed=await forget(this.store,saved.ref)
        if(!removed && !controller.signal.aborted) this.error+=' Не удалось удалить локальный файл ключа.'
      }
    } finally { if(controller===this.connecting) this.connecting=null }
  }
  save() {
    const {id,owner,url,ref,access}=this.device
    this.store.set('telegram',ref?{version:2,id,owner,url,ref,access}:null)
  }
  start(device) {
    this.stop()
    this.chat=null
    this.models=null
    this.error=null
    this.device=device
    this.controller=new AbortController()
    this.previous=sample()
    this.poll(this.controller.signal)
  }
  status() {
    const {id,url,owner,code,expires,access,session,ref}=this.device||{}
    const pending=this.api.agent?.approvals?.pending
    for(const id of this.events.keys()) if(!pending?.has(id)) this.events.delete(id)
    return {url,device:id,owner,code:owner?undefined:code,expires,access,linked:!!session,
      online:Date.now()-this.seen<80000,persistent:!!ref,error:this.error,
      projects:session?this.store.projects().map(({id,name})=>({id,name})):[],
      audit:this.store.get('telegramAudit')||[],events:[...this.events.values()],updated:this.updated}
  }
  async pair(address) {
    check(!this.device && !this.connecting,'Сначала отключите компьютер')
    const url=origin(address)
    const controller=this.connecting=new AbortController()
    try {
      const {id,token,code,expires}=await this.request(url,'/pair',{name:'Free Code · '+crypto.randomUUID().slice(0,6),protocol:2},controller.signal)
      controller.signal.throwIfAborted()
      check(validId(id) && validId(token) && /^\d{10}$/.test(code) && Number.isSafeInteger(expires) &&
        expires>Date.now() && expires<=Date.now()+310000,'Ошибка привязки')
      this.start({id,token,code,expires,url})
      return this.status()
    } finally { if(controller===this.connecting) this.connecting=null }
  }
  async confirm(owner,id) {
    const d=this.device
    check(d?.code && d.id===id && validOwner(owner) && d.owner===owner && d.expires>Date.now() && !d.confirming,
      'Проверьте номер владельца, устройство и срок кода')
    d.confirming=true
    const signal=this.controller.signal
    const ref=await protect(this.store,d,signal).catch(()=>undefined)
    if(signal.aborted || d.expires<=Date.now() || d.owner!==owner) {
      await forget(this.store,ref)
      throw Error('Привязка прервана')
    }
    const access=profile(this.store)
    this.start({id,owner,ref,url:d.url,token:d.token,access,session:crypto.randomUUID()})
    this.save()
    this.audit('connection','confirmed')
    return this.status()
  }
  access(input) {
    check(this.device?.session,'Сначала подтвердите ID')
    const access=profile(this.store,input)
    this.start({...this.device,access,session:crypto.randomUUID()})
    this.save()
    this.audit('access','changed')
    return this.status()
  }
  stop() {
    clearTimeout(this.timer)
    this.timer=undefined
    this.connecting?.abort()
    this.controller?.abort()
    this.events.clear()
    this.busy=false
    this.result=null
    this.checkResult=null
    this.seen=0
    this.device=null
  }
  async disconnect() {
    const device=this.device
    const ref=device?.ref || this.store.get('telegram')?.ref
    this.stop()
    this.store.set('telegram',null)
    this.audit('connection','revoked')
    this.error=null
    const removed=await forget(this.store,ref)
    if(device) await this.request(device.url,'/unpair',{id:device.id,token:device.token},AbortSignal.timeout(6000))
      .catch(()=>{if(!this.device) this.error='На ПК доступ отозван. Сервер не подтвердил удаление привязки.'})
    if(!removed && !this.device) this.error=(this.error || 'На ПК доступ отозван.')+' Не удалось удалить локальный файл ключа.'
    return this.status()
  }
  async state() {
    const {owner,session,access}=this.device
    const base={owner,session,access,busy:!!this.busy,waiting:this.status().events.length>0}
    const projects=this.store.projects().filter(p=>p.id===access.project).map(({id,name})=>({id,name}))
    if(!projects.length) return {owner,session,busy:false}
    const chats=this.store.chats().filter(c=>c.project===access.project).map(({id,name,project})=>({id,name,project}))
    this.chat=(chats.find(c=>c.id===this.chat)||chats[0])?.id
    const next=sample(),prev=this.previous
    this.previous=next
    const cpu=Math.round(100*(1-(next.idle-prev.idle)/Math.max(1,next.total-prev.total)))
    const state={...base,projects,chats,chat:this.chat,project:access.project,
      cpu:Math.max(0,Math.min(100,cpu)),ram:Math.round(100*(1-freemem()/totalmem()))}
    if(access.settings) {
      if (!this.models || Date.now()>this.reload) {
        const {models}=await library(this.store)
        if(this.device?.session!==session) return {}
        this.models=models.filter(m=>m.ready && m.role!=='image')
        this.reload=Date.now()+60000
      }
      Object.assign(state,{efforts:efforts.map(([id])=>id),effort:this.store.config().effort,
        models:this.models.map(({id,name})=>({id,name})),model:this.models.find(m=>m.roles.includes('default'))?.id})
    }
    return state
  }
  async poll(signal) {
    const device=this.device
    if(!device || signal.aborted || this.controller?.signal!==signal) return
    const {id,token,url}=device
    try {
      if(device.expires<=Date.now()) return this.invalidate('Срок кода истёк. Запросите новый.')
      // Probe using no personal state on restore, before any results or metadata.
      const state=device.session && device.verified?await this.state():{}
      signal.throwIfAborted()
      // Approval can precede this poll by seconds, or by a network outage.
      // Recheck on every retry before passing any approved content to the relay.
      if(this.result && this.checkResult) {
        try { this.checkResult() } catch {
          this.audit(this.result.action,'blocked')
          this.result=null
          this.checkResult=null
        }
      }
      const result=this.result
      const response=await this.request(url,'/poll',{id,token,state,result},signal)
      signal.throwIfAborted()
      if(response.protocol!==2 || response.device!==id || (response.linked && !validOwner(response.owner)) ||
        (device.owner && (!response.linked || response.owner!==device.owner))) {
        return this.invalidate('Проверьте владельца и обновите сервер Telegram до протокола 2.')
      }
      this.seen=Date.now()
      if(result===this.result) {
        this.result=null
        this.checkResult=null
      }
      if(!response.linked) return
      device.owner=response.owner
      device.verified=true
      if(!device.session || !state.session || !response.command) return
      const command=response.command
      if(!consume(this.store,device,command)) return this.audit('command','blocked')
      const {action}=command
      if(this.busy) return this.audit(action,'blocked')
      this.busy=true
      this.audit(action,'started')
      let checkResult
      this.job=this.execute(command,signal,check=>{checkResult=check}).then(result=>{
        if(!signal.aborted) {
          this.audit(action,'completed')
          this.result={id:command.id,action,...result}
          this.checkResult=checkResult
        }
      }).catch(()=>{
        if(!signal.aborted) {
          this.audit(action,'blocked')
          this.result={id:command.id,action,text:'Команда не выполнена. Проверьте права телефона и чат на ПК.'}
        }
      }).finally(()=>{
        if(!signal.aborted) {
          this.busy=false
          this.events.clear()
          this.updated=Date.now()
        }
      })
    } catch (error) {
      if(!signal.aborted && error.status===401) this.invalidate('Сервер отозвал привязку.')
    } finally {
      if(!signal.aborted && this.device===device) {
        clearTimeout(this.timer)
        this.timer=setTimeout(()=>this.poll(signal),3000)
        this.timer.unref()
      }
    }
  }
  invalidate(error) {
    const ref=this.device?.ref
    this.stop()
    this.store.set('telegram',null)
    this.error=error
    this.audit('connection','blocked')
    void forget(this.store,ref)
  }
  async execute({action,value},signal,onRelease=()=>{}) {
    signal.throwIfAborted()
    const store=this.store
    const {access,owner}=this.device
    const allowed=allowAction(store,access,action,value,this.chat)
    const send=event=>{
      if(signal.aborted) return
      if (event.type==='approval') this.events.set(event.id,{...event,remote:true,owner})
      if (event.type==='message') this.updated=Date.now()
    }
    if (action==='createProject' || action==='createChat') {
      const creatingProject=action==='createProject'
      const input=creatingProject?{name:value}:object(JSON.parse(value))
      const name=string(input.name,'Название',100).trim()
      signal.throwIfAborted()
      if (creatingProject) {
        // Only Free Code chooses the directory. A project name is never a path.
        const project=await store.createProject(name)
        signal.throwIfAborted()
        access.project=project.id
        this.save()
        this.chat=store.chats().find(chat=>chat.project===project.id).id
      } else {
        check(input.project===allowed.id,'Проект не разрешён для телефона')
        const project=store.project(input.project)
        const chat=store.createChat(project.id)
        store.rename('chat',chat.id,name)
        this.chat=chat.id
      }
      return {text:(creatingProject?'Проект создан · ':'Чат создан · ')+name}
    } else if (action==='chat') this.chat=store.chat(value).id
    else if (action==='project') {
      store.project(value)
      this.chat=store.chats().find(c=>c.project===value)?.id
    } else if (action==='effort') {
      check(efforts.some(([id])=>id===value),'Усилие')
      store.configure({effort:value})
    } else if (action==='model') {
      const model=this.models?.find(m=>m.id===value)
      check(model,'Модель')
      const original=store.config()
      const args={model:model.name,folderId:model.folderId}
      await this.api.agent.approvals.ask({call:{tool:'telegram.model',args},permissions:[],chat:this.chat,root:allowed.root},send,signal)
      signal.throwIfAborted()
      allowAction(store,access,action,value,this.chat)
      const current=store.config()
      check(isDeepStrictEqual(original.model,current.model) && isDeepStrictEqual(original.routing,current.routing),
        'Модель на ПК изменилась. Выберите заново.')
      await this.api.stream({op:'activateLocal',id:value,folderId:model.folderId},()=>{},signal)
      this.models=null
    } else {
      check(action==='task'||action==='screenshot','Команда')
      const shot=action==='screenshot'
      const chat=this.chat
      const row=store.chat(chat)
      const root=store.project(row.project).root
      const original=store.projectConfig(row.project)
      const validateRelease=()=>{
        signal.throwIfAborted()
        const project=allowAction(store,access,action,value,chat)
        const current=store.projectConfig(row.project)
        check(project.id===row.project && project.root===root && current.permissions.read!=='deny' &&
          (!shot || current.permissions.screen!=='deny') && isDeepStrictEqual(original.model,current.model) &&
          isDeepStrictEqual(original.routing,current.routing),'Доступ запрещён')
      }
      const release=async args=>{
        validateRelease()
        await this.api.agent.approvals.ask({call:{tool:'telegram.send',args},permissions:['read'],chat,root},send,signal)
        validateRelease()
        onRelease(validateRelease)
      }
      let reply
      try {
        const input={op:'run',chat,text:value,telegram:true,telegramScreenshots:access.screenshots}
        if (shot) {
          input.text='Пришли скриншот рабочего стола'
          input.action={tool:'desktop.screenshot',args:{output:'screen-'+crypto.randomUUID()+'.png'}}
        }
        await this.api.stream(input,event=>{
          send(event)
          if (event.type==='message' && event.message.role!=='user') reply=event.message
        },signal)
        signal.throwIfAborted()
        if (shot) {
          if (reply?.detail.tool==='plugin.install') return {text:'Включите плагин «Рабочий стол» на ПК и повторите запрос.'}
          check(reply?.detail.tool==='desktop.screenshot' && !reply.detail.failed && reply.detail.path,'Нет снимка')
          check(store.config().permissions.read!=='deny' && store.config().permissions.screen!=='deny','Доступ запрещён')
          // Only the fresh PNG from this paired device's dedicated button is shared.
          signal.throwIfAborted()
          const {data,type}=await this.api.preview({project:row.project,path:reply.detail.path})
          check(type==='image/png' && data.length<=9500000,'Размер PNG')
          checkScreenBytes(input,data)
          await release({image:reply.detail.path})
          check(store.config().permissions.screen!=='deny','Доступ запрещён')
          return {image:data.toString('base64'),text:'Снимок готов'}
        }
        if(reply?.role!=='assistant') return {text:reply?.detail.failed?'Ошибка выполнения. См. чат на ПК.':'Готово. См. чат на ПК.'}
        const text=reply.content.slice(0,3900)
        await release({text})
        return {text}
      } finally {
        if(!signal.aborted) this.events.clear()
      }
    }
    return {text:'Готово'}
  }
}
