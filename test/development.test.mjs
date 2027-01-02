import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { paths } from '../src/paths.mjs'
import { fingerprint, plugins, restore, restoreTask, revisions } from '../src/plugins/development.mjs'

const tools = Object.fromEntries(plugins.flatMap(p => p.tools).map(t => [t.name, t.run]))
const edit = { path: 'a.txt', before: 'old', after: '$& new' }

async function setup(t) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'free-code-files-')))
  t.after(() => rm(home, { recursive: true, force: true }))
  const root = path.join(home, 'project')
  await mkdir(root)
  await writeFile(path.join(root, 'a.txt'), '\uFEFFold\r\n')
  return { ...paths(root), home, root, projectId: randomUUID(), signal: new AbortController().signal }
}

const read = (ctx, name = 'a.txt') => readFile(path.join(ctx.root, name), 'utf8')

test('undo follows edits to a created file back to creation and retains a recoverable copy', async t=>{
  const ctx=await setup(t)
  const create=await tools['files.create']({path:'b.txt',content:'old'},ctx)
  const editB=await tools['code.edit']({...edit,path:'b.txt'},ctx)
  const ids=[editB.revision,create.revision]
  assert.deepEqual(await restoreTask(ctx,ids),['b.txt'])
  await assert.rejects(read(ctx,'b.txt'),{code:'ENOENT'})
  await assert.rejects(restoreTask(ctx,ids),/Нет правок/)
  const copy=(await revisions(ctx)).find(entry=>entry.deleted)
  await restore(ctx,copy.id)
  assert.equal(await read(ctx,'b.txt'),'old')
})

test('exact edit preserves BOM, CRLF and literal replacement, undo rejects later edits', async t => {
  const ctx = await setup(t)
  const { revision } = await tools['code.edit'](edit, ctx)
  assert.equal(await read(ctx), '\uFEFF$& new\r\n')
  await writeFile(await ctx.input('a.txt'), 'external')
  await assert.rejects(restore(ctx, revision), /изменился/)
  assert.equal(await read(ctx), 'external')
  await writeFile(await ctx.input('a.txt'), '\uFEFF$& new\r\n')
  assert.equal(await restore(ctx, revision), 'a.txt')
  assert.equal(await read(ctx), '\uFEFFold\r\n')
})

test('ambiguous edits, overwrites and traversal are rejected', async t => {
  const ctx = await setup(t)
  await writeFile(await ctx.input('a.txt'), 'old old')
  await assert.rejects(tools['code.edit'](edit, ctx), /неоднозначен/)
  await assert.rejects(tools['files.create']({ path: 'a.txt', content: 'new' }, ctx))
  for (const name of ['../x', 'a/../../x', '..\\x', '.git/config', path.join(ctx.home, 'x')]) {
    await assert.rejects(tools['files.move']({ from: 'a.txt', to: name }, ctx))
    await assert.rejects(tools['files.trash']({ path: name }, ctx))
  }
  assert.equal(await read(ctx), 'old old')
})

test('trash restore never replaces a newly created file', async t => {
  const ctx = await setup(t)
  const { revision } = await tools['files.trash']({ path: 'a.txt' }, ctx)
  await assert.rejects(read(ctx), { code: 'ENOENT' })
  await writeFile(await ctx.output('a.txt'), 'new owner')
  await assert.rejects(restore(ctx, revision))
  assert.equal(await read(ctx), 'new owner')
})

test('terminal.run passes shell metacharacters literally and reports non-zero exit', async t => {
  const ctx = await setup(t)
  const arg = 'test & echo unexpected | echo not-expanded > injected.txt'
  const result = await tools['terminal.run']({
    command: process.execPath, args: ['-e', 'process.stdout.write(process.argv[1]);process.exitCode=3', arg]
  }, ctx)
  assert.equal(result.exitCode, 3)
  assert.equal(result.stdout, arg)
  await assert.rejects(read(ctx, 'injected.txt'), { code: 'ENOENT' })
})

test('all destructive operations verify the approved content before changing it', async t => {
  const ctx = await setup(t)
  for (const [tool, args] of [['code.edit', edit], ['files.trash', { path: 'a.txt' }], ['files.move', { from: 'a.txt', to: 'b.txt' }]]) {
    const expectedHash = await fingerprint(ctx, { tool, args })
    const external = 'old ' + tool
    await writeFile(await ctx.input('a.txt'), external)
    await assert.rejects(tools[tool](args, { ...ctx, expectedHash }), /изменился/)
    assert.equal(await read(ctx), external)
    await assert.rejects(read(ctx, 'b.txt'), { code: 'ENOENT' })
  }
  assert.deepEqual(await revisions(ctx), [])
})

