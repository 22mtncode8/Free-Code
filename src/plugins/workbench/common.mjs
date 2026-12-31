import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { string } from '../../validate.mjs'

export async function executable(file, expected) {
  string(file, 'Задайте путь к программе в настройках', 4096)
  if (!path.isAbsolute(file) || (process.platform === 'win32' && !/^[a-z]:[\\/].*\.exe$/i.test(file))) {
    throw new Error('Укажите абсолютный путь к локальной программе')
  }
  if (expected && !expected.test(path.basename(file))) throw new Error('Проверьте имя исполняемого файла')
  if (!(await stat(file)).isFile()) throw new Error('Нет исполняемого файла')
  return file
}

export async function launch(file, args, signal) {
  signal?.throwIfAborted()
  const child = spawn(file, args, { cwd: path.dirname(file), stdio: 'ignore', windowsHide: true })
  await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', resolve)
  })
  child.unref()
  return { pid: child.pid, status: 'Запуск запрошен. Проверьте окно приложения.' }
}
