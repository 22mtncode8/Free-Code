import { structuredReply } from './structured.mjs'
import { parameterCount } from '../../public/capabilities.mjs'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { basename } from 'node:path'
import { checkReplyPart, events, localBase, query, send } from './http.mjs'
import { inspectGGUF, modelTimeout, startLlama, stopModels as stopLlama } from './llama.mjs'
import { stopResident } from '../engines/resident.mjs'
import { pythonChat, pythonStatus } from './python-runtime.mjs'
import { isPrivateEngine } from './local-registry.mjs'
import { verifyGGUFProfile } from './gguf-integrity.mjs'
import { modelFolder } from './storage.mjs'
import { directMLStatus, directMLChat, stopDirectML } from './directml.mjs'
import { remoteAction, remoteChat } from './remote.mjs'

export async function stopModels() {
  await Promise.all([stopLlama(),stopDirectML(),stopResident()])
}

// llama.cpp has one resident model. Switching roles waits for the entire
// previous response, including its last token, even in a different chat.
let tail=Promise.resolve()
export function withLocalRuntime(signal,work,release=false,keepTransformers=false) {
  const task=tail.then(async()=>{
    signal?.throwIfAborted()
    if (release) await stopModels()
    else if (!keepTransformers) await stopResident()
    signal?.throwIfAborted()
    return work()
  })
  tail=task.catch(()=>{})
  if (!signal) return task
  if (signal.aborted) return Promise.reject(signal.reason)
  let cancel
  const stopped=new Promise((_,reject)=>{
    cancel=()=>reject(signal.reason)
    signal.addEventListener('abort',cancel,{once:true})
  })
  return Promise.race([task,stopped]).finally(()=>signal.removeEventListener('abort',cancel))
}

function runtimeInfo({device,offloadedLayers,totalLayers,gpuName,fallback,acceleration,gpuCount,fallbackReason}) {
  return {device,offloadedLayers,totalLayers,gpuName,fallback,
    ...(acceleration?{acceleration,gpuCount,fallbackReason}:{})}
}

const isCloud = (name, info = {}) => /:(?:[^:]+-)?cloud$/i.test(name) ||
  Boolean(info.remote_host || info.remote_model)

function assertLocal(name, info) {
  if (isCloud(name, info)) throw Error('Выберите локальную модель Ollama. Облачные модели не поддерживаются')
}

function modelName(name, ollama) {
  if (typeof name !== 'string' || !name.trim() || name.length > 512 || /[\x00-\x1f]/.test(name)) {
    throw Error('Укажите название модели')
  }
  name = name.trim()
  if (ollama) {
    if (!/^(?:[\w][\w.-]*\/){0,2}[\w][\w.-]*(?::[\w][\w.-]*)?$/.test(name)) {
      throw Error('Неверное имя модели Ollama. Пример: qwen2.5-coder:7b')
    }
    assertLocal(name)
  }
  return name
}

function contextSize({ context = 8192 }) {
  if (!Number.isInteger(context) || context < 512 || context > 1_048_576) throw Error('Контекст должен быть целым числом от 512 до 1048576')
  return context
}

function identifyModel(item) {
  const count=item?.meta?.n_params ?? parameterCount(item?.details?.parameter_size || item?.params_string)
  return Number.isSafeInteger(count) && count>0 ? {parameterCount:count} : {}
}

export async function listModels(config, signal, { identify=false }={}) {
  if (isPrivateEngine(config)) return withLocalRuntime(signal,()=>pythonStatus(config,signal),true)
  if (config.provider==='remote') return remoteAction(config.remoteStore,{op:'apiModels',id:config.profileId},signal)
  if (config.provider==='directml') return withLocalRuntime(signal,async()=>{
    await stopLlama()
    const modelHome=config.folderId?(await modelFolder(config.remoteStore,config.folderId)).home:config.home
    return [await directMLStatus({home:config.home,modelHome,signal})]
  })
  if (config.provider === 'llama') {
    return withLocalRuntime(signal,async()=>{
      await verifyGGUFProfile(config.remoteStore,config,signal)
      await stopDirectML()
      const live = await startLlama({ ...config, context: contextSize(config) }, signal)
      const { name, size } = live
      let info={}
      if (identify) {
        // Older local servers may not implement the optional metadata route.
        const metadata=await query(live.base+'/models',{headers:live.headers,signal,timeout:3000}).catch(()=>null)
        signal?.throwIfAborted()
        info=identifyModel(metadata?.data?.[0])
      }
      return [{ name, size, ...info, ...(config.device ? runtimeInfo(live) : {}) }]
    })
  }
  const ollama = config.provider === 'ollama'
  const data = await query(localBase(config) + (ollama ? '/tags' : '/models'), { signal })
  const list = ollama ? data.models : data.data
  if (!Array.isArray(list)) throw Error('Сервер не вернул список моделей. Проверьте тип сервера и адрес')
  return list.flatMap(item => {
    const name = ollama ? item?.name || item?.model : item?.id
    if (typeof name !== 'string' || !name.trim() || (ollama && isCloud(name, item))) return []
    const result = { name, ...identifyModel(item) }
    if (identify && typeof item.type==='string') result.type=item.type.toLowerCase()
    if (Number.isFinite(item.size)) result.size = item.size
    if (Array.isArray(item.capabilities)) result.capabilities = item.capabilities.filter(c => typeof c === 'string')
    return [result]
  })
}

