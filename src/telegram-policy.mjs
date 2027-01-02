import {check,object} from './validate.mjs'

const actions=['model','chat','project','createProject','createChat','effort','task','screenshot']
export const knownAction=name=>actions.includes(name)
export const validOwner=value=>Number.isSafeInteger(value) && value>0
export const validId=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)

export function phoneRequiresApproval(permissions) {
  // A new permission category is sensitive until explicitly reviewed.
  return permissions.some(name=>name!=='read')
}

export function profile(store,input={}) {
  object(input)
  const project=input.project || ''
  if (project) store.project(project)
  return {project,tasks:!!project && input.tasks===true,create:!!project && input.create===true,
    settings:!!project && input.settings===true,screenshots:!!project && input.screenshots===true}
}

export function allowAction(store,access,action,value,chat) {
  check(access?.project && knownAction(action),'Выберите проект и права телефона в Free Code')
  const project=store.project(access.project)
  const same=id=>check(id===project.id,'Проект не разрешён для телефона')
  switch(action) {
    case 'chat': same(store.chat(value).project); break
    case 'project': same(value); break
    case 'createChat':
    case 'createProject': check(access.create,'Создание отключено'); break
    case 'model':
    case 'effort': check(access.settings,'Смена настроек отключена'); break
    case 'task':
    case 'screenshot':
      same(store.chat(chat).project)
      check(action==='task'?access.tasks:access.screenshots,'Действие отключено на ПК')
  }
  return project
}

// Mark before execution. New sessions also invalidate queued commands at restart.
export function consume(store,device,command,now=Date.now()) {
  const {id,owner,session,created,expires,action,value}=command
  if(!device?.session || device.session!==session || !validOwner(owner) || device.owner!==owner ||
    command.device!==device.id || !validId(id) || !knownAction(action) || typeof value!=='string' || value.length>64000 ||
    !Number.isSafeInteger(created) || !Number.isSafeInteger(expires) ||
    created>now+10000 || expires<=now || expires<=created || expires-created>90000) return false
  const kept=(store.get('telegramSeen')||[]).filter(row=>row.expires>now)
  if(kept.length>=256 || kept.some(row=>row.id===id)) return false
  store.set('telegramSeen',[...kept,{id,expires}])
  return true
}
