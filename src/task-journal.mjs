import {createHash} from 'node:crypto'
import {check} from './validate.mjs'

// Additive, so old messages, checkpoint JSON and per-file backups stay valid.
export function installTaskJournal(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS task_runs(
    task INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE,
    status TEXT NOT NULL, resumable INTEGER NOT NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS task_steps(
    id INTEGER PRIMARY KEY, task INTEGER NOT NULL REFERENCES task_runs(task) ON DELETE CASCADE,
    tool TEXT NOT NULL, kind TEXT NOT NULL, signature TEXT NOT NULL, status TEXT NOT NULL,
    started INTEGER NOT NULL, updated INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS steps_by_task ON task_steps(task,id);
  CREATE TABLE IF NOT EXISTS task_edits(
    revision TEXT PRIMARY KEY, step INTEGER NOT NULL REFERENCES task_steps(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS edits_by_step ON task_edits(step)`)
}

const versioned=new Set(['code.edit','files.create','files.move','files.trash'])
const kind=(tool,permissions)=>versioned.has(tool)?'file':permissions.some(p=>p!=='read')?'external':'read'

function signature(call) {
  // Object key order isn't significant. Array order and string contents are.
  const text=JSON.stringify([call.tool,call.args],(_,v)=>
    v && typeof v==='object' && !Array.isArray(v)
      ?Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])):v)
  return createHash('sha256').update(text).digest('hex')
}

export function taskSteps(db,seq) {
  return db.prepare('SELECT id,tool,kind,status,started,updated FROM task_steps WHERE task=? ORDER BY id').all(seq)
}

export function journalStatus(db,seq) {
  return db.prepare('SELECT status,started,updated,resumable FROM task_runs WHERE task=?').get(seq)
}

export class TaskJournal {
  constructor(db,seq,{resuming=false,resumable=false}={}) {
    this.db=db
    this.seq=seq
    this.resuming=resuming
    this.legacy=resuming && !journalStatus(db,seq)
    const now=Date.now()
    db.prepare(`INSERT INTO task_runs(task,status,resumable,started,updated) VALUES(?,'running',?,?,?)
      ON CONFLICT(task) DO UPDATE SET status='running',updated=excluded.updated`).run(seq,Number(resumable),now,now)
    this.previous=resuming?db.prepare("SELECT tool,signature,status FROM task_steps WHERE task=? AND kind<>'read'").all(seq):[]
  }

  finish(status) {
    this.db.prepare('UPDATE task_runs SET status=?,updated=? WHERE task=?').run(status,Date.now(),this.seq)
  }

  // Reads can be repeated to re-check results. Replaying a write or an
  // external operation after a restart is never an implicit retry.
  review(call,permissions) {
    const type=kind(call.tool,permissions)
    if(!this.resuming || type==='read') return false
    const key=signature(call)
    const previous=this.previous.find(step=>step.signature===key && step.status!=='failed')
    if(previous && !['code.test','code.playtest','layout.check'].includes(call.tool)) {
      const known=previous.status==='done'
      const reason=known?'Шаг уже выполнен':'Результат шага неизвестен после прерывания'
      throw Object.assign(Error(reason+' · '+call.tool+'. Проверьте результат вручную. Повтор пропущен.'),{blocked:true})
    }
    // A changed command or a legacy checkpoint has no matching receipt.
    // Require explicit local review before a new side effect.
    return type==='external' || this.legacy || this.previous.some(s=>s.tool===call.tool && s.status!=='done')
  }

  async perform(call,permissions,invoke) {
    const db=this.db
    const type=kind(call.tool,permissions)
    const now=Date.now()
    const step=db.prepare(`INSERT INTO task_steps(task,tool,kind,signature,status,started,updated)
      VALUES(?,?,?,?,'started',?,?)`).run(this.seq,call.tool,type,signature(call),now,now).lastInsertRowid
    const attach=revision=>db.prepare('INSERT INTO task_edits(revision,step) VALUES(?,?)').run(revision,step)
    const detach=revision=>db.prepare('DELETE FROM task_edits WHERE revision=? AND step=?').run(revision,step)
    const mark=status=>db.prepare('UPDATE task_steps SET status=?,updated=? WHERE id=?').run(status,Date.now(),step)
    let result
    try { result=await invoke({attach,detach}) }
    catch(error) {
      // A child process may have produced effects before failing. Never
      // infer that the absence of a success response means "safe to retry".
      mark(type==='read'?'failed':'uncertain')
      throw error
    }
    const failed=result?.ok===false || result?.failed===true || (Number.isInteger(result?.exitCode) && result.exitCode!==0)
    mark(failed?(type==='read'?'failed':'uncertain'):'done')
    return result
  }
}

export function recoverRequest(store,chat,seq) {
  const request=store.unfinished(chat)
  check(request && request.seq===seq && request.recoverable && !store.checkpoint(chat),
    'Задача больше не доступна для продолжения')
  const steps=taskSteps(store.db,seq)
  const summary=steps.filter(s=>s.kind!=='read').slice(-24)
    .map(step=>step.tool+' ('+(step.status==='done'?'выполнено':'результат нужно проверить')+')').join(', ')
  const prefix='Продолжи прерванную задачу. Сначала проверь уже сделанное, не повторяй выполненные действия. '+
    (summary?'Журнал инструментов: '+summary+'. ':'')+'Исходный запрос:\n'
  return {chat,text:prefix+request.content.slice(0,64000-prefix.length),
    attachments:request.detail.attachments||[],plain:true,reviewChanges:true}
}
