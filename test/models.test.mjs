import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { EventEmitter, once } from 'node:events'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { PassThrough } from 'node:stream'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chat, importModel, listModels, pullModel, stopModels } from '../src/models/index.mjs'

const prompt = [{ role: 'user', content: 'Привет!' }]

async function setup(t, respond) {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    const body = req.headers['content-type'] === 'application/json' ? JSON.parse(bytes.toString()) : bytes
    requests.push({ path: req.url, method: req.method, body })
    const result = respond(req.url, body, res, req.method)
    if (result !== undefined) res.end(typeof result === 'string' ? result : JSON.stringify(result))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = 'http://127.0.0.1:' + server.address().port
  return { config: { provider: 'ollama', model: 'test', url }, requests }
}

async function makeGGUF(t, data = Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(4096)])) {
  const dir = await mkdtemp(path.join(tmpdir(), 'free-code-model-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'Модель 1.gguf')
  await writeFile(file, data)
  return { data, file, dir }
}

test('Ollama streams UTF-8 across chunks and excludes cloud models by tag and metadata', async t => {
  const { config, requests } = await setup(t, (url, body, res) => {
    if (url === '/api/tags') return { models: [
      { name: 'qwen:4b', size: 12, capabilities: ['vision'] },
      { name: 'foo:cloud' }, { name: 'foo:20b-cloud' }, { name: 'alias', remote_model: 'abc' },
      { name: 'cloudy:4b' },
    ] }
    if (url === '/api/show') return { capabilities: ['vision'] }
    const bytes = Buffer.from('{"message":{"content":"Это "},"done":false}\n{"message":{"content":"ответ"},"done":true}')
    const i = bytes.indexOf('Э') + 1
    res.write(bytes.subarray(0, i))
    setImmediate(() => res.end(bytes.subarray(i)))
  })
  assert.deepEqual(await listModels(config), [{ name: 'qwen:4b', size: 12, capabilities: ['vision'] }, { name: 'cloudy:4b' }])
  const parts = []
  const result = await chat({ ...config, vision: true }, [{ ...prompt[0], images: ['YWJj'] }], token => parts.push(token))
  assert.deepEqual(parts, ['Это ', 'ответ'])
  assert.equal(result, 'Это ответ')
  assert.equal(requests[2].path, '/api/chat')
  assert.deepEqual(requests[2].body.messages[0].images, ['YWJj'])
  assert.deepEqual(requests[2].body.options, { temperature: 0.3, num_ctx: 8192 })
})

test('local lists identify anonymous models using metadata only when it is present',async t=>{
  const {config}=await setup(t, url=>url==='/api/tags'?{models:[
    {name:'tiny:latest',details:{parameter_size:'494.03M'}},
    {name:'big:latest',details:{parameter_size:'32.5B'}},
    {name:'unknown',details:{parameter_size:'no size'}}
  ]}:{data:[
    {id:'test',meta:{n_params:2900010000}},
    {id:'local',params_string:'26B-A4B'}
  ]})
  assert.deepEqual(await listModels(config),[
    {name:'tiny:latest',parameterCount:494030000},{name:'big:latest',parameterCount:32500000000},{name:'unknown'}
  ])
  assert.deepEqual(await listModels({...config,provider:'openai',url:config.url+'/v1'}),[
    {name:'test',parameterCount:2900010000},{name:'local',parameterCount:26000000000}
  ])
})

test('Ollama checks remote aliases before sending messages', async t => {
  const { config, requests } = await setup(t, () => ({ remote_host: 'https://ollama.com' }))
  await assert.rejects(chat({ ...config, model: 'qwen:cloud' }, prompt), /Облачные/)
  await assert.rejects(pullModel(config, 'test:32b-cloud'), /Облачные/)
  await assert.rejects(chat(config, prompt), /Облачные/)
  assert.deepEqual(requests, [{ path: '/api/show', method: 'POST', body: { model: 'test' } }])
})

test('OpenAI API supports list, streamed SSE, image parts and plain JSON replies', async t => {
  const { config, requests } = await setup(t, (url, body) => {
    if (url === '/v1/models') return { data: [{ id: 'my-local-model' }] }
    if (body.model === 'no-stream') return { choices: [{ message: { content: 'ответ' } }] }
    return ': keep-alive\r\ndata: {"choices":[{"delta":{"content":"ок"}}]}\r\n\r\ndata: [DONE]\n'
  })
  config.provider = 'openai'
  config.url += '/v1/'
  assert.deepEqual(await listModels(config), [{ name: 'my-local-model' }])
  assert.equal(await chat({ ...config, vision: true }, [{ ...prompt[0], images: ['YWJj'] }]), 'ок')
  assert.equal(requests[1].path, '/v1/chat/completions')
  assert.equal(requests[1].body.messages[0].content[1].image_url.url, 'data:image/png;base64,YWJj')
  assert.equal(await chat({ ...config, model: 'no-stream' }, prompt), 'ответ')
})

test('No non-local hosts, credentials, query strings, redirects or invalid parameters', async t => {
  const { config, requests } = await setup(t, (url, body, res) => {
    res.writeHead(307, { Location: '/redirect-target' })
    return ''
  })
  for (const url of ['https://example.org', 'ftp://localhost', 'http://127.0.0.1@evil.org', 'http://me@localhost', 'http://localhost?x=1']) {
    await assert.rejects(listModels({ ...config, url }), /локальн/)
  }
  await assert.rejects(chat({ ...config, context: -1 }, prompt), /Контекст/)
  await assert.rejects(chat(config, [{ ...prompt[0], images: ['YWJj'] }]), /зрения/)
  await assert.rejects(pullModel(config, '../foo'), /имя/)
  await assert.rejects(listModels(config), /307/)
  assert.equal(requests.length, 1)
})

test('API errors, incomplete stream, malformed JSON and mid-stream cancellation', async t => {
  const { config } = await setup(t, (url, body, res) => {
    if (url === '/api/show') return {}
    if (body.model === 'error') { res.statusCode = 404; return { error: 'model missing' } }
    if (body.model === 'malformed') return 'not-json\n'
    if (body.model === 'truncated') return { message: { content: 'partial' } }
    if (body.model === 'event-error') return { error: 'out of memory' }
    res.write('{"message":{"content":"текст"}}\n')
  })
  for (const [model, pattern] of [['error', /model missing/], ['malformed', /JSON/], ['truncated', /оборвался/], ['event-error', /out of memory/]]) {
    await assert.rejects(chat({ ...config, model }, prompt), pattern)
  }
  const controller = new AbortController()
  await assert.rejects(chat(config, prompt, () => controller.abort(), controller.signal), { name: 'AbortError' })
  await assert.rejects(listModels(config, controller.signal), { name: 'AbortError' })
})

test('Ollama pull progress and failed transfer', async t => {
  const { config, requests } = await setup(t, (_, body) => body.model === 'broken'
    ? '{"status":"downloading"}' : '{"status":"pulling","total":20,"completed":5}\n{"status":"success"}\n')
  const log = []
  await pullModel(config, 'qwen2.5-coder:7b', msg => log.push(msg))
  assert.deepEqual(log, ['pulling 25%', 'Готово'])
  assert.equal(requests[0].path, '/api/pull')
  await assert.rejects(pullModel(config, 'broken'), /прервала/)
})

test('GGUF import uses hash, optional blob upload, then create with original filename', async t => {
  const { data, file } = await makeGGUF(t)
  const digest = 'sha256:' + createHash('sha256').update(data).digest('hex')
  let cached = false
  const { config, requests } = await setup(t, (url, body, res, method) => {
    if (method === 'HEAD') res.statusCode = cached ? 200 : 404
    else if (url.endsWith('create')) return { status: 'success' }
    else res.statusCode = 201
    return ''
  })
  await importModel(config, file, 'custom')
  assert.equal(requests[0].path, '/api/blobs/' + digest)
  assert.deepEqual(requests[1].body, data)
  assert.deepEqual(requests[2].body, { model: 'custom', stream: true, files: { [path.basename(file)]: digest } })
  cached = true
  await importModel(config, file, 'custom2')
  assert.deepEqual(requests.slice(3).map(r => r.method), ['HEAD', 'POST'])
})

test('GGUF rejects invalid files, relative paths and arbitrary server names', async t => {
  const { file } = await makeGGUF(t, Buffer.alloc(64))
  await assert.rejects(importModel({ provider: 'ollama' }, file, 'custom'), /заголовка/)
  await assert.rejects(importModel({ provider: 'ollama' }, 'x.gguf', 'custom'), /полный/)
  await assert.rejects(listModels({ provider: 'llama', llamaPath: process.execPath, gguf: file }), /llama-server/)
  const valid = await makeGGUF(t)
  await assert.rejects(listModels({ provider: 'llama', llamaPath: path.join(valid.dir, 'llama-server'), gguf: valid.file }), /запустить llama-server/)
  stopModels()
})

test('llama-server stays on loopback, reuses loaded model and stops on demand', async t => {
  const { file, data } = await makeGGUF(t)
  let runs = 0, kills = 0
  const mock = t.mock.method(childProcess, 'spawn', (exe, args, opts) => {
    runs++
    assert.equal(exe, 'llama-server')
    assert.ok(!opts.shell)
    const arg = key => args[args.indexOf(key) + 1]
    assert.equal(arg('--model'), file)
    assert.equal(arg('--host'), '127.0.0.1')
    assert.equal(arg('--ctx-size'), '4096')
    assert.match(arg('--api-key'), /^[a-f0-9]{64}$/)
    const server = createServer((req, res) => {
      if (req.url === '/health') return res.end('{"status":"ok"}')
      if (req.url === '/v1/models') {
        assert.equal(req.headers.authorization, 'Bearer ' + arg('--api-key'))
        return res.end('{"data":[{"meta":{"n_params":490000000}}]}')
      }
      assert.equal(req.url, '/v1/chat/completions')
      assert.equal(req.headers.authorization, 'Bearer ' + arg('--api-key'))
      res.end('data: {"choices":[{"delta":{"content":"готово"},"finish_reason":"stop"}]}\n')
    })
    server.listen(Number(arg('--port')), arg('--host'))
    const child = new EventEmitter()
    child.stderr = new PassThrough()
    child.exitCode = child.signalCode = null
    child.kill = () => {
      kills++
      child.exitCode = 0
      server.close()
      child.emit('close', 0)
    }
    return child
  })
  syncBuiltinESMExports()
  t.after(() => { stopModels(); mock.mock.restore(); syncBuiltinESMExports() })
  const config = { provider: 'llama', gguf: file, context: 4096 }
  const [a, b] = await Promise.all([listModels(config), listModels(config)])
  assert.deepEqual(a, [{ name: 'Модель 1', size: data.length }])
  assert.deepEqual(b, a)
  assert.equal((await listModels(config,undefined,{identify:true}))[0].parameterCount,490000000)
  assert.equal(await chat(config, prompt), 'готово')
  assert.equal(runs, 1)
  stopModels()
  stopModels()
  assert.equal(kills, 1)
})
