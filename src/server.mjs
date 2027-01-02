import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { API } from './api.mjs'
import { projectCheck } from './project-check.mjs'
import { openStore } from './store.mjs'
import { check } from './validate.mjs'
import { stopModels } from './models/index.mjs'
import { benchmark, qualityBenchmark } from './benchmark.mjs'
import { searchModels } from './hf-search.mjs'
import { shutdownWorkbench } from './plugins/workbench/index.mjs'

const mime = { html: 'text/html', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', ico: 'image/x-icon', png: 'image/png' }
const policy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' blob: data:",
  "media-src blob:", "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"
].join('; ')

async function body(req) {
  check(req.headers['content-type'] === 'application/json', 'Ожидается JSON')
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    check(length < 12500000, 'Запрос слишком большой')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function startServer({ home, port = 0, seed, generate, updates, onUpdate } = {}) {
  const store = await openStore(home, seed)
  const api = new API(store, generate, undefined, {updates,onUpdate})
  const token = randomBytes(32).toString('hex')
  const jobs = new Set()
  let origin, lastSeen = Date.now()
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', policy)
    res.setHeader('X-Frame-Options', 'DENY')
    const reply = (code, value) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(value))
    }
    const controller = new AbortController()
    res.on('close', () => { if (!res.writableEnded) controller.abort() })
    const send = event => {
      if (!res.destroyed) res.write(JSON.stringify(event) + '\n')
    }
    try {
      if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)
        || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return reply(403, { error: 'Доступ запрещён' })
      if (req.method === 'GET') {
        const file = req.url === '/' ? 'index.html' : req.url.slice(1)
        if (!/^[\w-]+\.(mjs|css|html|ico|svg|png)$/.test(file)) return reply(404, {})
        const content = await readFile(new URL('../public/' + file, import.meta.url)).catch(() => null)
        if (!content) return reply(404, {})
        res.writeHead(200, { 'Content-Type': mime[file.split('.').pop()] })
        return res.end(content)
      }
      if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + token) return reply(403, { error: 'Откройте приложение через Free Code' })
      lastSeen = Date.now()
      jobs.add(controller)
      const input = await body(req)
      if (req.url === '/api') reply(200, await api.call(input, controller.signal))
      else if (req.url === '/project-check') reply(200, await projectCheck(store,input,controller.signal))
      else if (req.url === '/benchmark') {
        check(input && typeof input==='object' && !Array.isArray(input) &&
          Object.keys(input).every(key=>key==='kind' && ['quality','quality-primary'].includes(input.kind)),
          'Неизвестный тип проверки модели')
        reply(200,input.kind
          ? await qualityBenchmark(store,controller.signal,generate,input.kind==='quality'?'code':'default')
          : await benchmark(store,controller.signal,generate))
      }
      else if (req.url === '/hf-search') reply(200, await searchModels(input,controller.signal))
      else if (req.url === '/preview') {
        const { type, data } = await api.preview(input)
        res.writeHead(200, { 'Content-Type': type })
        res.end(data)
      } else if (req.url === '/stream') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
        res.flushHeaders()
        await api.stream(input, send, controller.signal)
        send({ type: 'end' })
        res.end()
      } else reply(404, {})
    } catch (error) {
      if (res.destroyed) return
      const msg = error.message || 'Ошибка приложения'
      if (!res.headersSent) reply(400, { error: msg })
      else { send({ type: 'failure', error: msg }); res.end() }
    } finally {
      jobs.delete(controller)
      lastSeen = Date.now()
    }
  })
  server.headersTimeout = 15000
  server.requestTimeout = 60000
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
  } catch (error) { store.close(); throw error }
  origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin, token, url: origin + '/#' + token, api, idle: () => jobs.size ? 0 : Date.now() - lastSeen,
    async close() {
      const closed = new Promise(resolve => server.close(resolve))
      api.telegram.stop()
      await api.telegram.job
      for (const job of jobs) job.abort()
      await api.agent.pythonWindows.close()
      await api.agent.servers.close()
      await api.previews.close()
      await stopModels()
      await shutdownWorkbench()
      server.closeAllConnections()
      await closed
      for (let i = 0; i < 100 && jobs.size; i++) await new Promise(resolve => setTimeout(resolve, 30))
      if (!jobs.size) store.close()
    }
  }
}
