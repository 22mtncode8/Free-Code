import path from 'node:path'
import { forgeTool } from '../forge/index.mjs'
import { pythonExecutable } from '../diagnostics/python.mjs'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, copyFile, lstat, readdir, rename, rm, stat, unlink, writeFile, constants } from 'node:fs/promises'
import { files, paths, readSmall, splitPath, textFile } from '../paths.mjs'
import { asText, check, choice, number, string } from '../validate.mjs'
import { replaceUnique } from '../text-patch.mjs'

const digest = data => createHash('sha256').update(data).digest('hex')

const limit = 8 * 1024 * 1024
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const sha = /^[a-f0-9]{64}$/
const stale = 'Файл изменился. Прочитайте его ещё раз.'

async function stamp(file) {
  const { dev, ino, ctimeNs, mtimeNs, size, nlink } = await lstat(file, { bigint: true })
  return [dev, ino, ctimeNs, mtimeNs, size, nlink].join(':')
}

export async function fileHash(ctx, name) {
  const hash = createHash('sha256')
  const file = await ctx.input(name)
  const before = await stamp(file)
  for await (const part of createReadStream(file, { signal: ctx.signal })) hash.update(part)
  check(await stamp(file) === before, stale)
  return hash.digest('hex')
}

export async function fingerprint(ctx, call) {
  if (call.tool === 'files.move') return fileHash(ctx, call.args.from)
  if (call.tool === 'files.trash' || call.tool === 'code.edit') return fileHash(ctx, call.args.path)
}

async function verify(ctx, name, expected) {
  check(await fileHash(ctx, name) === expected, stale)
  ctx.signal?.throwIfAborted()
}

export async function history(ctx) {
  check(splitPath(ctx.projectId).length === 1, 'Неверный проект')
  const dir = await paths(ctx.home).folder('history/' + ctx.projectId, true)
  return { dir, ...paths(dir) }
}

async function replaceFile(ctx, name, data, expected, mode) {
  const file = await ctx.input(name)
  const temp = path.join(path.dirname(file), '.free-code-' + randomUUID())
  try {
    await writeFile(temp, data, { flag: 'wx', mode })
    await chmod(temp, mode)
    await verify(ctx, name, expected)
    await rename(temp, file)
  } finally { await rm(temp, { force: true }) }
}

async function record(ctx, info, data, apply, after) {
  const id = randomUUID()
  const folder = await history(ctx)
  const base = path.join(folder.dir, id)
  const options = { flag: 'wx', mode: 0o600 }
  try {
    if (data) await writeFile(base + '.bak', data, options)
    // The snapshots and task reference must be durable before a tool mutates
    // the project, even if the process dies before it can emit a chat message.
    if(ctx.taskRevision && after!=null) await writeFile(base+'.after',after,options)
    await writeFile(base + '.json', JSON.stringify({ ...info, created: performance.timeOrigin + performance.now() }), options)
    ctx.taskRevision?.attach(id)
    await apply()
    return id
  } catch (error) {
    ctx.taskRevision?.detach(id)
    if(ctx.taskRevision && after!=null) await rm(base+'.after',{force:true})
    await rm(base + '.json', { force: true })
    if (data) await rm(base + '.bak', { force: true })
    throw error
  }
}

async function change(ctx, name, before, after) {
  const file = await ctx.input(name)
  const data = await readSmall(file, limit)
  const beforeHash = digest(data)
  check(!ctx.expectedHash || ctx.expectedHash === beforeHash, stale)
  if (before != null) check(data.equals(Buffer.from(before)), stale)
  const mode = (await stat(file)).mode & 0o777
  const hash = after == null ? null : digest(after)
  const revision = await record(ctx, { name, hash, beforeHash, mode }, data, async () => {
    if (after != null) return replaceFile(ctx, name, after, beforeHash, mode)
    await verify(ctx, name, beforeHash)
    await unlink(file)
  },after)
  const result = { path: name, status: after == null ? 'В корзине Free Code' : 'Изменено', revision }
  // Internal readback proof. Keep it out of the model's tool output.
  if (hash) Object.defineProperty(result,'savedDigest',{value:hash})
  return result
}

