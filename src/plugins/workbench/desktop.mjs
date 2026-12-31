import { writeFile } from 'node:fs/promises'
import { desktopGuard } from '../../desktop-guard.mjs'
import { choice, string } from '../../validate.mjs'
import { executable, launch } from './common.mjs'

async function desktopCommand(request, { signal, desktopGuard: guard }) {
  signal?.throwIfAborted()
  if (guard) return guard.command(request)
  // Only non-interactive probes are allowed outside a running, guarded job.
  return desktopGuard({ signal }).probe(request)
}

export async function checkDesktop(signal) {
  const result = await desktopCommand({ action: 'check' }, { signal })
  if (result?.ok !== true) throw new Error('Помощник Windows не прошёл проверку')
}

function integer(n, max) {
  if (!Number.isInteger(n) || Math.abs(n) > max) throw new Error('Недопустимое число')
  return n
}

const keys = {
  enter: [13], tab: [9], backspace: [8], delete: [46],
  up: [38], down: [40], left: [37], right: [39], home: [36], end: [35],
  'ctrl+a': [17, 65], 'ctrl+s': [17, 83], 'ctrl+z': [17, 90], 'ctrl+f': [17, 70], 'shift+tab': [16, 9],
}
const title = { title: 'Точный заголовок окна из desktop.windows' }
const position = { ...title, x: 'Координата X в пикселях', y: 'Координата Y в пикселях' }

export function targetTitle(value) {
  const name = string(value, 'title', 1023)
  // The app window and the same page in a normal browser can have different suffixes.
  if (/^free\s+code(?:$|\s*[-–—|·:])/i.test(name.trim())) {
    throw new Error('Ввод и управление в окне Free Code запрещены. Выберите другое окно.')
  }
  return name
}

function point({ title, x, y }) {
  return { title: targetTitle(title), x: integer(x, 65535), y: integer(y, 65535) }
}

export const desktop = {
  id: 'desktop', name: 'Рабочий стол', icon: 'monitor', category: 'Компьютер',
  description: 'Окна Windows, мышь, клавиатура, снимки экрана и запуск программ.',
  instructions: 'Проверь desktop.windows и при необходимости desktop.screenshot. Для нескольких мониторов прибавь x,y виртуального экрана к координатам на снимке. Для мыши и ввода передай точный title активного окна. После подтверждения пользователь должен вернуть фокус этому окну. Не управляй окном Free Code. Esc зарезервирована за пользователем для остановки задачи.',
  tools: [
    {
      name: 'desktop.windows', description: 'Заголовки окон, активное окно и размер рабочего стола.',
      args: {}, permissions: ['screen'], run: (_, ctx) => desktopCommand({ action: 'windows' }, ctx),
    },
    {
      name: 'desktop.screenshot', description: 'Сохранить PNG всех мониторов в проект.',
      args: { output: 'Путь к новому PNG' }, permissions: ['screen', 'write'],
      async run({ output }, ctx) {
        if (!/\.png$/i.test(string(output, 'output'))) throw new Error('Укажите файл .png')
        const file = await ctx.output(output)
        const png = await desktopCommand({ action: 'screenshot' }, ctx)
        if (png.toString('hex', 0, 8) !== '89504e470d0a1a0a') throw new Error('Снимок не получен')
        await writeFile(file, png, { flag: 'wx', signal: ctx.signal })
        return { imagePath: output }
      },
    },
    {
      name: 'desktop.focus', description: 'Активировать одно окно по точному заголовку.',
      args: title, permissions: ['screen', 'launch'],
      run: ({ title }, ctx) => desktopCommand({ action: 'focus', title: targetTitle(title) }, ctx),
    },
    {
      name: 'desktop.move', description: 'Переместить системный курсор.', args: position, permissions: ['mouse'],
      run: (args, ctx) => desktopCommand({ action: 'move', ...point(args) }, ctx),
    },
    {
      name: 'desktop.click', description: 'Нажать кнопку мыши в указанной точке.',
      args: { ...position, button: 'left или right, по умолчанию left', count: '1 или 2, по умолчанию 1' }, permissions: ['mouse'],
      run: ({ button = 'left', count = 1, ...args }, ctx) => desktopCommand({
        action: 'click', ...point(args), button: choice(button, ['left', 'right'], 'button'),
        count: choice(count, [1, 2], 'count'),
      }, ctx),
    },
    {
      name: 'desktop.drag', description: 'Перетащить объект левой кнопкой мыши по прямой.',
      args: { ...position, toX: 'Конечная X', toY: 'Конечная Y' }, permissions: ['mouse'],
      run: ({ toX, toY, ...args }, ctx) => desktopCommand({
        action: 'drag', ...point(args), toX: integer(toX, 65535), toY: integer(toY, 65535),
      }, ctx),
    },
    {
      name: 'desktop.scroll', description: 'Прокрутить колесо в указанной точке активного окна.',
      args: { ...position, steps: 'Целое от −20 до 20, положительное вверх' }, permissions: ['mouse'],
      run: ({ steps, ...args }, ctx) => desktopCommand({ action: 'scroll', ...point(args), steps: integer(steps, 20) }, ctx),
    },
    {
      name: 'desktop.type', description: 'Ввести одну строку в активное окно, без буфера обмена.',
      args: { ...title, text: 'Текст до 2000 символов' }, permissions: ['keyboard'],
      run({ title, text }, ctx) {
        if (/[\x00-\x1f\x7f]/.test(string(text, 'text', 2000))) throw new Error('Нужна одна строка без управляющих символов')
        return desktopCommand({ action: 'type', title: targetTitle(title), text }, ctx)
      },
    },
    {
      name: 'desktop.key', description: 'Нажать одну клавишу или сочетание в активном окне.',
      args: { ...title, key: Object.keys(keys).join(', ') }, permissions: ['keyboard'],
      run: ({ title, key }, ctx) => desktopCommand({
        action: 'key', title: targetTitle(title), key: keys[choice(key, Object.keys(keys), 'key')],
      }, ctx),
    },
    {
      name: 'desktop.launch', description: 'Запустить локальную программу Windows без аргументов.',
      args: { path: 'Абсолютный путь к .exe' }, permissions: ['launch'],
      async run({ path }, ctx) {
        if (process.platform !== 'win32') throw new Error('Нужна Windows')
        const program = await executable(path, /\.exe$/i)
        await desktopCommand({ action: 'ping' }, ctx)
        return launch(program, [], ctx.signal)
      },
    },
  ].map(tool => ({ ...tool, guard: true })),
}
