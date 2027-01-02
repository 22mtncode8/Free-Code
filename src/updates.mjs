import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { packageTools } from './setup/download.mjs'
import { releases as releaseHistory } from './release-notes.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const {version} = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const repository = 'https://github.com/22mtncode8/Free-Code'
const latestURL = 'https://api.github.com/repos/22mtncode8/Free-Code/releases/latest'
const installerName = 'Free-Code-Setup-x64.exe'
const sumsName = 'SHA256SUMS.txt'
const hour = 60 * 60 * 1000
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

function validVersion(value) {
  return typeof value === 'string' && versionPattern.test(value)
    && value.split('.').every(part => Number.isSafeInteger(Number(part)))
}

export function compareVersions(a, b) {
  if (!validVersion(a) || !validVersion(b)) throw Error('Некорректный номер версии')
  const left = a.split('.').map(Number), right = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1
  return 0
}

export function validateReleaseNotes(currentVersion, releases) {
  if (!validVersion(currentVersion) || !Array.isArray(releases)) throw Error('Некорректная история выпусков')
  const seen = new Set()
  for (const entry of releases) {
    if (!entry || !validVersion(entry.version) || seen.has(entry.version)
      || typeof entry.title !== 'string' || !entry.title.trim()
      || typeof entry.showWhatsNew !== 'boolean'
      || !Array.isArray(entry.changes) || !entry.changes.length
      || !entry.changes.every(change => typeof change === 'string' && change.trim())) {
      throw Error('Некорректная запись истории выпусков')
    }
    seen.add(entry.version)
  }
  if (!seen.has(currentVersion)) throw Error('Добавьте описание текущей версии в историю выпусков')
}

function installedAt(appRoot, localAppData, platform, arch) {
  if (platform !== 'win32' || arch !== 'x64' || !localAppData) return false
  try {
    const expected = path.join(localAppData, 'Programs', 'Free Code')
    if (path.resolve(appRoot).toLowerCase() !== path.resolve(expected).toLowerCase()) return false
    if (path.resolve(appRoot).toLowerCase() !== realpathSync(appRoot).toLowerCase()) return false
    const ledger = lstatSync(path.join(appRoot, 'free-code.install'))
    return ledger.isFile() && !ledger.isSymbolicLink() && ledger.nlink === 1
  } catch { return false }
}

