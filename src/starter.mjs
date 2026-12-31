import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { access, mkdir, rename, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const release = 'b13837'
const model = 'qwen2.5-coder-0.5b-instruct-q4_k_m'
const artifacts = [
  {
    label: 'llama.cpp',
    file: release + '.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/' + release + '/llama-' + release + '-bin-win-cpu-x64.zip',
    bytes: 27825826,
    sha: '34849d991854bd5c1fe021415e14e872ff58152adc56b51ac91d1e5d3fbe7883'
  },
  {
    label: 'Qwen2.5 Coder',
    file: model + '.gguf',
    url: 'https://huggingface.co/Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF/resolve/ebb2015119c907b064c512bf053e945850b5875f/' + model + '.gguf',
    bytes: 491400064,
    sha: '1d9614638d18024d0fbb36575a15f1302a3adf044df10345688ec4f6e1c4ff32'
  }
]

export function starterConfig(dir) {
  const folder = path.join(dir, 'runtime')
  return {
    provider: 'llama', model, llamaPath: path.join(folder, release, 'llama-server.exe'),
    gguf: path.join(folder, artifacts[1].file), context: 4096, vision: false, device:'cpu',gpuLayers:'auto',mmproj:''
  }
}

export async function hasStarter(dir) {
  const { llamaPath, gguf } = starterConfig(dir)
  try {
    await Promise.all([access(llamaPath), access(gguf)])
    return true
  } catch { return false }
}

async function download(dir, spec, progress, signal) {
  const target = path.join(dir, spec.file)
  const tmp = target + '.' + randomUUID() + '.part'
  let bytes = 0, percent = -1
  const hash = createHash('sha256')
  const track = chunk => {
    bytes += chunk.length
    if (bytes > spec.bytes) throw new Error('Файл больше ожидаемого размера')
    hash.update(chunk)
    const next = Math.floor(bytes / spec.bytes * 100)
    if (next !== percent) progress(spec.label + ' · ' + (percent = next) + '%')
  }
  try {
    await access(target)
    progress('Проверяю ' + spec.label)
    for await (const chunk of createReadStream(target, { signal })) track(chunk)
    if (bytes === spec.bytes && hash.digest('hex') === spec.sha) return target
    throw new Error('Существующий файл повреждён. Переименуйте его и повторите установку: ' + target)
  } catch (e) { if (e.code !== 'ENOENT') throw e }
  try {
    progress('Скачиваю ' + spec.label)
    const response = await fetch(spec.url, { signal })
    if (!response.ok || !response.url.startsWith('https://')) throw new Error(spec.label + ' · HTTP ' + response.status)
    await pipeline(response.body, async function* (stream) {
      for await (const data of stream) {
        track(data)
        yield data
      }
    }, createWriteStream(tmp, { flags: 'wx' }), { signal })
    if (bytes !== spec.bytes || hash.digest('hex') !== spec.sha) throw new Error('Не совпала контрольная сумма ' + spec.label)
    await rename(tmp, target)
    return target
  } finally { await rm(tmp, { force: true }) }
}

export async function installStarter(home, progress, signal) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Быстрый старт доступен в Windows x64. Выберите свой GGUF или локальный сервер.')
  const dir = path.join(home, 'runtime')
  await mkdir(dir, { recursive: true })
  const { bavail, bsize } = await statfs(dir)
  if (bavail * bsize < 700e6 && !await hasStarter(home)) throw new Error('Освободите 700 МБ на диске для модели')
  const zip = await download(dir, artifacts[0], progress, signal)
  const config = starterConfig(home)
  try { await access(config.llamaPath) } catch {
    const temp = path.join(dir, randomUUID())
    await mkdir(temp)
    try {
      progress('Распаковываю llama.cpp')
      await promisify(execFile)(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', temp], { windowsHide: true, signal })
      await access(path.join(temp, 'llama-server.exe'))
      await rename(temp, path.join(dir, release))
    } finally { await rm(temp, { force: true, recursive: true }) }
  }
  await download(dir, artifacts[1], progress, signal)
  return config
}
