import { DatabaseSync } from 'node:sqlite'
import { cloudChatConfig } from '../public/cloud-catalog.mjs'
import path from 'node:path'
import { mkdir, realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { object, string, check } from './validate.mjs'
import { projectRoot } from './paths.mjs'
import { settings } from './settings.mjs'
import { cloudInUse } from '../public/capabilities.mjs'
import { installTaskJournal, journalStatus } from './task-journal.mjs'

const label = name => string(name, 'Название', 100).trim()
const id = () => randomUUID()

export async function openStore(dir, seed = {}) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const store = new Store(await realpath(dir))
  if (!store.get('settings')) store.saveSettings(settings(seed))
  if (!store.get('installed')) store.set('installed', ['files', 'code'])
  if (!store.projects().length) await store.createProject('Мой проект')
  return store
}

class Store {
  constructor(home) {
    this.home = home
    this.db = new DatabaseSync(path.join(home, 'free-code.sqlite'))
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 4000;')
    this.db.exec([
      'CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, root TEXT UNIQUE NOT NULL, created INTEGER)',
      'CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT, updated INTEGER)',
      'CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, role TEXT, content TEXT, detail TEXT, created INTEGER)',
      'CREATE INDEX IF NOT EXISTS msgchat ON messages(chat, seq)',
      'CREATE TABLE IF NOT EXISTS checkpoints (chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, data TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS skills (id TEXT PRIMARY KEY, data TEXT NOT NULL)'
    ].join(';'))
    installTaskJournal(this.db)
  }
  close() { this.db.close() }
  get(k) {
    const row = this.db.prepare('SELECT value FROM prefs WHERE key=?').get(k)
    return row && JSON.parse(row.value)
  }
  set(k,v) { this.db.prepare('INSERT OR REPLACE INTO prefs VALUES (?,?)').run(k, JSON.stringify(v)) }
  config() {
    const saved=this.get('settings')
    // Older versions persisted true even when nobody selected templates.
    // Read that legacy default as off without updating a profile on open.
    if (saved.quickSites===true && saved.quickSitesOptIn!==true) saved.quickSites=false
    // Older versions permitted a long-running plan on a paid endpoint.
    if (saved.taskMode==='continuous' && cloudInUse(saved)) saved.taskMode='normal'
    return settings(saved)
  }
  saveSettings(config) {
    this.set('settings',config.quickSites?{...config,quickSitesOptIn:true}:config)
  }
  configure(input) {
    const next = settings(input, this.config())
    this.saveSettings(next)
    return next
  }
  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result=work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  saveComponent(id,metadata) {
    // Committing a new native renderer explicitly replaces any per-task override.
    if (id==='image' && this.get('mediaModels')?.generateImage) {
      const current=this.get('mediaModels')
      delete current.generateImage
      this.set('mediaModels',current)
    }
    const installed=[...new Set([...this.get('installed'),id])]
    this.set('components',{...this.get('components'),[id]:metadata})
    this.set('installed',installed)
    return installed
  }
  installPlugin(id,paths,metadata) {
    return this.transaction(()=>{
      this.configure({paths})
      return this.saveComponent(id,metadata)
    })
  }
  installModels(patch,image) {
    this.transaction(()=>{
      this.configure(patch)
      if (image) this.saveComponent('image',image)
      this.set('modelWelcome',true)
    })
  }
  projects() { return this.db.prepare('SELECT * FROM projects ORDER BY created DESC, rowid DESC').all() }
  chats() { return this.db.prepare('SELECT * FROM chats ORDER BY updated DESC, rowid DESC').all() }
  project(uuid) {
    const row = this.db.prepare('SELECT * FROM projects WHERE id=?').get(string(uuid, 'Проект'))
    check(row, 'Проект не найден')
    return row
  }
  chat(uuid) {
    const row = this.db.prepare('SELECT * FROM chats WHERE id=?').get(string(uuid, 'Чат'))
    check(row, 'Чат не найден')
    return row
  }
  async createProject(name, folder) {
    const uuid = id()
    if (!folder) {
      folder = path.join(this.home, 'projects', uuid)
      await mkdir(folder, { recursive: true })
    }
    const root = await projectRoot(folder, this.home)
    const exists = this.projects().find(p => path.relative(p.root, root) === '')
    if (exists) return exists
    this.db.prepare('INSERT INTO projects VALUES (?,?,?,?)').run(uuid, label(name || path.basename(root)), root, Date.now())
    this.createChat(uuid)
    return this.project(uuid)
  }
  createChat(project) {
    this.project(project)
    const uuid = id()
    this.db.prepare('INSERT INTO chats VALUES (?,?,?,?)').run(uuid, project, 'Новый чат', Date.now())
    return this.chat(uuid)
  }
  rename(kind, uuid, name) {
    if (kind === 'project') this.db.prepare('UPDATE projects SET name=? WHERE id=?').run(label(name), this.project(uuid).id)
    else this.db.prepare('UPDATE chats SET name=? WHERE id=?').run(label(name), this.chat(uuid).id)
  }
  async remove(kind, uuid) {
    if (kind === 'project') {
      this.db.prepare('DELETE FROM projects WHERE id=?').run(this.project(uuid).id)
      if (!this.projects().length) await this.createProject('Мой проект')
    } else {
      const { project } = this.chat(uuid)
      this.db.prepare('DELETE FROM chats WHERE id=?').run(uuid)
      if (!this.chats().some(c => c.project === project)) this.createChat(project)
    }
  }
  pinnedModel(config,pin) {
    const available=[config.model,...['code','analysis','vision'].map(key=>config.routing[key])]
    return available.find(item=>item && JSON.stringify(item)===JSON.stringify(pin))
  }
  projectConfig(project,chat) {
    const config=this.config()
    const pin=this.get('pin:'+project)
    if (!pin) return chat && config.model.cloudId ? cloudChatConfig(config,this.get('cloudPlan'),chat) : config
    const model=this.pinnedModel(config,pin)
    check(model,'Закреплённая модель изменилась. Выберите её заново или снимите закрепление.')
    check(model.provider!=='remote','Для закрепления выберите локальную модель или снимите закрепление.')
    return {...config,model,routing:{...config.routing,enabled:false,code:null,analysis:null,vision:null}}
  }
  unfinished(chat) {
    this.chat(chat)
    const request=this.db.prepare("SELECT seq,content,detail FROM messages WHERE chat=? AND role='user' ORDER BY seq DESC LIMIT 1").get(chat)
    if (!request) return null
    const detail=JSON.parse(request.detail)
    const task=this.get('task:'+chat)
    const run=journalStatus(this.db,request.seq)
    const recoverable=run?.resumable===1 && ['running','paused'].includes(run.status)
    if(run ? !recoverable : !task || task.seq!==request.seq) return null
    const steps=this.messages(chat,100).filter(m=>m.seq>request.seq)
    const last=steps.at(-1)
    // A shutdown after the final answer but before the finish marker is
    // different from a partial answer or a missing tool receipt.
    if(run && last?.role==='assistant' && !last.detail.stopped &&
      !this.db.prepare("SELECT 1 FROM task_steps WHERE task=? AND status='started'").get(request.seq)) return null
    const files=[...new Set(steps.filter(m=>m.role==='tool' && !m.detail.failed && m.detail.path).map(m=>m.detail.path))]
    return {seq:request.seq,content:request.content,detail,files,recoverable:!!recoverable,
      step:steps.at(-1)?.detail.tool || (task?.seq===request.seq && task.stage) || 'Работа прервана'}
  }
  taskStage(chat,seq,stage) {
    this.set('task:'+chat,stage?{seq,stage}:null)
  }
  lastSite(chat) {
    const {project}=this.chat(chat)
    return this.db.prepare(`SELECT json_extract(m.detail,'$.path') AS entry
      FROM messages m JOIN chats c ON c.id=m.chat
      WHERE c.project=? AND m.role='tool' AND NOT coalesce(json_extract(m.detail,'$.failed'),0)
      AND json_extract(m.detail,'$.tool') IN ('site.open','files.create','code.edit')
      AND json_extract(m.detail,'$.path') LIKE '%.html'
      ORDER BY (m.chat=?) DESC,m.seq DESC LIMIT 1`).get(project,chat)?.entry
  }
  messages(chat, limit = 100, before = Number.MAX_SAFE_INTEGER) {
    this.chat(chat)
    return this.db.prepare('SELECT * FROM messages WHERE chat=? AND seq<? ORDER BY seq DESC LIMIT ?')
      .all(chat, before, limit).reverse().map(m => ({ ...m, detail: JSON.parse(m.detail) }))
  }
  earlierRequests(chat,before) {
    this.chat(chat)
    // Keep the first goal and a bounded sample of later instructions. Read
    // neither tool payloads nor attachments for this long-term memory.
    const sql="SELECT seq,role,substr(content,1,1600) AS content FROM messages "+
      "WHERE chat=? AND seq<? AND role='user' AND coalesce(json_extract(detail,'$.manual'),0)=0 ORDER BY seq "
    const first=this.db.prepare(sql+'ASC LIMIT 1').get(chat,before)
    const recent=this.db.prepare(sql+'DESC LIMIT 120').all(chat,before).reverse()
    if (first && first.seq!==recent[0]?.seq) recent.unshift(first)
    return recent
  }
  saveCheckpoint(chat,data) {
    this.db.prepare('INSERT OR REPLACE INTO checkpoints VALUES (?,?)').run(chat,JSON.stringify(data))
  }
  checkpoint(chat) {
    const row=this.db.prepare('SELECT data FROM checkpoints WHERE chat=?').get(this.chat(chat).id)
    if (!row) return null
    const saved=JSON.parse(row.data)
    const last=this.db.prepare("SELECT MAX(seq) AS seq FROM messages WHERE chat=? AND role='user'").get(chat)
    return last.seq===saved.userSeq ? saved : null
  }
  clearCheckpoint(chat) {
    this.db.prepare('DELETE FROM checkpoints WHERE chat=?').run(chat)
  }
  add(chat, role, content, detail = {}) {
    const row = this.chat(chat)
    const now = Date.now()
    const first = role === 'user' && row.name === 'Новый чат' && !this.db.prepare('SELECT 1 FROM messages WHERE chat=? LIMIT 1').get(chat)
    if (role==='user') this.clearCheckpoint(chat)
    const title = first ? content.trim().replace(/\s+/g,' ').slice(0, 54) || 'Вложение' : row.name
    const seq = this.db.prepare('INSERT INTO messages(chat,role,content,detail,created) VALUES (?,?,?,?,?)')
      .run(chat, role, content, JSON.stringify(object(detail)), now).lastInsertRowid
    this.db.prepare('UPDATE chats SET updated=?, name=? WHERE id=?').run(now, title, chat)
    return { seq, chat, role, content, detail, created: now }
  }
  search(query) {
    const q = string(query, 'Поиск', 160).toLocaleLowerCase()
    const matches = []
    const found = new Set()
    for (const row of this.db.prepare('SELECT chat, content FROM messages ORDER BY seq DESC').iterate()) {
      if (found.has(row.chat)) continue
      const pos = row.content.toLocaleLowerCase().indexOf(q)
      if (pos >= 0) {
        matches.push({ chat: row.chat, snippet: row.content.slice(Math.max(0, pos - 35), pos + 90) })
        found.add(row.chat)
        if (matches.length >= 50) break
      }
    }
    return matches
  }
  skills() { return this.db.prepare('SELECT data FROM skills ORDER BY rowid DESC').all().map(row => JSON.parse(row.data)) }
  saveSkill(skill) { this.db.prepare('INSERT OR REPLACE INTO skills(id,data) VALUES (?,?)').run(skill.id, JSON.stringify(skill)) }
  removeSkill(uuid) { this.db.prepare('DELETE FROM skills WHERE id=?').run(uuid) }
}
