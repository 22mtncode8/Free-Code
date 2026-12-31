import path from 'node:path'
import { lstat, realpath, mkdir, readdir, open, stat } from 'node:fs/promises'
import { check, string } from './validate.mjs'

const hidden = new Set(['.git', '.svn', '.hg', '.omx'])
const device = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i

export function contains(parent, child) {
  const rel = path.relative(parent, child)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}

export function localPath(value) {
  string(value, 'Путь', 4096)
  check(path.isAbsolute(value) && !/^[\\/]{2}/.test(value), 'Укажите абсолютный локальный путь')
  return path.normalize(value)
}

export async function projectRoot(folder, home) {
  const root = await realpath(localPath(folder))
  home = await realpath(home)
  check((await stat(root)).isDirectory() && root !== path.parse(root).root, 'Нужна папка проекта, а не корень диска')
  check(!contains(root, home) && (!contains(home, root) || contains(path.join(home, 'projects'), root)),
    'Выберите отдельную рабочую папку без служебных данных Free Code')
  return root
}

export function splitPath(name, directory = false) {
  if (directory && (name === '' || name === '.')) return []
  const parts = string(name, 'Путь в проекте', 2048).split(/[\\/]/)
  for (const p of parts) {
    check(p.length && p.length <= 255 && !/[:*?"<>|\x00-\x1f]|[. ]$/.test(p)
      && !hidden.has(p.toLowerCase()) && !device.test(p), 'Недопустимый путь в проекте')
  }
  return parts
}

// Each segment is checked before walking further or creating its child.
export function paths(root) {
  async function resolve(name, type, create = false) {
    const parts = splitPath(name, type === 'dir')
    check(path.relative(root, await realpath(root)) === '', 'Путь проекта изменился. Откройте папку заново.')
    let current = root
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i])
      const last = i === parts.length - 1
      let info
      try { info = await lstat(current) }
      catch (err) {
        if (err.code !== 'ENOENT' || !create) throw err
        if (last && type !== 'dir') return current
        await mkdir(current)
        info = await lstat(current)
      }
      check(!info.isSymbolicLink() && contains(root, await realpath(current)), 'Ссылки за пределы проекта и симлинки запрещены')
      if (last && type !== 'dir') {
        check(info.isFile() && info.nlink === 1, 'Нужен обычный файл без дополнительных ссылок')
        check(type !== 'new', 'Файл уже есть. Укажите новое имя.')
      } else check(info.isDirectory(), 'Ожидается папка')
    }
    return current
  }
  return {
    input: name => resolve(name, 'file'),
    output: name => resolve(name, 'new', true),
    folder: (name = '.', create = false) => resolve(name, 'dir', create)
  }
}

export async function files(ctx, directory = '.') {
  const dir = await ctx.folder(directory)
  const entries = (await readdir(dir, { withFileTypes: true }))
    .filter(x => !hidden.has(x.name.toLowerCase()) && (x.isDirectory() || x.isFile()))
    .sort((a,b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, 'ru', { numeric: true }))
  return entries.slice(0, 1000).map(e => ({
    name: e.name, dir: e.isDirectory(), path: path.relative(ctx.root, path.join(dir, e.name)).split(path.sep).join('/')
  }))
}

export async function readSmall(file, limit) {
  const handle = await open(file, 'r')
  try {
    const info = await handle.stat()
    check(info.isFile() && info.size <= limit, 'Файл слишком большой. Лимит ' + Math.round(limit / 1024) + ' КБ.')
    return await handle.readFile()
  } finally { await handle.close() }
}

export async function textFile(ctx, name) {
  const data = await readSmall(await ctx.input(name), 2 * 1024 * 1024)
  check(!data.includes(0), 'Выберите текстовый файл UTF-8')
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
}
