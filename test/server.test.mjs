import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { startServer } from '../src/server.mjs'
import { rememberModels } from '../src/model-access.mjs'

// Use real HTTP, including for decisions while an NDJSON response is open.
// node:http lets us supply the Host header independently of the connection URL.
async function fixture(t, generate = async () => { throw new Error('Unexpected model request') }) {
  const root = await mkdtemp(join(tmpdir(), 'free-code-http-'))
  const home = join(root, 'data')
  let app
  t.after(async () => {
    await app?.close()
    await rm(root, { force: true, recursive: true, maxRetries: 3 })
  })
  async function restart() {
    await app?.close()
    app = undefined
    app = await startServer({ home, generate })
    return app.token
  }
  const token = await restart()
  function post(url, data, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = request(app.origin + url, {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: {
          'Content-Type': 'application/json', Origin: app.origin,
          Authorization: 'Bearer ' + app.token, ...headers
        }
      }, resolve)
      req.on('error', reject)
      req.end(JSON.stringify(data))
    })
  }
  async function receive(url, data, status = 200, headers) {
    const response = await post(url, data, headers)
    const chunks = []
    for await (const chunk of response) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    assert.equal(response.statusCode, status, body.toString().slice(0, 500))
    return { headers: response.headers, body }
  }
  async function api(op, params = {}, status = 200, headers) {
    const { body } = await receive('/api', { op, ...params }, status, headers)
    const value = JSON.parse(body)
    if (status !== 200) assert.ok(value.error)
    return value
  }
  async function run(chat, text, onEvent, extra = {}) {
    const res = await post('/stream', { op: 'run', chat, text, ...extra })
    assert.equal(res.statusCode, 200)
    assert.match(res.headers['content-type'], /^application\/x-ndjson/)
    const events = []
    for await (const line of createInterface({ input: res, crlfDelay: Infinity })) {
      const event = JSON.parse(line)
      events.push(event)
      await onEvent?.(event)
    }
    const last = events.at(-1)
    assert.equal(last?.type, 'end', JSON.stringify(last))
    return events
  }
  const state = await api('state')
  const discovered=items=>rememberModels(app.api.store,app.api.store.config().model,items)
  return { root, token, restart, api, receive, post, run, state, discovered, chat: state.chats[0].id, project: state.chats[0].project }
}

const create = path => '/run files.create ' + JSON.stringify({ path, content: 'Привет из Free Code!' })
const messages = events => events.filter(event => event.type === 'message').map(event => event.message)

test('HTTP checks Host, Origin, fetch site, bearer and JSON before processing data', async t => {
  const { api, receive, state } = await fixture(t)
  for (const headers of [
    { Host: 'untrusted.invalid' }, { Origin: 'https://untrusted.invalid' }, { Origin: 'null' },
    { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'cross-site' },
    { Authorization: '' }, { Authorization: 'Bearer incorrect' }
  ]) {
    await api('newProject', { name: 'Недопустимый проект' }, 403, headers)
  }
  for (const endpoint of ['/stream', '/preview']) {
    await receive(endpoint, {}, 403, { Authorization: '' })
  }
  await api('state', {}, 400, { 'Content-Type': 'text/plain' })
  await api('unknown', {}, 400)
  const { headers } = await receive('/api', { op: 'state' })
  assert.equal(headers['cache-control'], 'no-store')
  assert.equal(headers['x-content-type-options'], 'nosniff')
  assert.deepEqual((await api('state')).projects, state.projects)
})

