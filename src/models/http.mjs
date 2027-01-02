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
  if (obj.error) {
    const failure=Error('Ошибка модели: ' + String(obj.error.message ?? obj.error).slice(0, 1000))
    const status=Number(obj.error.code??obj.error.status)
    if(Number.isInteger(status) && status>=400 && status<=599) failure.apiStatus=status
    throw failure
  }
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

// Groq sends reset durations even when the corresponding quota has room.
function quotaDelay(headers,type) {
  if(headers['x-ratelimit-remaining-'+type]!=='0') return 0
  const raw=headers['x-ratelimit-reset-'+type]
  if(typeof raw!=='string' || !raw || raw.length>32) return 0
  const match=/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)(?:\.(\d{1,9}))?s)?$/.exec(raw)
  if(!match) return 0
  const [,hours=0,minutes=0,seconds=0,fraction='']=match
  return hours*3600000+minutes*60000+seconds*1000+Math.ceil(Number(fraction.padEnd(9,'0'))/1e6)
}

// Retry metadata only. Never forward provider headers or error bodies.
export function retryDelay(headers={},now=Date.now()) {
  const hint=headers['retry-after']
  const wait=typeof hint==='string' && /^\d+$/.test(hint)?Number(hint)*1000:Date.parse(hint)-now
  const raw=Number(headers['x-ratelimit-reset'])
  const reset=raw>1e12?raw-now:raw>1e9?raw*1000-now:0
  const valid=ms=>Number.isSafeInteger(ms) && ms>0?ms:0
  const quota=Math.max(valid(reset),valid(quotaDelay(headers,'requests')),valid(quotaDelay(headers,'tokens')))
  return {retryAfterMs:Math.max(valid(wait),quota),sharedQuota:quota>0 || headers['x-should-retry']==='false'}
}

// Use a direct connection rather than ambient proxy settings. No redirect handling.
export async function send(url, { signal, json, headers = {}, method, upload, allow404, timeout = 30_000, lookup } = {}) {
  signal?.throwIfAborted()
  if (lookup && !url.startsWith('https:')) throw Error('Для внешнего API требуется HTTPS')
  const data = json ? JSON.stringify(json) : null
  const request = url.startsWith('https:') ? https : http
  const response = await new Promise((resolve, reject) => {
    let incoming
    const req = request(url, {
      agent: false, signal, method: method ?? (data || upload ? 'POST' : 'GET'),
      ...(lookup ? { lookup, rejectUnauthorized:true } : {}),
      headers: data ? { ...headers, 'Content-Type': 'application/json' } : headers,
    }, res => { incoming=res; resolve(res) })
    req.once('error', err => {
      if (signal?.aborted) return reject(signal.reason)
      if(err.name==='TimeoutError' || err.code==='ETIMEDOUT')return reject(Object.assign(Error('Время ожидания истекло'),{name:'TimeoutError'}))
      const error=Error('Не удалось подключиться к ' + new URL(url).origin + '. Проверьте запуск сервера и порт. ' + (err.code || err.message))
      error.modelUnavailable=['ECONNREFUSED','EHOSTUNREACH','ECONNRESET'].includes(err.code)
      reject(error)
    })
    req.setTimeout(timeout, () => {
      const error=Object.assign(Error('Истекло время ожидания модели'),{name:'TimeoutError'})
      // After headers the promise has settled. Fail the active reader directly
      // so a socket reset does not obscure the reason for the interruption.
      if(incoming) incoming.destroy(error)
      else req.destroy(error)
    })
    if (upload) pipeline(upload, req, { signal }).catch(reject)
    else req.end(data)
  })
  response.setEncoding('utf8')
  const code = response.statusCode
  if (code >= 200 && code < 300 || allow404 && code === 404) return response
  if (lookup) {
    const delay=retryDelay(response.headers)
    response.destroy()
    throw Object.assign(Error('Ошибка API'),{apiStatus:code,...delay})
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

// A stream can end cleanly at the protocol level with an unusable draft.
// Only the speed test intentionally stops after a fixed number of tokens.
export function checkReplyPart(part, reason, benchmark) {
  if (part?.refusal || reason==='content_filter' || reason==='refusal') {
    throw Error('Модель отказалась отвечать или сервер заблокировал ответ.')
  }
  if (reason==='length' && !benchmark) {
    throw Object.assign(Error('Ответ модели оборвался из-за лимита токенов. Сократите задание или увеличьте контекст модели.'),{code:'MODEL_TRUNCATED'})
  }
  if (part?.tool_calls?.length || part?.function_call || (part?.content!=null && typeof part.content!=='string') ||
      (reason!=null && reason!=='stop' && reason!=='length')) {
    throw Error('Сервер вернул неподдерживаемый тип ответа. Проверьте шаблон чата и настройки текстовой модели.')
  }
}
