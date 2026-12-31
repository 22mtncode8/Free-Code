import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { choice, string } from '../../validate.mjs'
import { readSmall } from '../../paths.mjs'
import { launch } from './common.mjs'
import { robloxStudio, unityEditor } from './discovery.mjs'

function identifier(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(string(name, 'name'))) {
    throw new Error('name: латиница, цифры и подчёркивания, без расширения. Начните с буквы или подчёркивания.')
  }
  return name
}

async function save(ctx, file, source) {
  string(source, 'source', 200_000)
  ctx.signal?.throwIfAborted()
  await writeFile(await ctx.output(file), source, { flag: 'wx', signal: ctx.signal })
  return { path: file, bytes: Buffer.byteLength(source) }
}

const suffixes = { module: '', server: '.server', client: '.client', local: '.local', legacy: '.legacy' }

export const roblox = {
  id: 'roblox', name: 'Roblox Studio', icon: 'box', category: 'Разработка',
  description: 'Создание скриптов Luau для Script Sync и запуск Roblox Studio.',
  instructions: 'Выбери папку, связанную в Studio через Script Sync → Sync with Directory. Для ModuleScript используй kind=module, для LocalScript — local. Попроси проверить результат в режиме Play. Публикация вручную.',
  tools: [
    {
      name: 'roblox.script', description: 'Создать скрипт Luau в папке проекта для Script Sync.',
      args: { name: 'Имя без расширения', kind: 'module, server, client, local или legacy', folder: 'Относительная папка, по умолчанию roblox', source: 'Полный код Luau' },
      permissions: ['write'],
      async run({ name, kind = 'module', folder = 'roblox', source }, ctx) {
        identifier(name)
        choice(kind, Object.keys(suffixes), 'kind')
        const directory = string(folder, 'folder').replaceAll('\\', '/')
        if (directory !== '.' && directory.split('/').some(part => !part || part === '.' || part === '..' || part.includes(':'))) {
          throw new Error('Укажите папку внутри проекта')
        }
        return save(ctx, path.posix.join(directory, name + suffixes[kind] + '.luau'), source)
      },
    },
    {
      name: 'roblox.open', description: 'Запустить Studio, при необходимости открыть локальный файл места.',
      args: { place: 'Путь к .rbxl или .rbxlx внутри проекта, необязательно' },
      permissions: ['read', 'launch'],
      async run({ place }, ctx) {
        const args = []
        if (place !== undefined) {
          if (!/\.rbxlx?$/i.test(string(place, 'place'))) throw new Error('Нужен файл .rbxl или .rbxlx')
          args.push(await ctx.input(place))
        }
        const file = await robloxStudio(ctx.settings.robloxPath)
        if (!file) throw new Error('Roblox Studio не найдена. Установите Studio из карточки плагина.')
        return launch(file, args, ctx.signal)
      },
    },
  ],
}

async function unityVersion(ctx) {
  const file = await ctx.input('ProjectSettings/ProjectVersion.txt')
  const match = /^m_EditorVersion:\s*([\w.-]+)/m.exec((await readSmall(file, 65536)).toString('utf8'))
  if (!match || !/^\d+\.\d+\.\d+/.test(match[1])) throw new Error('Проверьте корневую папку проекта Unity')
  return match[1]
}

export const unity = {
  id: 'unity', name: 'Unity', icon: 'cube', category: 'Разработка',
  description: 'Версия проекта, скрипты C# в Assets и запуск Unity Editor.',
  instructions: 'Открой корень проекта Unity. Перед созданием скриптов проверь unity.info. Передавай полное содержимое C#, для компонента имя класса должно совпасть с name. Для импорта верни фокус редактору или выбери Assets → Refresh.',
  tools: [
    {
      name: 'unity.info', description: 'Прочитать версию редактора в проекте.', args: {}, permissions: ['read'],
      async run(_, ctx) { return { version: await unityVersion(ctx) } },
    },
    {
      name: 'unity.script', description: 'Создать скрипт C# в Assets/Scripts. Unity может запустить код при импорте.',
      args: { name: 'Имя класса без расширения', source: 'Полный исходник C#' },
      permissions: ['read', 'write', 'shell'],
      async run({ name, source }, ctx) {
        identifier(name)
        await unityVersion(ctx)
        return save(ctx, 'Assets/Scripts/' + name + '.cs', source)
      },
    },
    {
      name: 'unity.open', description: 'Открыть доверенный проект в Unity Editor. Скрипты редактора могут выполняться.',
      args: {}, permissions: ['read', 'launch', 'shell'],
      async run(_, ctx) {
        const version = await unityVersion(ctx)
        const file = await unityEditor(ctx.settings.unityPath, version)
        if (!file) throw new Error('Не найден Unity Editor ' + version + '. Установите эту версию через Unity Hub.')
        return launch(file, ['-projectPath', ctx.root], ctx.signal)
      },
    },
  ],
}
