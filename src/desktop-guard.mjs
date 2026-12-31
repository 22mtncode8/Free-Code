import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import path from 'node:path'

const warnings = {
  ru: 'Free Code использует ваш компьютер · Esc, чтобы прервать',
  en: 'Free Code is using your computer · Press Esc to stop',
  uk: 'Free Code керує вашим комп’ютером · Натисніть Esc, щоб зупинити',
  be: 'Free Code кіруе вашым камп’ютарам · Каб спыніць, націсніце Esc',
  kk: 'Free Code компьютеріңізді басқаруда · Тоқтату үшін Esc басыңыз',
  de: 'Free Code steuert deinen Computer · Mit Esc stoppen',
  es: 'Free Code está usando tu ordenador · Pulsa Esc para detenerlo',
  fr: 'Free Code utilise votre ordinateur · Appuyez sur Échap (Esc) pour arrêter',
  it: 'Free Code sta usando il computer · Premi Esc per interrompere',
  pl: 'Free Code korzysta z komputera · Naciśnij Esc, aby zatrzymać',
  pt: 'O Free Code está usando seu computador · Pressione Esc para interromper',
  tr: 'Free Code bilgisayarınızı kullanıyor · Durdurmak için Esc tuşuna basın',
  ar: 'يتحكم Free Code في جهازك · اضغط على Esc للإيقاف',
  hi: 'Free Code आपका कंप्यूटर चला रहा है · रोकने के लिए Esc दबाएँ',
  zh: 'Free Code 正在操作你的电脑 · 按 Esc 停止',
  ja: 'Free Code がパソコンを操作中です · Esc キーで停止',
  ko: 'Free Code가 컴퓨터를 사용 중입니다 · Esc 키를 눌러 중지하세요'
}

let owner
function startWindows() {
  if (process.platform !== 'win32') throw Error('Для этого действия нужна Windows')
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const code = readFileSync(new URL('./plugins/workbench/windows.ps1', import.meta.url), 'utf8')
  const source = fileURLToPath(new URL('./plugins/workbench/Desktop.cs', import.meta.url))
  return spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', code], {
    windowsHide: true, env: { ...process.env, FREE_CODE_DESKTOP_SOURCE: source }
  })
}

// The caller owns the job's AbortController. We hold one native session from
// the first approved desktop action until that job ends, including model turns.
export function desktopGuard({ signal, cancel, language = 'ru' }, open = startWindows) {
  let child, starting, pending, finished, fallback
  let ready = false, closing = false
  let reason = ''
  const stop = () => { void close() }

  function settle(error, value) {
    if (!pending) return
    clearTimeout(pending.timer)
    if (error) pending.reject(error)
    else pending.resolve(value)
    pending = null
  }

  function fail(error) {
    if (closing) return
    settle(error)
    if (ready) cancel()
    stop()
  }

  function receive(line) {
    if (closing) return
    if (line === 'ESC') {
      cancel()
      stop()
      return
    }
    if (!pending || line.length > 48 * 1024 ** 2) return fail(Error('Неожиданный ответ Windows'))
    try {
      if (line.startsWith('ERROR ')) return settle(Error(JSON.parse(line.slice(6))))
      if (pending.action === 'screenshot') settle(null, Buffer.from(line, 'base64'))
      else settle(null, JSON.parse(line))
    } catch { fail(Error('Неожиданный ответ Windows')) }
  }

  function send(request) {
    signal?.throwIfAborted()
    if (closing || !child?.stdin.writable) throw Error('Сеанс управления остановлен')
    if (pending) throw Error('Дождитесь завершения действия рабочего стола')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(Error('Помощник Windows не отвечает')), 20_000)
      pending = { resolve, reject, timer, action: request.action }
      child.stdin.write(Buffer.from(JSON.stringify(request)).toString('base64') + '\n')
    })
  }

  function connect() {
    signal?.throwIfAborted()
    child = open()
    finished = new Promise(resolve => {
      child.once('close', () => {
        clearTimeout(fallback)
        if (!closing) fail(Error(reason.trim() || 'Помощник Windows остановлен'))
        if (owner === session) owner = null
        resolve()
      })
    })
    child.stderr.setEncoding('utf8').on('data', data => { reason = (reason + data).slice(0, 500) })
    child.once('error', fail)
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', receive).on('error', fail)
    signal?.addEventListener('abort', stop, { once: true })
  }

  async function begin() {
    if (owner) throw Error('Рабочим столом уже управляет другая задача Free Code')
    owner = session
    try {
      connect()
      const text = Object.hasOwn(warnings, language) ? warnings[language] : warnings.ru
      const result = await send({ action: 'guard', text, rtl: language === 'ar' })
      if (result?.ready !== true || closing) throw Error('Не удалось включить индикатор управления')
      ready = true
    } catch (error) {
      await close()
      throw error
    }
  }

  async function start() {
    signal?.throwIfAborted()
    if (closing) throw Error('Сеанс управления остановлен')
    starting ??= begin()
    await starting
    signal?.throwIfAborted()
    if (!ready || closing) throw Error('Сеанс управления остановлен')
  }

  async function close() {
    if (!closing) {
      closing = true
      signal?.removeEventListener('abort', stop)
      settle(signal?.reason || Error('Сеанс управления остановлен'))
      if (!child) {
        if (owner === session) owner = null
        return
      }
      // EOF wakes the helper during a drag. It releases the held button in
      // finally before closing the windows. Kill only a non-responsive helper.
      if (child.exitCode == null && child.signalCode == null) {
        child.stdin.end()
        fallback = setTimeout(() => child.kill(), 2500)
        fallback.unref()
      }
    }
    await finished
  }

  const session = {
    start, close,
    async command(request) {
      await start()
      return send(request)
    },
    async probe(request) {
      if (child || closing || !['check', 'windows', 'screenshot'].includes(request.action)) throw Error('Нужен сеанс управления')
      try {
        connect()
        return await send(request)
      } finally { await close() }
    }
  }
  return session
}
