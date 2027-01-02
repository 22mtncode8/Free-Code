import {createHmac,timingSafeEqual} from 'node:crypto'

export function requireValue(ok,message='Доступ закрыт',status=403) {
  if(!ok) throw Object.assign(Error(message),{status})
}
export const userId=value=>Number.isSafeInteger(value) && value>0
const nonce=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{16,128}$/.test(value)
export function identify(data,token,now=Date.now()) {
  const values=new URLSearchParams(data)
  const hash=values.get('hash')
  requireValue(new Set(values.keys()).size===values.size)
  values.delete('hash')
  values.sort()
  const key=createHmac('sha256','WebAppData').update(token).digest()
  const expected=createHmac('sha256',key).update([...values].map(([k,v])=>k+'='+v).join('\n')).digest()
  const age=now/1000-Number(values.get('auth_date'))
  requireValue(/^[0-9a-f]{64}$/.test(hash) && timingSafeEqual(expected,Buffer.from(hash,'hex')) && age>=-30 && age<3600)
  const user=JSON.parse(values.get('user'))?.id
  requireValue(userId(user))
  if(values.has('chat_type')) requireValue(['private','sender'].includes(values.get('chat_type')))
  if(values.has('chat')) {
    const chat=JSON.parse(values.get('chat'))
    requireValue(chat?.type==='private' && chat.id===user)
  }
  return user
}

export function paired(id,owner,state) {
  const answer={protocol:2,linked:!!owner,device:id,owner}
  if(!owner || !state?.session) return {answer,active:false}
  requireValue(state.owner===owner && nonce(state.session),'Подтвердите ID владельца на ПК',401)
  return {answer,active:true}
}
export function fresh(created,now) {
  return Number.isSafeInteger(created) && created>=now-90000 && created<=now+10000
}
export function fromMini(input,user,now) {
  if (!input.action || input.action==='status') return
  requireValue(nonce(input.requestId) && fresh(input.created,now) && nonce(input.device),'Обновите панель')
  return {id:user+'-'+input.requestId,device:input.device,session:input.session}
}
export function envelope(id,owner,device,state,action,value,now,source) {
  requireValue(userId(owner) && state?.owner===owner && nonce(state.session),'Подтвердите подключение в Free Code')
  requireValue(!source || (source.device===device && source.session===state.session),'Изменился компьютер или сеанс. Обновите панель.')
  requireValue(['model','chat','project','createProject','createChat','effort','task','screenshot'].includes(action) &&
    typeof value==='string' && value.length<=64000,'Неизвестная команда')
  return {id,owner,device,session:state.session,created:now,expires:now+90000,action,value}
}