// The caller holds the project's write queue. Recheck all originals before
// the first write, then keep the usual per-file history and conflict checks.
export async function changeSite(ctx,changes) {
  for (const {path,before} of changes) await verify(ctx,path,digest(before))
  const saved=[]
  try {
    for (const {path,before,after} of changes) {
      ctx.assertSiteAccess()
      saved.push(await change({...ctx,expectedHash:undefined},path,before,after))
    }
    return saved
  } catch (error) {
    const conflicts=[]
    for (const item of saved.reverse()) {
      try { await restore({...ctx,signal:undefined},item.revision) }
      catch { conflicts.push(item.path) }
    }
    if (conflicts.length) throw Error(error.message+' Не удалось откатить: '+conflicts.join(', '))
    throw error
  }
}

async function transfer(ctx, from, to, hash, mode) {
  const source = await ctx.input(from)
  const target = await ctx.output(to)
  await verify(ctx, from, hash)
  await copyFile(source, target, constants.COPYFILE_EXCL)
  try {
    // Keep both copies on conflict, since either may now contain external changes.
    await chmod(target, mode)
    const snapshot = await stamp(target)
    await verify(ctx, to, hash)
    await verify(ctx, from, hash)
    check(await stamp(target) === snapshot, stale)
    ctx.signal?.throwIfAborted()
    await unlink(source)
  } catch (error) {
    throw Error(error.message + ' Перенос прерван. Проверьте копию: ' + to, { cause: error })
  }
}

async function move({ from, to }, ctx) {
  const hash = ctx.expectedHash ?? await fileHash(ctx, from)
  const mode = (await stat(await ctx.input(from))).mode & 0o777
  const revision = await record(ctx, { name: from, to, hash, mode }, null,
    () => transfer(ctx, from, to, hash, mode))
  return { path: to, revision }
}

export async function metadata(folder, id) {
  check(typeof id === 'string' && uuid.test(id), 'Неверный номер версии')
  const file = await folder.input(id + '.json')
  const info = JSON.parse(await readSmall(file, 32 * 1024))
  splitPath(info.name)
  if (info.to != null) splitPath(info.to)
  check((info.hash === null && info.to == null) || sha.test(info.hash), 'Повреждён отпечаток версии')
  check(info.beforeHash == null || sha.test(info.beforeHash), 'Повреждён отпечаток копии')
  check((info.to == null && info.mode == null) || (Number.isInteger(info.mode) && info.mode >= 0 && info.mode <= 0o777), 'Ошибка прав файла')
  info.created ??= (await stat(file)).mtimeMs
  check(Number.isFinite(info.created), 'Ошибка даты версии')
  return info
}

export async function revisions(ctx) {
  const folder = await history(ctx)
  const result = []
  for (const file of await readdir(folder.dir)) {
    if (!file.endsWith('.json')) continue
    const id = file.slice(0, -5)
    ctx.signal?.throwIfAborted()
    try {
      const { name, created, hash, restored } = await metadata(folder, id)
      result.push({ id, name, created, deleted: hash === null, restored: restored === true })
    } catch { /* Skip incomplete or corrupted records without hiding valid ones. */ }
  }
  return result.sort((a, b) => b.created - a.created).slice(0, 100)
}

