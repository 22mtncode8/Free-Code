import { plugins as dev } from './plugins/development.mjs'
import { navigatorPlugin } from './plugins/navigator.mjs'
import { qualityPlugin } from './plugins/quality.mjs'
import { layoutPlugin } from './plugins/layout.mjs'
import { designPlugins } from './plugins/design-sources.mjs'
import { plugins as workbench } from './plugins/workbench/index.mjs'
import { plugins as media } from './plugins/media/index.mjs'
import { permissions } from './settings.mjs'
import { check } from './validate.mjs'

export const telegramGuide='Нажмите «Подключить телефон», затем «Получить код». Отправьте 10 цифр в личный чат @freecodemanagerbot в течение пяти минут. Для своего сервера выберите своего бота.\n\nСверьте числовой ID в ответе бота с ID в Free Code. Подтвердите его на ПК, выберите один проект и разрешите нужные действия. По умолчанию виден только статус. Отправьте /start в личный чат.\n\nСервер видит названия выбранного проекта и чатов, ваши запросы и разрешённые ответы. Для снимков в Windows установите «Рабочий стол». Съёмка и передача требуют подтверждений на ПК. Чтобы отозвать доступ и остановить ожидающие команды, нажмите «Отключить и остановить».'
const telegram={
  id:'telegram',name:'Управление с телефона',icon:'phone',category:'Компьютер',
  description:'Telegram · Задачи, проекты, чаты, нагрузка ПК и снимки экрана с телефона.',
  instructions:'Покажи инструкцию по подключению. Не запрашивай токен или одноразовый код в чате Free Code.',
  tools:[{name:'telegram.guide',description:'Показать инструкцию подключения к Telegram.',args:{},permissions:['read'],run:async()=>telegramGuide}]
}

export const catalog = [telegram, ...dev, navigatorPlugin, qualityPlugin, layoutPlugin, ...designPlugins, ...media, ...workbench]

const ids = new Set(), tools = new Set()
for (const plugin of catalog) {
  check(!ids.has(plugin.id), 'Повторяющийся плагин: ' + plugin.id)
  ids.add(plugin.id)
  for (const t of plugin.tools) {
    check(!tools.has(t.name) && typeof t.run === 'function', 'Проверьте инструмент ' + t.name)
    check(t.permissions.length && t.permissions.every(p => Object.hasOwn(permissions, p)), 'Не указаны разрешения ' + t.name)
    tools.add(t.name)
  }
}