function registry(config) {
  if (config.provider !== 'ollama') throw Error('Загрузка и импорт моделей доступны через Ollama')
  return localBase(config)
}

async function transfer(url, json, progress, signal) {
  for await (const event of events(url, { json: { ...json, stream: true }, signal, timeout: 600_000 })) {
    if (event.status === 'success') {
      progress('Готово')
      return
    }
    const percent = event.total > 0 && Number.isFinite(event.completed)
      ? ' ' + Math.floor(event.completed * 100 / event.total) + '%' : ''
    progress((event.status || 'Загрузка') + percent)
  }
  throw Error('Ollama прервала операцию до подтверждения успеха')
}

export async function pullModel(config, name, progress = () => {}, signal) {
  const base = registry(config)
  const model = modelName(name, true)
  await transfer(base + '/pull', { model }, progress, signal)
}

async function* fileChunks(file, size, label, progress, signal) {
  let bytes = 0
  let last = -1
  for await (const part of createReadStream(file, { highWaterMark: 1024 * 1024, signal })) {
    bytes += part.length
    const percent = Math.floor(bytes * 100 / size)
    if (percent !== last) progress(label + ' ' + percent + '%')
    last = percent
    yield part
  }
  if (bytes !== size) throw Error('Размер файла изменился во время импорта')
}

export async function importModel(config, file, name, progress = () => {}, signal) {
  signal?.throwIfAborted()
  const base = registry(config)
  const model = modelName(name, true)
  const { size } = await inspectGGUF(file)
  if (/-\d{5}-of-\d{5}\.gguf$/i.test(file)) throw Error('Выберите единственный файл GGUF, не часть разделённой модели')
  const hash = createHash('sha256')
  for await (const chunk of fileChunks(file, size, 'Проверка GGUF', progress, signal)) hash.update(chunk)
  const digest = 'sha256:' + hash.digest('hex')
  const blob = base + '/blobs/' + digest
  const existing = await send(blob, { method: 'HEAD', signal, allow404: true })
  existing.resume()
  if (existing.statusCode === 404) {
    const result = await send(blob, {
      upload: fileChunks(file, size, 'Импорт GGUF', progress, signal),
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': size },
      signal, timeout: 600_000,
    })
    result.resume()
  }
  await transfer(base + '/create', { model, files: { [basename(file)]: digest } }, progress, signal)
}

function formatMessages(messages, vision, ollama) {
  if (!Array.isArray(messages) || !messages.length) throw Error('Нет сообщений для отправки')
  return messages.map(({ role, content, images }) => {
    if (!['system', 'assistant', 'user'].includes(role) || typeof content !== 'string') throw Error('Некорректное сообщение')
    if (!images?.length) return { role, content }
    if (!vision) throw Error('Для отправки изображений включите поддержку зрения в настройках модели')
    if (!Array.isArray(images) || images.some(image => typeof image !== 'string' || !/^[a-zA-Z0-9+/]+=*$/.test(image))) {
      throw Error('Ожидается изображение в формате base64')
    }
    if (ollama) return { role, content, images }
    return { role, content: [{ type: 'text', text: content }, ...images.map(image => {
      const format = image.startsWith('/9j/') ? 'jpeg' : image.startsWith('UklGR') ? 'webp' : 'png'
      return { type: 'image_url', image_url: { url: 'data:image/' + format + ';base64,' + image } }
    })] }
  })
}

