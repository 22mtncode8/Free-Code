import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { open } from 'node:fs/promises'
import { createServer } from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { query } from './http.mjs'
import { selectDual, dualStatus } from '../setup/dual-gpu.mjs'
import { gpuFailure, llamaEnv, managedBuild } from '../setup/llama-runtime.mjs'

const localFile = file => typeof file === 'string' && path.isAbsolute(file) && !/^[\\/]{2}/.test(file)

// Cold-starting a multi-shard model can take much longer than five minutes.
// Allow about 200 MiB/s of storage throughput, keeping both a floor and a cap.
export function modelTimeout(bytes=0) {
  return Math.min(3600,Math.max(300,Math.ceil(bytes/(200*1024*1024))))*1000
}

export async function inspectGGUF(file) {
  if (!localFile(file) || !/\.gguf$/i.test(file)) throw Error('Укажите полный локальный путь к файлу .gguf')
  const handle = await open(file, 'r').catch(err => {
    throw Error('Не удалось открыть файл GGUF. Проверьте путь и права доступа (' + err.code + ')')
  })
  try {
    const stat = await handle.stat()
    const magic = Buffer.alloc(4)
    if (!stat.isFile() || stat.size < 24 || (await handle.read(magic)).bytesRead !== 4 || magic.toString() !== 'GGUF') {
      throw Error('Файл не содержит заголовка GGUF')
    }
    return stat
  } finally { await handle.close() }
}

