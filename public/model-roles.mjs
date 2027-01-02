// Capability describes the accepted data. User permissions are evaluated separately.
export const roleNames={
  default:'Чат',analysis:'Планирование и анализ',code:'Программирование',vision:'Зрение',
  generateImage:'Создание изображений',editImage:'Редактирование изображений',background:'Удаление фона',
  tts:'Озвучка',asr:'Распознавание речи',generateVideo:'Генерация видео',videoAnalysis:'Анализ для монтажа'
}
export const languageRoles=['default','analysis','code','vision']
export const mediaRoles=Object.keys(roleNames).filter(role=>!languageRoles.includes(role))
export const acceptsRole=(entry,role)=>Object.hasOwn(roleNames,role) && Array.isArray(entry?.roles) &&
  entry.roles.includes(role) && (languageRoles.includes(role)?entry.kind==='language':entry.kind==='media')

export function requireRole(entry,role) {
  if (!acceptsRole(entry,role)) throw Error('Несовместимая модель · '+(entry?.name||'нет назначения')+' → '+(roleNames[role]||'неизвестная задача'))
  if (role==='vision' && !entry.profile?.vision) throw Error('Модель не принимает изображения')
}