// Simulate undo in reverse order before touching the first file.
export async function restoreTask(ctx, ids) {
  const folder=await history(ctx)
  const pending=[]
  const states=new Map()
  const key=name=>process.platform==='win32'?path.normalize(name).toLowerCase():path.normalize(name)
  async function expect(name,hash) {
    if (!states.has(key(name))) {
      try { states.set(key(name),await fileHash(ctx,name)) }
      catch (error) {
        if (error.code!=='ENOENT') throw error
        states.set(key(name),null)
      }
    }
    check(states.get(key(name))===hash,'Файл изменился после задачи: '+name+'. Отмена остановлена.')
  }
  for (const id of ids) {
    const {name,to,hash,beforeHash,restored,newFile}=await metadata(folder,id)
    if (restored) continue
    await expect(to||name,hash)
    if (to) {
      await expect(name,null)
      states.set(key(to),null)
      states.set(key(name),hash)
    } else if (newFile===true) states.set(key(name),null)
    else {
      const backup=await readSmall(await folder.input(id+'.bak'),limit)
      check(!beforeHash || digest(backup)===beforeHash,'Резервная копия повреждена')
      states.set(key(name),digest(backup))
    }
    pending.push(id)
  }
  check(pending.length,'Нет правок для отмены')
  const names=[]
  try {
    for (const id of pending) names.push(await restore(ctx,id))
  } catch (error) {
    throw Error(error.message+' Уже отменено правок: '+names.length,{cause:error})
  }
  return [...new Set(names)]
}

export async function restore(ctx, id) {
  const folder = await history(ctx)
  const info = await metadata(folder, id)
  const { name, to, hash, mode, beforeHash } = info
  check(!info.restored, 'Версия уже восстановлена')
  ctx.signal?.throwIfAborted()
  if (info.newFile===true) {
    check(hash && !to,'Повреждён отпечаток версии')
    await change({...ctx,expectedHash:hash},name,null,null)
  } else if (to) await transfer(ctx, to, name, hash, mode)
  else {
    const data = await readSmall(await folder.input(id + '.bak'), limit)
    check(!beforeHash || digest(data) === beforeHash, 'Резервная копия повреждена')
    if (hash === null) {
      const file = await ctx.output(name)
      await writeFile(file, data, { flag: 'wx', mode: mode ?? 0o600 })
      if (mode != null) await chmod(file, mode)
    } else {
      const current = await stat(await ctx.input(name))
      await replaceFile(ctx, name, data, hash, mode ?? (current.mode & 0o777))
    }
  }
  await markRestored(folder,id,info)
  return name
}

// A conservative inverse edit is itself a new revision. The user's complete
// pre-undo contents therefore remain available from the project history.
export async function restoreEditedText(ctx,name,current,merged,ids) {
  const folder=await history(ctx)
  const rows=[]
  for(const id of ids) {
    const info=await metadata(folder,id)
    check(!info.restored && !info.to && !info.newFile && info.hash,'Версия уже отменена или недоступна')
    rows.push({id,info})
  }
  await change({...ctx,expectedHash:digest(current)},name,current,merged)
  for(const {id,info} of rows) await markRestored(folder,id,info)
  return name
}

async function markRestored(folder,id,info) {
  const recordFile = await folder.input(id + '.json')
  const temp = recordFile + '.' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify({ ...info, restored: true }), { flag: 'wx', mode: 0o600 })
    await rename(temp, recordFile)
  } finally { await rm(temp, { force: true }) }
}

async function search({ query, path: start = '.' }, ctx) {
  const needle = string(query, 'Текст поиска', 500).toLowerCase()
  const matches = []
  const queue = [start]
  const skip = new Set(['node_modules', '.venv', 'vendor', 'dist', 'build', 'target', 'Library'])
  let count = 0, bytes = 0
  while (queue.length && count < 1200 && matches.length < 60 && bytes < 20e6) {
    ctx.signal.throwIfAborted()
    const children = await files(ctx, queue.shift())
    for (const f of children) {
      if (++count > 1200 || matches.length >= 60 || bytes >= 20e6) break
      if (f.dir) {
        if (!skip.has(f.name)) queue.push(f.path)
        continue
      }
      let text
      try {
        const data = await readSmall(await ctx.input(f.path), 512 * 1024)
        bytes += data.length
        if (data.includes(0)) continue
        text = new TextDecoder('utf-8', { fatal: true }).decode(data)
      } catch { continue }
      let line = 0
      for (const value of text.split(/\r?\n/)) {
        line++
        const pos = value.toLowerCase().indexOf(needle)
        if (pos >= 0) matches.push({ path: f.path, line, text: value.slice(Math.max(0, pos - 80), pos + 200) })
        if (matches.length >= 60) break
      }
    }
  }
  return { matches, limited: !!queue.length || matches.length >= 60 || count > 1200 || bytes >= 20e6 }
}

