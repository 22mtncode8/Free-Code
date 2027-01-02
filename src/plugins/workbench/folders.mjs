import path from 'node:path'
import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { contains, localPath, paths, splitPath } from '../../paths.mjs'
import { reveal } from '../../native.mjs'
import { check, string } from '../../validate.mjs'

const reference = 'Папка в проекте, @desktop/имя на рабочем столе или полный локальный путь'

async function resolveFolder(value, ctx, desktop) {
  const name = string(value, 'Папка', 4096)
  let folder
  if (/^@desktop(?:[\\/]|$)/i.test(name)) {
    folder = path.join(localPath(desktop), ...splitPath(name.slice(9) || '.', true))
  } else if (path.isAbsolute(name)) {
    const root = path.parse(name).root
    check(process.platform !== 'win32' || /^[a-z]:[\\/]$/i.test(root), 'Нужен локальный путь с буквой диска')
    folder = path.join(root, ...splitPath(name.slice(root.length)))
  } else {
    folder = path.join(ctx.root, ...splitPath(name, true))
  }
  const root = path.parse(folder).root
  check(folder !== root && (!contains(ctx.home, folder) || contains(ctx.root, folder)),
    'Служебные папки Free Code и корень диска недоступны')
  // Known roots are checked by paths() itself. Only unrelated absolute paths
  // require walking from the drive root, which may have restricted ancestors.
  const base = [ctx.root, desktop].find(dir => dir && contains(dir, folder)) || root
  return paths(base).folder(path.relative(base, folder) || '.')
}

export const folderTools = [
  {
    name: 'desktop.openFolder', description: 'Открыть папку в Проводнике Windows.',
    args: { path: reference }, permissions: ['read', 'launch'],
    async run({ path: name }, ctx) {
      const desktop = await ctx.desktopGuard.command({ action: 'desktopPath' })
      const folder = await resolveFolder(name, ctx, desktop.path)
      ctx.signal.throwIfAborted()
      await reveal(folder)
      return { opened: name }
    }
  },
  {
    name: 'desktop.moveFolder', description: 'Переместить папку в существующую папку без замены.',
    args: { path: reference, destination: reference }, permissions: ['read', 'write', 'remove'], alwaysAsk: true,
    async run({ path: name, destination }, ctx) {
      const desktop = await ctx.desktopGuard.command({ action: 'desktopPath' })
      const source = await resolveFolder(name, ctx, desktop.path)
      const parent = await resolveFolder(destination, ctx, desktop.path)
      const roots = [ctx.root, homedir(), desktop.path].filter(Boolean)
      check(roots.some(root => contains(root, source)) && roots.some(root => contains(root, parent))
        && ![...roots, ctx.home].some(root => contains(source, root)),
      'Перемещать можно только вложенные папки проекта, рабочего стола или профиля пользователя')
      check(!contains(source, parent), 'Нельзя переместить папку в саму себя')
      const target = path.join(parent, path.basename(source))
      const existing = await lstat(target).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
      check(!existing, 'В месте назначения уже есть файл или папка с таким именем')
      ctx.signal.throwIfAborted()
      await ctx.desktopGuard.command({ action: 'moveFolder', source, target })
      return { moved: name, destination }
    }
  }
]
