import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { pipeline } from 'node:stream/promises'
import { localUrl } from '../validate.mjs'

export function localBase({ provider, url }) {
  const ollama = provider === 'ollama'
  if (!ollama && provider !== 'openai') throw Error('Неизвестный тип сервера модели')
  const base = new URL(localUrl(url || (ollama ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:1234/v1')))
  if (base.href.includes('?') || base.href.includes('#')) throw Error('Укажите локальный адрес без параметров')
  // Avoid DNS resolution of localhost even with a modified hosts file.
  if (base.hostname === 'localhost') base.hostname = '127.0.0.1'
  const prefix = base.pathname.replace(/\/+$/, '')
  if (ollama && prefix && prefix !== '/api') throw Error('Укажите корневой адрес Ollama без пути')
  return base.origin + (ollama ? '/api' : prefix || '/v1')
}

function decode(text) {
  let obj
  try { obj = JSON.parse(text) } catch { throw Error('Сервер модели прислал некорректный JSON') }
  if (!obj || typeof obj !== 'object') throw Error('Неожиданный формат ответа модели')
  if (obj.error) throw Error('Ошибка модели: ' + String(obj.error.message ?? obj.error).slice(0, 1000))
  return obj
}

async function read(response, limit) {
  let text = ''
  for await (const part of response) {
    text += part
    if (text.length > limit) throw Error('Ответ сервера модели слишком велик')
  }
  return text
}

// Use a direct connection rather than ambient proxy settings. No redirect handling.
export async function send(url, { signal, json, headers = {}, method, upload, allow404, timeout = 30_000, lookup } = {}) {
  signal?.throwIfAborted()
  if (lookup && !url.startsWith('https:')) throw Error('Для внешнего API требуется HTTPS')
  const data = json ? JSON.stringify(json) : null
  const request = url.startsWith('https:') ? https : http
  const response = await new Promise((resolve, reject) => {
    const req = request(url, {
      agent: false, signal, method: method ?? (data || upload ? 'POST' : 'GET'),
      ...(lookup ? { lookup, rejectUnauthorized:true } : {}),
      headers: data ? { ...headers, 'Content-Type': 'application/json' } : headers,
    }, resolve)
    req.once('error', err => {
      if (signal?.aborted) return reject(signal.reason)
      const error=Error('Не удалось подключиться к ' + new URL(url).origin + '. Проверьте запуск сервера и порт. ' + (err.code || err.message))
      error.modelUnavailable=['ECONNREFUSED','EHOSTUNREACH','ECONNRESET'].includes(err.code)
      reject(error)
    })
    req.setTimeout(timeout, () => req.destroy(Error('Истекло время ожидания модели')))
    if (upload) pipeline(upload, req, { signal }).catch(reject)
    else req.end(data)
  })
  response.setEncoding('utf8')
  const code = response.statusCode
  if (code >= 200 && code < 300 || allow404 && code === 404) return response
  if (lookup) {
    response.destroy()
    throw Object.assign(Error('Ошибка API'), {apiStatus:code})
  }
  const text = await read(response, 16_384)
  let message = text
  try { const body = JSON.parse(text); message = body.error?.message ?? body.error ?? body.message ?? text } catch {}
  const error=Error('Сервер модели вернул HTTP ' + code + ' ' + String(message).slice(0, 750))
  error.modelUnavailable=code===404 || code===503
  throw error
}

export async function query(url, options) {
  try {
    return decode(await read(await send(url, options), 16 * 1024 * 1024))
  } catch (error) {
    options.signal?.throwIfAborted()
    throw error
  }
}

export async function* events(url, options) {
  try {
    yield* streamEvents(await send(url, options), options.signal)
  } catch (error) {
    options.signal?.throwIfAborted()
    throw error
  }
}

async function* streamEvents(response, signal) {
  let rest = ''
  for await (const chunk of response) {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()
    if (rest.length > 4 * 1024 * 1024) throw Error('Слишком длинная строка в ответе модели')
    for (const line of lines) {
      signal?.throwIfAborted()
      const event = parseLine(line)
      if (event) yield event
    }
  }
  const tail = parseLine(rest)
  if (tail) yield tail
}

function parseLine(line) {
  const data = line.trim()
  if (!data || /^(?:event:|id:|retry:|:)/.test(data)) return
  const body = data.replace(/^data:\s*/, '')
  return body === '[DONE]' ? { endOfStream: true } : decode(body)
}