async function terminal({ command, args = [], timeout = 60 }, ctx) {
  string(command, 'Программа', 4096)
  check(Array.isArray(args) && args.length <= 128, 'Аргументы указываются массивом строк')
  for (const item of args) string(item, 'Аргумент', 16000, true)
  const env = {}
  for (const [k,v] of Object.entries(process.env)) {
    if (/^(path|pathext|systemroot|windir|comspec|temp|tmp|tmpdir|home|userprofile|appdata|localappdata|lang|programfiles(\(x86\))?|programdata|systemdrive|username|user)$/i.test(k)) env[k] = v
  }
  const python=process.platform==='win32' && /^python3?(?:\.exe)?$/i.test(command)
  // Node decodes piped output as UTF-8. Windows Python otherwise defaults
  // to the ANSI code page and corrupts non-ASCII paths in tool results.
  if(python) env.PYTHONIOENCODING='utf-8'
  const program = python ? await pythonExecutable(ctx.root,undefined,{preferPython3:/^python3/i.test(command)})
    : /^node(?:\.exe)?$/i.test(command) ? process.execPath
    : /^git(?:\.exe)?$/i.test(command) && ctx.settings?.git ? ctx.settings.git : command
  ctx.signal.throwIfAborted()
  check(program,'Не найден локальный Python в PATH. Псевдонимы Microsoft Store пропущены. Укажите путь к интерпретатору или виртуальному окружению.')
  return new Promise((resolve, reject) => {
    const startedAt=Date.now()
    execFile(program, args, {
      cwd: ctx.root, windowsHide: true, shell: false, signal: ctx.signal, env,
      maxBuffer: 1024 * 1024, timeout: number(timeout, 1, 180) * 1000
    }, (error, stdout, stderr) => {
      if (ctx.signal.aborted) return reject(ctx.signal.reason)
      if (error?.killed && !error.code) return reject(new Error('Процесс не завершился за '+timeout+' с и был остановлен. Проверьте ожидание ввода и оконный цикл.'))
      if (error?.killed || typeof error?.code === 'string') {
        const message=python?error.message.replaceAll(program,path.basename(program)):error.message
        return reject(new Error(asText(message, 1000)))
      }
      const result={ exitCode: error?.code || 0, stdout: asText(stdout, 11000), stderr: asText(stderr, 4000),
        ...(python?{interpreter:path.basename(program)}:{}) }
      // This timestamp is an internal receipt, never supplied by the caller.
      resolve(Object.defineProperty(result,'startedAt',{value:startedAt}))
    })
  })
}

