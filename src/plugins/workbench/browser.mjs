import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { browserExecutable } from './discovery.mjs'

const sessions = new Map()

// Only connect to the endpoint written by this new child, never a caller-provided port or target.
async function endpoint(profile, child, signal) {
  while (child.exitCode === null && !child.signalCode) {
    signal.throwIfAborted()
    const contents = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')
    const [port, route] = contents.trim().split(/\r?\n/)
    if (/^\d{1,5}$/.test(port) && /^\/devtools\/browser\/[a-f0-9-]+$/i.test(route)) {
      return 'ws://127.0.0.1:' + port + route
    }
    await sleep(100, null, { signal })
  }
  throw new Error('Браузер завершился до подключения')
}

async function connect(url, signal, handleEvent) {
  signal.throwIfAborted()
  const socket = new WebSocket(url)
  const pending = new Map()
  let nextId = 0
  const disconnect = () => {
    for (const task of pending.values()) task.reject(new Error('Окно браузера закрыто'))
    pending.clear()
  }
  socket.addEventListener('close', disconnect)
  socket.addEventListener('error', disconnect)
  socket.addEventListener('message', event => {
    const packet = JSON.parse(event.data)
    if (packet.method) {
      handleEvent?.(packet)
      return
    }
    const task = pending.get(packet.id)
    if (!task) return
    if (packet.error) task.reject(new Error(packet.error.message))
    else task.resolve(packet.result)
  })
  await new Promise((resolve, reject) => {
    function finish(error) {
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve()
    }
    function abort() {
      socket.close()
      finish(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    socket.addEventListener('open', () => finish(), { once: true })
    socket.addEventListener('error', () => finish(new Error('Ошибка подключения к Chrome/Edge')), { once: true })
  })
  return {
    socket,
    async send(method, params = {}, sessionId, abortSignal) {
      if (socket.readyState !== WebSocket.OPEN) throw new Error('Браузер закрыт. Вызовите web.open.')
      const deadline = AbortSignal.timeout(12_000)
      const stop = abortSignal ? AbortSignal.any([deadline, abortSignal]) : deadline
      stop.throwIfAborted()
      const id = ++nextId
      const cancel = () => pending.get(id)?.reject(stop.reason)
      try {
        return await new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject })
          stop.addEventListener('abort', cancel, { once: true })
          socket.send(JSON.stringify({ id, method, params, sessionId }))
        })
      } finally {
        stop.removeEventListener('abort', cancel)
        pending.delete(id)
      }
    },
  }
}

function key({ root, chatId }) { return JSON.stringify([root, chatId]) }

async function close(session) {
  if (sessions.get(session.key) === session) sessions.delete(session.key)
  session.controller.abort()
  if (session.connection) {
    await session.connection.send('Browser.close', {}, undefined, AbortSignal.timeout(1500)).catch(() => {})
    session.connection.socket.close()
  }
  if (!session.child) return
  await Promise.race([session.exited, sleep(1500, null, { ref: false })])
  if (session.child.exitCode === null && !session.child.signalCode) session.child.kill()
  await session.exited
}

export async function shutdownWorkbench({ root, chatId } = {}) {
  await Promise.all([...sessions.values()].filter(session =>
    (root === undefined || session.root === root) && (chatId === undefined || session.chatId === chatId),
  ).map(close))
}

async function start(ctx, headless, onEvent) {
  const file = await browserExecutable(ctx.settings.browserPath)
  if (!file) throw new Error('Нет подходящего браузера. Повторите настройку плагина браузера.')
  ctx.signal?.throwIfAborted()
  const profile = await mkdtemp(path.join(os.tmpdir(), 'free-code-browser-'))
  const session = { key: key(ctx), root: ctx.root, chatId: ctx.chatId, controller: new AbortController() }
  sessions.set(session.key, session)
  const signals = [AbortSignal.timeout(20_000), session.controller.signal, ctx.signal].filter(Boolean)
  const signal = AbortSignal.any(signals)
  const cleanup = async () => {
    if (sessions.get(session.key) === session) sessions.delete(session.key)
    session.connection?.socket.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
  }
  try {
    const child = session.child = spawn(file, [
      '--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
      '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-extensions',
      '--disable-background-networking', ...(headless ? ['--headless=new','--mute-audio'] : []), 'about:blank',
    ], { cwd: path.dirname(file), stdio: 'ignore' })
    session.exited = new Promise(resolve => {
      child.once('error', error => session.controller.abort(error))
      child.once('close', () => resolve(cleanup()))
    })
    const connection = session.connection = await connect(await endpoint(profile, child, signal), signal, packet => {
      if (session.id && packet.sessionId === session.id) onEvent?.(packet.method, packet.params)
    })
    const send = (method, params) => connection.send(method, params, undefined, signal)
    await send('Browser.setDownloadBehavior', { behavior: 'deny' })
    const { targetInfos } = await send('Target.getTargets')
    const blank = targetInfos.find(target => target.type === 'page' && target.url === 'about:blank')
    const { targetId } = blank || await send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    session.id = sessionId
    return session
  } catch (error) {
    if (!session.child) await cleanup()
    else await close(session)
    throw error
  }
}

// Internal headless checks use a fresh, separate session. Tool parameters never reach these options.
export async function page(ctx, create = false, headless = false, onEvent) {
  let session = sessions.get(key(ctx))
  if (onEvent && (!headless || !create || session)) throw Error('Для проверки нужен отдельный браузер')
  if (session && !session.id) throw new Error('Окно браузера ещё запускается')
  if (!session && create) session = await start(ctx, headless, onEvent)
  if (!session) throw new Error('Сначала вызовите web.open в этом чате')
  return (method, params) => session.connection.send(method, params, session.id, ctx.signal)
}
