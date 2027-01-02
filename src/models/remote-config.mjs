import { check, choice, number, string } from '../validate.mjs'

export function profileId(value) {
  check(typeof value==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value),
    'Выберите подключение API')
  return value
}

export function remoteSettings(data,defaults) {
  const model=string(data.model,'Модель API',512).trim()
  check(!/[\x00-\x1f\x7f]/.test(model),'Укажите название модели')
  // Keep the address and credentials out of model profiles, chat history and
  // settings backups. Each request resolves the selected ID on the server.
  return {...defaults,provider:'remote',profileId:profileId(data.profileId),model,
    ...(data.cloudId!=null?{cloudId:profileId(data.cloudId)}:{}),
    capability:choice(data.capability??'medium',['basic','medium','top'],'Уровень модели'),
    temperature:number(data.temperature,0,2),
    context:Math.floor(number(data.context,1024,262144)),vision:data.vision===true}
}