async function launchInstaller(file, args) {
  await new Promise((resolve, reject) => {
    const child = spawn(file, args, {cwd:path.dirname(file), detached:true, windowsHide:false, stdio:'ignore'})
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

async function boundedText(response, limit, digest) {
  if (!response.ok) throw Error('Не удалось проверить обновление (HTTP ' + response.status + ')')
  if (Number(response.headers.get('content-length')) > limit) throw Error('Описание обновления слишком большое')
  if (!response.body) throw Error('Пустой ответ сервера обновлений')
  const reader = response.body.getReader(), chunks = []
  let length = 0
  try {
    while (true) {
      const {done, value} = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) throw Error('Описание обновления слишком большое')
      chunks.push(value)
    }
    const data = Buffer.concat(chunks)
    if (digest && createHash('sha256').update(data).digest('hex') !== digest) throw Error('Файл контрольных сумм изменился. Проверьте обновления снова.')
    return data.toString('utf8')
  } finally { await reader.cancel().catch(() => {}) }
}

function asset(release, name, maximum) {
  const matches = Array.isArray(release.assets) ? release.assets.filter(item => item?.name === name) : []
  if (matches.length !== 1) return null
  const item = matches[0]
  const url = repository + '/releases/download/' + release.tag_name + '/' + name
  if (item.digest != null && (typeof item.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/i.test(item.digest))) return null
  return item.state === 'uploaded' && item.browser_download_url === url && Number.isSafeInteger(item.size) && item.size > 0 && item.size <= maximum
    ? {url, bytes:item.size, digest:item.digest?.slice(7).toLowerCase()} : null
}

export class Updates {
  constructor(store, options = {}) {
    this.store = store
    this.currentVersion = options.currentVersion || options.version || version
    this.history = options.releases || releaseHistory
    validateReleaseNotes(this.currentVersion, this.history)
    this.history = this.history.filter(entry => compareVersions(entry.version, this.currentVersion) <= 0)
      .sort((a, b) => compareVersions(b.version, a.version))
    this.request = options.request || fetch
    this.launch = options.launch || launchInstaller
    this.now = options.now || Date.now
    const location = [options.root || root, options.localAppData ?? process.env.LOCALAPPDATA,
      options.platform || process.platform, options.arch || process.arch]
    this.isInstalled = () => installedAt(...location)
    this.owned = this.isInstalled()
    this.available = null
    this.release = null
    this.checking = false
    this.installing = false
    this.error = ''
    this.checkedAt = null
    this.attemptedAt = null
    const saved = store.get('appUpdates')
    const previous = validVersion(saved?.lastVersion) ? saved.lastVersion : null
    const pending = new Set(Array.isArray(saved?.pendingVersions) ? saved.pendingVersions : [])
    if (previous && compareVersions(this.currentVersion, previous) > 0) {
      for (const entry of this.history) {
        if (entry.showWhatsNew && compareVersions(entry.version, previous) > 0) pending.add(entry.version)
      }
    }
    this.pending = [...pending]
    // Keep the high-water mark on downgrade so returning to an already seen
    // version does not announce its features again.
    this.lastVersion = previous && compareVersions(previous, this.currentVersion) > 0 ? previous : this.currentVersion
    this.save()
  }

  save() {
    this.store.set('appUpdates', {lastVersion:this.lastVersion, pendingVersions:this.pending})
  }

  state() {
    return {
      currentVersion:this.currentVersion, available:this.available, checking:this.checking,
      installing:this.installing, error:this.error, checkedAt:this.checkedAt,
      canInstall:!!(this.owned && this.release?.installer && this.release?.sums),
      history:this.history,
      whatsNew:this.history.filter(entry => entry.showWhatsNew && this.pending.includes(entry.version))
    }
  }

  dismissWhatsNew() {
    const visible = new Set(this.state().whatsNew.map(entry => entry.version))
    this.pending = this.pending.filter(item => !visible.has(item))
    this.save()
    return this.state()
  }

  async check({force = false, signal} = {}) {
    if (this.checking) { await this.checkJob; return this.state() }
    if (this.installing || (!force && this.attemptedAt !== null && this.now() - this.attemptedAt < hour)) return this.state()
    this.checking = true
    this.attemptedAt = this.now()
    this.checkJob = this.readLatest(signal).finally(() => { this.checking = false })
    await this.checkJob
    return this.state()
  }

  async readLatest(signal) {
    try {
      const timeout = AbortSignal.timeout(15000)
      const response = await this.request(latestURL, {
        headers:{Accept:'application/vnd.github+json', 'X-GitHub-Api-Version':'2022-11-28', 'User-Agent':'Free-Code/' + this.currentVersion},
        signal:signal ? AbortSignal.any([signal, timeout]) : timeout, redirect:'error'
      })
      // A repository without a release is a normal first-publication state.
      const release = response.status === 404 ? null : JSON.parse(await boundedText(response, 1024 * 1024))
      const next = release?.tag_name?.replace(/^v/, '')
      if (!release || release.draft || release.prerelease || !validVersion(next)
        || !/^v\d+\.\d+\.\d+$/.test(release.tag_name) || compareVersions(next, this.currentVersion) <= 0) {
        this.available = this.release = null
      } else {
        const url = repository + '/releases/tag/' + release.tag_name
        if (release.html_url !== url) throw Error('Некорректный источник обновления')
        this.available = {version:next, url, notes:typeof release.body === 'string' ? release.body.slice(0, 32000) : ''}
        this.release = {
          installer:asset(release, installerName, 1024 * 1024 * 1024),
          sums:asset(release, sumsName, 64 * 1024)
        }
      }
      this.error = ''
      this.checkedAt = this.now()
    } catch (error) {
      this.error = error.name === 'AbortError' || error.name === 'TimeoutError'
        ? 'Проверка обновлений прервана. Попробуйте ещё раз.'
        : 'Не удалось проверить обновления. ' + error.message
    }
    return this.state()
  }

  async install({signal = new AbortController().signal, progress = () => {}} = {}) {
    if (this.installing) throw Error('Обновление уже выполняется')
    if (this.checking) throw Error('Дождитесь окончания проверки обновлений')
    if (!this.state().canInstall || !this.available) throw Error('Откройте страницу выпуска и обновите эту копию вручную')
    this.installing = true
    this.error = ''
    const release = this.release, next = this.available.version
    try {
      const response = await this.request(release.sums.url, {
        signal:AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        credentials:'omit', referrerPolicy:'no-referrer'
      })
      if (!response.url?.startsWith('https://')) throw Error('Небезопасный адрес файла контрольных сумм')
      const contents = await boundedText(response, 64 * 1024, release.sums.digest)
      const matches = contents.split(/\r?\n/).filter(line => /\s\*?Free-Code-Setup-x64\.exe$/.test(line))
      if (matches.length !== 1) throw Error('Нет однозначной контрольной суммы установщика')
      const match = /^([a-fA-F0-9]{64}) [ *]Free-Code-Setup-x64\.exe$/.exec(matches[0])
      if (!match) throw Error('Некорректная контрольная сумма установщика')
      const sha=match[1].toLowerCase()
      if (release.installer.digest && release.installer.digest !== sha) throw Error('SHA-256 установщика и описания выпуска не совпадают')
      const {obtain} = packageTools({home:this.store.home, signal, progress, request:this.request})
      const file = await obtain({
        name:'Free Code ' + next, url:release.installer.url, bytes:release.installer.bytes,
        sha, folder:'updates', file:'Free-Code-Setup-' + next + '-x64.exe'
      })
      signal.throwIfAborted()
      if (!this.isInstalled()) throw Error('Папка приложения изменилась. Установка остановлена.')
      await this.launch(file, ['--update', String(process.pid)])
      return {...this.state(), launched:true}
    } catch (error) {
      this.installing = false
      this.error = error.message
      throw error
    }
  }
}