export async function chat(config, messages, onToken = () => {}, signal, onRuntime) {
  if (isPrivateEngine(config)) return withLocalRuntime(signal,async()=>{
    await Promise.all([stopLlama(),stopDirectML()])
    return pythonChat(config,messages,onToken,signal,onRuntime)
  },false,config.provider==='transformers')
  const run=()=>generate(config,messages,onToken,signal,onRuntime)
  if (config.provider==='directml') return withLocalRuntime(signal,async()=>{
    await stopLlama()
    let started=false
    const modelHome=config.folderId?(await modelFolder(config.remoteStore,config.folderId)).home:config.home
    return directMLChat({...config,modelHome},messages,chunk=>{
      if (!started) onRuntime?.({device:'gpu'})
      started=true
      return onToken(chunk)
    },signal)
  })
  if (config.provider==='llama') return withLocalRuntime(signal,async()=>{
    await verifyGGUFProfile(config.remoteStore,config,signal)
    await stopDirectML()
    return run()
  })
  return run()
}

function localOutputLimit({provider, outputLimit, benchmark, structuredReply}) {
  if (outputLimit!==undefined && (!Number.isInteger(outputLimit) || outputLimit<1 || outputLimit>8192)) {
    throw Error('Лимит ответа должен быть целым числом от 1 до 8192 токенов')
  }
  if (benchmark) return 64
  if (structuredReply==='patch' && (provider==='ollama' || provider==='llama')) {
    return Math.min(outputLimit ?? 1024,1024)
  }
  return outputLimit
}

async function generate(config, messages, onToken, signal, onRuntime) {
  const ollama = config.provider === 'ollama'
  const { temperature = 0.3 } = config
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw Error('Температура должна быть от 0 до 2')
  const context = contextSize(config)
  const formatted = formatMessages(messages, config.vision, ollama)
  if (config.provider==='remote') {
    modelName(config.model,false)
    return remoteChat(config,formatted,onToken,signal,onRuntime)
  }
  const limit=localOutputLimit(config)
  const endpoint = config.provider === 'llama'
    ? await startLlama({ ...config, context }, signal).catch(error=>{
      signal?.throwIfAborted()
      if (!/отмен[её]н|остановлена/i.test(error.message)) error.modelUnavailable=true
      throw error
    })
    : { base: localBase(config), name: modelName(config.model, ollama) }
  const { base, name, headers } = endpoint
  const initialDevice=endpoint.device
  if (config.provider==='llama') onRuntime?.(runtimeInfo(endpoint))
  if (ollama) {
    // Aliases can hide a remote model even when the name has no cloud suffix.
    const info = await query(base + '/show', { json: { model: name }, signal })
    assertLocal(name, info)
  }
  const json = { model:name,messages:formatted,stream:true,...structuredReply(config.provider,config.structuredReply) }
  if (ollama) json.options = { temperature, num_ctx: context, ...(config.device==='cpu'?{num_gpu:0}:{}) }
  else json.temperature = temperature
  if (limit!==undefined) {
    if (ollama) json.options.num_predict=limit
    else json.max_tokens=limit
  }
  const url = base + (ollama ? '/chat' : '/chat/completions')
  let text = ''
  let done = false
  for await (const event of events(url, { headers, json, signal, timeout: modelTimeout(endpoint.size) })) {
    if (config.benchmark && (ollama ? event.done : event.timings)) {
      config.benchmark(ollama ? event.eval_count : event.timings.predicted_n,
        ollama ? event.eval_duration / 1e9 : event.timings.predicted_ms / 1000)
    }
    if (!ollama && event.endOfStream) { done = true; break }
    const choice = event.choices?.[0]
    const message = ollama ? event.message : choice?.message
    const delta = ollama ? undefined : choice?.delta
    const reason = ollama ? (event.done ? event.done_reason : undefined) : choice?.finish_reason
    checkReplyPart(message,reason,config.benchmark)
    if (delta) checkReplyPart(delta)
    const token = delta?.content ?? message?.content
    if (typeof token === 'string' && token) {
      text += token
      if (text.length > 4 * 1024 * 1024) throw Error('Ответ модели превысил 4 млн символов')
      await onToken(token)
    }
    if (ollama ? event.done : choice?.finish_reason != null || choice?.message) { done = true; break }
  }
  signal?.throwIfAborted()
  if (config.provider==='llama' && initialDevice!==endpoint.device) onRuntime?.(runtimeInfo(endpoint))
  if (!done) throw Error('Поток модели оборвался до завершения ответа')
  if (!text) throw Error('Модель не вернула текст. Проверьте шаблон чата и доступный контекст')
  return text
}