test('SQLite persists settings, projects, chats and messages, revokes old tokens and keeps project files', async t => {
  const { api, receive, restart, run, root, token } = await fixture(t)
  const folder = join(root, 'Проект с пробелами')
  await mkdir(folder)
  const project = (await api('newProject', { name: 'Новый', folder })).id
  const first = (await api('state')).chats.find(c => c.project === project)
  const { id: chat } = await api('newChat', { project })
  await api('rename', { kind: 'project', id: project, name: 'Финальный' })
  await api('rename', { kind: 'chat', id: chat, name: 'Второй' })
  const config = await api('settings', { patch: {
    theme: 'dark', permissions: { write: 'allow' }, model: { model: 'offline-stub', temperature: 0.1 }
  } })
  await api('settings', { patch: { permissions: { write: 'invalid' } } }, 400)
  await api('settings', { patch: { model: { url: 'https://example.invalid' } } }, 400)
  const events = await run(chat, create('документ.txt'))
  assert.ok(!events.some(event => event.type === 'approval'))
  const saved = messages(events)
  assert.deepEqual(saved.map(m => m.role), ['user', 'tool'])
  assert.equal(saved[1].detail.failed, false)
  assert.equal(saved[1].detail.path, 'документ.txt')
  assert.notEqual(await restart(), token)
  await api('state', {}, 403, { Authorization: 'Bearer ' + token })
  const state = await api('state')
  assert.deepEqual(state.config, config)
  assert.equal(state.projects.find(p => p.id === project).name, 'Финальный')
  assert.equal(state.chats.find(c => c.id === chat).name, 'Второй')
  assert.deepEqual(await api('messages', { chat }), saved)
  assert.deepEqual(await api('messages', { chat, before: saved[1].seq }), [saved[0]])
  assert.deepEqual(await api('messages', { chat: first.id }), [])
  assert.equal((await api('search', { query: 'ДОКУМЕНТ' }))[0].chat, chat)
  assert.ok((await api('files', { project })).some(entry => entry.path === 'документ.txt'))
  const preview = await receive('/preview', { project, path: 'документ.txt' })
  assert.match(preview.headers['content-type'], /^text\/plain/)
  assert.equal(preview.body.toString(), 'Привет из Free Code!')
  await api('remove', { kind: 'chat', id: first.id })
  await api('remove', { kind: 'project', id: project })
  const after = await api('state')
  assert.ok(!after.projects.some(p => p.id === project))
  assert.ok(!after.chats.some(c => c.project === project))
  await api('messages', { chat }, 400)
  assert.deepEqual(await api('search', { query: 'ДОКУМЕНТ' }), [])
  assert.equal(await readFile(join(folder, 'документ.txt'), 'utf8'), 'Привет из Free Code!')
})

test('approvals are single-use, stop and refusal block writes, changed permissions are rechecked', async t => {
  const { run, api, chat, project } = await fixture(t)
  for (const action of ['decline', 'stop', 'grant', 'revoke']) {
    const path = action + '.txt'
    let approval
    const events = await run(chat, create(path), async event => {
      if (event.type !== 'approval') return
      assert.equal(approval, undefined)
      approval = event.id
      assert.equal(event.call.tool, 'files.create')
      assert.equal(event.call.args.path, path)
      assert.equal(event.chat, chat)
      assert.deepEqual(event.permissions, ['write'])
      assert.ok(!(await api('files', { project })).some(f => f.path === path))
      assert.ok((await api('state')).active.includes(chat))
      await api('remove', { kind: 'project', id: project }, 400)
      await api('decide', { id: approval, allow: 'true' }, 400)
      if (action === 'stop') return api('stop', { chat })
      if (action === 'revoke') await api('settings', { patch: { permissions: { write: 'deny' } } })
      await api('decide', { id: approval, allow: action !== 'decline' })
    })
    assert.ok(approval)
    await api('decide', { id: approval, allow: true }, 400)
    assert.equal((await api('files', { project })).some(f => f.path === path), action === 'grant')
    const result = messages(events).at(-1)
    if (action === 'stop') assert.equal(result.role, 'error')
    else assert.equal(result.detail.failed, action !== 'grant')
    assert.deepEqual((await api('state')).active, [])
  }
})

test('disabled plugins, denied writes, readonly and chat modes cannot be bypassed by /run', async t => {
  const { run, api, chat, project, restart } = await fixture(t)
  await api('toggle', { id: 'unknown', enabled: true }, 400)
  await api('toggle', { id: 'files', enabled: false })
  await restart()
  assert.ok(!(await api('state')).installed.includes('files'))
  for (const [mode, write, enabled] of [
    ['agent', 'allow', false], ['agent', 'deny', true], ['readonly', 'allow', true], ['chat', 'allow', true]
  ]) {
    await api('toggle', { id: 'files', enabled })
    await api('settings', { patch: { mode, permissions: { write } } })
    const events = await run(chat, create('blocked.txt'))
    assert.ok(!events.some(event => event.type === 'approval'))
    assert.equal(messages(events).at(-1).detail.failed, true)
    assert.ok(!(await api('files', { project })).some(f => f.path === 'blocked.txt'))
  }
})