test('move undo only succeeds when target is unchanged and old path is free', async t => {
  const ctx = await setup(t)
  const { revision } = await tools['files.move']({ from: 'a.txt', to: 'folder/b.txt' }, ctx)
  await assert.rejects(read(ctx), { code: 'ENOENT' })
  const moved = await ctx.input('folder/b.txt')
  await writeFile(moved, 'changed')
  await assert.rejects(restore(ctx, revision), /изменился/)
  assert.equal(await read(ctx, 'folder/b.txt'), 'changed')
  await writeFile(moved, '\uFEFFold\r\n')
  const conflict = await ctx.output('a.txt')
  await writeFile(conflict, 'new owner')
  await assert.rejects(restore(ctx, revision))
  assert.equal(await read(ctx), 'new owner')
  await rm(conflict)
  assert.equal(await restore(ctx, revision), 'a.txt')
  await assert.rejects(read(ctx, 'folder/b.txt'), { code: 'ENOENT' })
  assert.equal(await read(ctx), '\uFEFFold\r\n')
  assert.equal((await revisions(ctx))[0].restored, true)
  await assert.rejects(restore(ctx, revision), /уже/)
})

test('trash and edits restore original bytes and permissions, latest revision first', async t => {
  const ctx = await setup(t)
  const file = await ctx.input('a.txt')
  await chmod(file, 0o750)
  const mode = (await stat(file)).mode & 0o777
  const first = await tools['code.edit'](edit, ctx)
  const last = await tools['files.trash']({ path: 'a.txt' }, ctx)
  const list = await revisions(ctx)
  assert.deepEqual(list.map(r => [r.id, r.deleted, r.restored]), [[last.revision, true, false], [first.revision, false, false]])
  assert.ok(list.every(r => Number.isFinite(r.created) && r.name === 'a.txt'))
  await restore(ctx, last.revision)
  assert.equal((await stat(file)).mode & 0o777, mode)
  await chmod(file, 0o600)
  await restore(ctx, first.revision)
  assert.equal((await stat(file)).mode & 0o777, mode)
  assert.equal(await read(ctx), '\uFEFFold\r\n')
  assert.deepEqual(await revisions({ ...ctx, projectId: randomUUID() }), [])
})

test('damaged backups and unsafe metadata cannot overwrite project files', async t => {
  const ctx = await setup(t)
  const { revision } = await tools['code.edit'](edit, ctx)
  const base = path.join(ctx.home, 'history', ctx.projectId, revision)
  await writeFile(base + '.bak', 'bad')
  await assert.rejects(restore(ctx, revision), /повреждена/)
  await writeFile(base + '.json', JSON.stringify({ name: '../outside', hash: null }))
  await assert.rejects(restore(ctx, revision))
  await assert.rejects(restore(ctx, '../outside'))
  assert.deepEqual(await revisions(ctx), [])
  assert.equal(await read(ctx), '\uFEFF$& new\r\n')
})

test('a concurrent destination change during move leaves both files intact', async t => {
  const ctx = await setup(t)
  let copied = false
  const input = async name => {
    if (name === 'b.txt') copied = true
    if (name === 'a.txt' && copied) await writeFile(await ctx.input('b.txt'), 'external')
    return ctx.input(name)
  }
  await assert.rejects(tools['files.move']({ from: 'a.txt', to: 'b.txt' }, { ...ctx, input }), /Перенос прерван/)
  assert.equal(await read(ctx), '\uFEFFold\r\n')
  assert.equal(await read(ctx, 'b.txt'), 'external')
  assert.deepEqual(await revisions(ctx), [])
})

test('only the 100 most recent history entries are returned', async t => {
  const ctx = await setup(t)
  const dir = path.join(ctx.home, 'history', ctx.projectId)
  await mkdir(dir, { recursive: true })
  await Promise.all(Array.from({ length: 105 }, (_, created) =>
    writeFile(path.join(dir, randomUUID() + '.json'), JSON.stringify({ name: 'a.txt', hash: null, created }))))
  const list = await revisions(ctx)
  assert.equal(list.length, 100)
  assert.equal(list[0].created, 104)
  assert.equal(list.at(-1).created, 5)
})
