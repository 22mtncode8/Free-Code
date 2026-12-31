import { plugins as dev } from './plugins/development.mjs'
import { plugins as workbench } from './plugins/workbench/index.mjs'
import { plugins as media } from './plugins/media/index.mjs'
import { permissions } from './settings.mjs'
import { check } from './validate.mjs'

export const catalog = [...dev, ...media, ...workbench]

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