// File 1 can contain just the metadata of a much larger split GGUF.
// Use the complete byte count for hardware selection and watch every part.
export async function inspectWeights(file) {
  const first=await inspectGGUF(file)
  const match=/^(.*)-(\d{5})-of-(\d{5})\.gguf$/i.exec(file)
  if (!match) return first
  const [,stem,index,total]=match
  const count=Number(total)
  if (index!=='00001' || count<1 || count>1024) throw Error('Выберите первую часть модели GGUF')
  let size=first.size
  const stamps=[first.mtimeMs]
  for(let i=2;i<=count;i++) {
    const part=await inspectGGUF(stem+'-'+String(i).padStart(5,'0')+'-of-'+total+'.gguf')
    size+=part.size
    stamps.push(part.mtimeMs)
  }
  return {size,mtimeMs:stamps.join(',')}
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

let active
let generation = 0
let released=Promise.resolve()

export function stopModels() {
  generation++
  const child = active?.child
  active = undefined
  if (child) released=terminate(child)
  return released
}

function terminate(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  // kill() requests termination. The next worker must not allocate a model
  // until the operating system has actually closed the previous process.
  return new Promise(resolve=>{
    const timer=setTimeout(()=>{
      if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL')
    },3000)
    timer.unref()
    child.once('close',()=>{clearTimeout(timer);resolve()})
    child.kill()
  })
}

process.once('exit', stopModels)

export async function startLlama({ llamaPath, gguf, context, vision, mmproj, device = 'auto', gpuLayers = 'auto' }, signal) {
  signal?.throwIfAborted()
  const exe = llamaPath || 'llama-server'
  if (typeof exe !== 'string' || !/^llama-server(?:\.exe)?$/i.test(path.basename(exe)) ||
     (exe !== path.basename(exe) && !localFile(exe))) {
    throw Error('Укажите полный путь к llama-server или llama-server.exe')
  }
  if (!['auto', 'cpu', 'gpu'].includes(device)) throw Error('Неизвестный режим ускорения')
  if (gpuLayers !== 'auto' && (!Number.isSafeInteger(gpuLayers) || gpuLayers < 1 || gpuLayers > 2147483647)) {
    throw Error('Укажите положительное целое число слоёв GPU')
  }
  const initial = generation
  const { size, mtimeMs } = await inspectWeights(gguf)
  const projector = vision && mmproj ? mmproj : ''
  const info = projector ? await inspectGGUF(projector) : undefined
  const key = JSON.stringify([exe, gguf, context, size, mtimeMs, device, gpuLayers, projector, info?.size, info?.mtimeMs])
  if (active?.key === key) return active.ready
  if (initial !== generation) throw Error('Запуск модели отменён')
  const previous=stopModels()
  const current = generation
  const job = { key }
  active = job
  job.ready = previous.then(()=>load(job, current, { gguf, exe, context, size, device, gpuLayers, projector }, signal))
  try { return await job.ready } catch (error) {
    if (active === job) stopModels()
    throw error
  }
}

async function load(job, current, options, signal) {
  const { exe, device } = options
  const build = await managedBuild(exe, signal)
  const dual = await selectDual({ ...options, build }, signal)
  if (build === 'cpu' && device === 'gpu' && !dual) throw gpuFailure('unsupported')
  const cpu = device === 'cpu' || (build === 'cpu' && !dual)
  try {
    return await launch(job, current, { ...options, build, cpu, dual }, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (device !== 'auto' || cpu || generation !== current || !error.gpuFailure) throw error
    // A failed device allocation may terminate the server before /health is ready.
    // Retry once without GPU buffers, keeping the same cancellation generation.
    await terminate(job.child)
    return launch(job, current, { ...options, build, cpu: true, retry: true }, signal)
  }
}

function deviceArgs({ cpu, build, device, gpuLayers, projector, dual }) {
  const args = []
  if (build) args.push('--no-webui', '--reasoning', 'off')
  if (build || device === 'gpu') args.push('--verbosity', '4')
  if (projector) args.push('--mmproj', projector)
  else if (build) args.push('--no-mmproj')
  if (dual) args.push(...dual.args)
  if (cpu || dual) {
    args.push('--gpu-layers', '0')
    if (projector) args.push('--no-mmproj-offload')
    if (build) {
      args.push('--device', 'none', '--no-op-offload', '--no-kv-offload')
    }
  } else if (build || device === 'gpu' || gpuLayers !== 'auto') {
    args.push('--gpu-layers', String(gpuLayers))
    if (build && gpuLayers === 'auto') args.push('--fit', 'on')
  }
  return args
}

// Keep compact boot diagnostics, never the API key or the conversation. Driver
// detection alone is insufficient: llama.cpp can silently ignore --gpu-layers.
function diagnostics() {
  let tail = '', unsupported = '', gpuName = '', offloadedLayers = 0, totalLayers = 0, gpuError = false
  function read(chunk) {
    const text = tail + chunk
    tail = text.slice(-1800)
    if (/Vulkan 1\.2 required/i.test(text)) unsupported = 'vulkan-version'
    else if (!unsupported && /no usable GPU|without GPU support|no Vulkan devices/i.test(text)) unsupported = 'unsupported'
    if (/out of (?:device )?memory|failed to allocate|CUDA error|GPU error|ggml_vulkan: Error|vulkan.*failed/i.test(text)) gpuError = true
    const name = /using device [^\s]+ \((.+?)\)(?: \(| - |[\r\n])/.exec(text)
    if (name) gpuName = name[1].slice(0, 180)
    const match = /offloaded\s+(\d+)\/(\d+)\s+layers to GPU/i.exec(text)
    if (match) {
      offloadedLayers = Number(match[1])
      totalLayers = Number(match[2])
    }
  }
  function result({ cpu, retry, device }) {
    const gpu = !cpu && offloadedLayers > 0 && offloadedLayers <= totalLayers
    const fallback = gpu || device === 'cpu' ? '' : retry ? 'startup' : unsupported || 'no-offload'
    if (!gpu && device === 'gpu') throw gpuFailure(fallback)
    return { device: gpu ? 'gpu' : 'cpu', offloadedLayers: gpu ? offloadedLayers : 0, totalLayers,
      gpuName: gpu ? gpuName : '', fallback }
  }
  function failure(message, token) {
    return Object.assign(Error(message + tail.replaceAll(token, '***')), { gpuFailure: gpuError && !unsupported })
  }
  return { read, result, failure }
}

async function launch(job, current, options, signal) {
  const { gguf, exe, context, size, build } = options
  const port = await freePort()
  signal?.throwIfAborted()
  if (current !== generation) throw Error('Запуск модели отменён')
  const name = path.parse(gguf).name
  const token = randomBytes(32).toString('hex')
  const url = 'http://127.0.0.1:' + port
  const headers = { Authorization: 'Bearer ' + token }
  const env = llamaEnv()
  const pair = options.dual && dualStatus()
  if (pair) {
    env.GGML_BACKEND_PATH = options.dual.file
    if (options.device === 'gpu') env.FREE_CODE_REQUIRE_DUAL = '1'
  }
  const child = spawn(exe, [
    '--model', gguf, '--host', '127.0.0.1', '--port', String(port),
    '--ctx-size', String(context), '--parallel', '1', '--alias', name, '--api-key', token,
    ...deviceArgs(options)
  ], { env, cwd: build ? path.dirname(exe) : undefined, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  job.child = child
  const log = diagnostics()
  let ready
  let failure
  child.stderr.setEncoding('utf8').on('data', chunk => {
    if (!ready) log.read(chunk)
    if (!pair) return
    const wasActive = pair.active
    pair.read(chunk)
    if (ready && wasActive !== pair.active) Object.assign(ready, pair.info())
  })
  child.once('error', error => { failure = Error('Не удалось запустить llama-server. Проверьте путь и права (' + error.code + ')') })
  child.once('close', code => {
    failure ??= log.failure('llama-server завершился (' + code + '). ', token)
    // An ordinary invalid model is not a GPU fault. A failed paired dispatch
    // or a native driver exception during warm-up allows a single CPU retry.
    if (pair && (pair.failed || code >= 0x80000000 || code < 0)) failure.gpuFailure = true
    if (ready && active?.child === child) active = undefined
  })
  const end = Date.now() + modelTimeout(size)
  while (Date.now() < end) {
    signal?.throwIfAborted()
    if (failure) throw failure
    if (generation !== current) throw Error('Модель остановлена')
    const health = await query(url + '/health', { signal, timeout: 2000 }).catch(() => null)
    if (health?.status === 'ok' && current === generation && !failure) {
      signal?.throwIfAborted()
      const actual = pair ? pair.info() : log.result(options)
      if (pair && !pair.active && options.device === 'gpu') throw gpuFailure('opencl')
      ready = { base: url + '/v1', name, size, headers, ...actual }
      return ready
    }
    await delay(200, undefined, { signal })
  }
  throw log.failure('llama-server · Истекло время ожидания модели. ', token)
}