export const plugins = [
  {
    id: 'files', name: 'Файлы и папки', category: 'Разработка', icon: 'folder',
    description: 'Читайте, создавайте, перемещайте и ищите файлы в папке проекта.',
    instructions: 'Пути относительно проекта, разделитель /. Сначала проверь дерево и содержание. Не перезаписывай существующие файлы через files.create. Для правок используй code.edit.',
    tools: [
      { name: 'files.list', description: 'Показать файлы и папки', args: { path: 'папка, по умолчанию .' }, permissions: ['read'],
        run: async ({ path }, ctx) => (await files(ctx, path)).map(x => x.name + (x.dir ? '/' : '')) },
      { name: 'files.read', description: 'Прочитать текстовый файл', args: { path: 'путь', start: 'первая строка от 1, необязательно', lines: 'число строк до 500, необязательно' }, permissions: ['read'],
        async run({ path, start = 1, lines = 200 }, ctx) {
          const content = (await textFile(ctx, path)).split('\n')
          const i = Math.floor(number(start, 1, 2e6)) - 1
          return { path, totalLines: content.length, content: content.slice(i, i + number(lines, 1, 500)).join('\n') }
        } },
      { name: 'files.search', description: 'Найти текст в проекте', args: { query: 'текст', path: 'папка, необязательно' }, permissions: ['read'], run: search },
      { name: 'files.create', description: 'Создать текстовый файл', args: { path: 'путь нового файла', content: 'полное содержимое' }, permissions: ['write'],
        async run({ path, content }, ctx) {
          string(content, 'Содержимое', 512000, true)
          await ctx.checkModelChange?.(path,content,undefined,ctx.signal)
          const file=await ctx.output(path)
          const revision=await record(ctx,{name:path,hash:digest(content),newFile:true},null,
            ()=>writeFile(file, content, { flag: 'wx' }),content)
          return { path, bytes: Buffer.byteLength(content), revision }
        } },
      { name: 'files.mkdir', description: 'Создать папку', args: { path: 'папка' }, permissions: ['write'],
        async run({ path }, ctx) { await ctx.folder(string(path, 'Папка', 2048), true); return { path } } },
      { name: 'files.move', description: 'Перенести или переименовать файл', args: { from: 'откуда', to: 'куда' }, permissions: ['read', 'write', 'remove'], run: move },
      { name: 'files.trash', description: 'В корзину Free Code (до 8 МБ)', args: { path: 'путь файла' }, permissions: ['read', 'remove'],
        run: ({ path }, ctx) => change(ctx, path, null, null) }
    ]
  },
  {
    id: 'code', name: 'Редактор кода', icon: 'code', category: 'Разработка',
    description: 'Пишите код, вносите точные правки и отменяйте изменения.',
    instructions: 'Inspect relevant files first. Create new code using files.create. Edit exact unique blocks using code.edit. Preserve formatting. Test where permitted and state what you verified.',
    tools: [
      { name: 'code.edit', description: 'Заменить один точный фрагмент', args: { path: 'файл', before: 'уникальный исходный текст', after: 'текст замены' }, permissions: ['read', 'write'],
        async run({ path, before, after }, ctx) {
          string(before, 'Исходный текст', 256000)
          string(after, 'Замена', 256000, true)
          const data = await textFile(ctx, path)
          const updated=replaceUnique(data,before,after,!!ctx.checkModelChange)
          check(updated!==undefined,'Фрагмент не найден или неоднозначен')
          await ctx.checkModelChange?.(path,updated,data,ctx.signal)
          return change(ctx, path, data, updated)
        } }
    ]
  },
  {
    id: 'terminal', name: 'Терминал', icon: 'terminal', category: 'Разработка',
    description: 'Запускайте команды, сборки и тесты с правами текущего пользователя.',
    instructions: 'Run executables with separate arguments. Always inspect the exit code. This is not a sandbox.'+
      (process.platform==='win32'?' Bare python3 prefers python3.exe on PATH and falls back to python.exe. Use an exact path for a specific interpreter or venv.':''),
    tools: [
      { name: 'terminal.run', description: 'Запустить процесс в папке проекта', args: { command: 'программа', args: 'JSON-массив строк', timeout: 'секунды, 1–180, необязательно' }, permissions: ['shell'], run: terminal },
      { name:'terminal.openPython', description:'Открыть оконную программу Python', args:{path:'путь к .py в проекте'},
        permissions:['read','shell','launch'], alwaysAsk:true, run:(_args,ctx)=>ctx.openPython() }
    ]
  },
  {
    id: 'review', name: 'Ревью изменений', icon: 'git', category: 'Разработка',
    description: 'Изучите локальные изменения Git и получите замечания с номерами строк.',
    instructions: 'Study Git status and diff first. Review changes for bugs, regressions and missing tests. Report severity and file:line. Do not edit files unless explicitly asked.',
    tools: [forgeTool,{ name: 'review.git', description: 'Показать изменения Git', args: { view: 'status, diff или staged' }, permissions: ['read', 'shell'],
      run({ view = 'status' }, ctx) {
        choice(view, ['status', 'diff', 'staged'], 'Режим')
        const args = ['--no-pager', '-c', 'core.fsmonitor=false']
        if (view === 'status') args.push('status', '--short')
        else args.push('diff', '--no-ext-diff', '--no-textconv', ...(view === 'staged' ? ['--cached'] : []))
        return terminal({ command: 'git', args }, ctx)
      } }]
  }
]