test('a disconnected stream cancels its pending approval without blocking another chat', async t => {
  const { post, run, receive, api, chat, project } = await fixture(t)
  const other = await api('newChat', { project })
  const pending = await post('/stream', { op: 'run', chat, text: create('orphan.txt') })
  const lines = createInterface({ input: pending, crlfDelay: Infinity })
  let approval
  for await (const line of lines) {
    const event = JSON.parse(line)
    if (event.type !== 'approval') continue
    approval = event.id
    const duplicate = await receive('/stream', { op: 'run', chat, text: '/run files.list' })
    assert.equal(JSON.parse(duplicate.body.toString().trim()).type, 'failure')
    const concurrent = await run(other.id, '/run files.list')
    assert.equal(messages(concurrent).at(-1).detail.failed, false)
    pending.destroy()
    break
  }
  assert.ok(approval)
  // HTTP close propagation can take a tick, especially on Windows.
  const timeout = Date.now() + 3000
  while (Date.now() < timeout && (await api('state')).active.includes(chat)) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.deepEqual((await api('state')).active, [])
  await api('decide', { id: approval, allow: true }, 400)
  assert.ok(!(await api('files', { project })).some(f => f.path === 'orphan.txt'))
})

test('an installed SKILL.md and attachment reach the local model, tool result returns through NDJSON', async t => {
  const calls = []
  const { run, api, chat, project, restart, discovered } = await fixture(t, async (config, history, onToken, signal) => {
    calls.push({ config, history, aborted: signal.aborted })
    const answer = calls.length === 1 ? '{"tool":"files.list","args":{}}' : 'Готово ✓'
    onToken(answer.slice(0, 2))
    onToken(answer.slice(2))
    return answer
  })
  const text = '---\nname: qa-review\ndescription: Локальная проверка\n---\n\nПроверяй метку FC-QA-417.'
  const skill = await api('parseSkill', { text })
  await api('saveSkill', { skill })
  await api('saveSkill', { skill }, 400)
  // Custom skills require the engine to confirm the model tier. An arbitrary
  // name alone now grants only the basic tool set.
  discovered([{name:'test-local',parameterCount:7e9}])
  // With the minimum context the pinned skill must survive prompt trimming.
  await api('settings', { patch: { model: { model: 'test-local', context: 1024 } } })
  await restart()
  assert.ok((await api('state')).installed.includes(skill.id))
  assert.match(await api('exportSkill', { id: skill.id }), /FC-QA-417/)
  const path = await api('attach', { project, name: 'input.txt', data: Buffer.from('данные FC-EXT-16').toString('base64') })
  const events = await run(chat, '/qa-review покажи файлы', undefined, { attachments: [path] })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].config.model, 'test-local')
  assert.equal(calls[0].config.context, 1024)
  assert.equal(calls[0].aborted, false)
  assert.equal(calls[0].history[0].role, 'system')
  assert.match(calls[0].history[0].content, /FC-QA-417/)
  assert.match(calls[0].history.at(-1).content, /данные FC-EXT-16/)
  assert.match(calls[1].history.at(-1).content, /files\.list/)
  assert.match(calls[1].history.at(-1).content, /Вложения/)
  assert.equal(events.filter(e => e.type === 'token').slice(-2).map(e => e.text).join(''), 'Готово ✓')
  const rows = messages(events)
  assert.deepEqual(rows.map(m => m.role), ['user', 'tool', 'assistant'])
  assert.ok(rows[0].detail.skills.includes(skill.id))
  assert.equal(rows.at(-1).content, 'Готово ✓')
  await api('removeSkill', { id: skill.id })
  assert.ok(!(await api('state')).catalog.some(p => p.id === skill.id))
  const removed = await run(chat, '/qa-review ещё раз')
  assert.equal(messages(removed).at(-1).role, 'error')
  assert.equal(calls.length, 2)
})

test('stopping an in-flight generation aborts the provider and saves partial text', async t => {
  let stopped = false
  const { api, run, chat } = await fixture(t, async (_config, _messages, token, signal) => {
    token('Часть ответа')
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    stopped = true
    signal.throwIfAborted()
  })
  await api('settings', { patch: { model: { model: 'test-local' } } })
  const events = await run(chat, 'Запрос', async e => {
    if (e.type === 'token') await api('stop', { chat })
  })
  assert.equal(stopped, true)
  const saved = messages(events)
  assert.equal(saved[1].content, 'Часть ответа')
  assert.equal(saved[1].detail.stopped, true)
  assert.equal(saved.at(-1).role, 'error')
  assert.deepEqual(await api('messages', { chat }), saved)
  assert.deepEqual((await api('state')).active, [])
})
