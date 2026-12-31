import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createServer } from 'node:http'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { startLlama, stopModels } from '../src/models/llama.mjs'
import { runtimeBytes, runtimeSizes, setupLlamaRuntime } from '../src/setup/llama-runtime.mjs'

async function fixture(t, launch) {
  const home = await mkdtemp(path.join(tmpdir(), 'free-code-llama-gpu-'))
  const gguf = path.join(home, 'Модель.gguf')
  const mmproj = path.join(home, 'Проектор.gguf')
  for (const file of [gguf, mmproj]) await writeFile(file, 'GGUF' + 'x'.repeat(30))
  const config = { gguf, context: 4096, device: 'auto', gpuLayers: 'auto' }
  const starts = []
  const mock = t.mock.method(childProcess, 'spawn', (exe, args, options) => {
    const value = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined
    assert.equal(value('--host'), '127.0.0.1')
    assert.ok(!options.shell)
    const child = new EventEmitter()
    child.stderr = new PassThrough()
    child.exitCode = child.signalCode = null
    const server = createServer((req, res) => res.end('{"status":"ok"}'))
    const close = code => {
      if (child.exitCode !== null) return
      child.exitCode = code
      server.close()
      child.emit('close', code)
    }
    child.kill = () => close(0)
    const start = { child, args, value, close }
    starts.push(start)
    server.listen(Number(value('--port')), value('--host'), () => launch(start, starts.length))
    return child
  })
  syncBuiltinESMExports()
  t.after(async () => {
    stopModels()
    for (const start of starts) start.close(0)
    mock.mock.restore()
    syncBuiltinESMExports()
    await rm(home, { recursive: true, force: true })
  })
  return { home, config, mmproj, starts }
}

test('switching a GGUF profile waits for the previous worker to release its memory',async t=>{
  const {config,starts}=await fixture(t,start=>start.child.stderr.write('offloaded 10/10 layers to GPU\n'))
  await startLlama(config)
  let release
  const stopping=new Promise(resolve=>{
    starts[0].child.kill=()=>{release=()=>starts[0].close(0);resolve()}
  })
  const switching=startLlama({...config,device:'cpu'})
  await stopping
  await new Promise(resolve=>setTimeout(resolve,80))
  const before=starts.length
  release()
  await switching
  assert.equal(before,1)
  assert.equal(starts.length,2)
})

test('GPU status requires an actual layer count and changing model device reloads the server', async t => {
  const { config, starts, mmproj } = await fixture(t, ({ child, value }) => {
    if (value('--gpu-layers') !== '0') {
      child.stderr.write('llama_model_load: using device Vulkan0 (AMD FirePro D700 (FireGL V)) (0001) - 5900 MiB free\n')
      child.stderr.write('load_tensors: offloa')
      child.stderr.write('ded 13/25 layers to GPU\n')
      child.stderr.write('x'.repeat(5000))
    }
  })
  const gpu = { ...config, device: 'gpu', gpuLayers: 13, vision: true, mmproj }
  const status = await startLlama(gpu)
  assert.equal(status.device, 'gpu')
  assert.equal(status.offloadedLayers, 13)
  assert.equal(status.totalLayers, 25)
  assert.equal(status.gpuName, 'AMD FirePro D700 (FireGL V)')
  assert.equal(status.fallback, '')
  assert.equal(starts[0].value('--gpu-layers'), '13')
  assert.equal(starts[0].value('--mmproj'), mmproj)
  assert.equal(await startLlama(gpu), status)
  assert.equal(starts.length, 1)
  await startLlama({ ...gpu, vision: false })
  assert.equal(starts[1].value('--mmproj'), undefined)
  const cpu = await startLlama({ ...config, device: 'cpu', vision: true, mmproj })
  assert.equal(starts[2].value('--gpu-layers'), '0')
  assert.ok(starts[2].args.includes('--no-mmproj-offload'))
  assert.equal(cpu.device, 'cpu')
  assert.equal(cpu.fallback, '')
  assert.equal(starts[0].child.exitCode, 0)
})

test('incompatible Vulkan, empty offload and strict GPU are reported without claiming acceleration', async t => {
  const { config, starts } = await fixture(t, ({ child }, number) => {
    child.stderr.write(number === 1 ? 'ggml_vulkan: Error: Vulkan 1.2 required.\nwarning: no usable GPU found\n' :
      'ggml_vulkan: Vulkan0: AMD Radeon\nload_tensors: offloaded 0/25 layers to GPU\n')
  })
  const fallback = await startLlama(config)
  assert.equal(fallback.device, 'cpu')
  assert.equal(fallback.fallback, 'vulkan-version')
  await assert.rejects(startLlama({ ...config, device: 'gpu' }), /Ускорение GPU недоступно/)
  assert.equal(starts[1].child.exitCode, 0)
  assert.equal(starts[1].value('--gpu-layers'), 'auto')
  const noOffload = await startLlama(config)
  assert.equal(noOffload.device, 'cpu')
  assert.equal(noOffload.fallback, 'no-offload')
  assert.equal(noOffload.totalLayers, 25)
})

test('auto mode retries GPU allocation failure once on CPU and does not retry bad models', async t => {
  const { config, starts } = await fixture(t, ({ child, close }, number) => {
    if (number === 2) return
    child.stderr.write(number === 1 ? 'CUDA error: out of memory\n' : 'error: invalid GGUF\n')
    close(1)
  })
  const status = await startLlama({ ...config, gpuLayers: 40 })
  assert.equal(status.fallback, 'startup')
  assert.equal(status.device, 'cpu')
  assert.equal(starts[0].value('--gpu-layers'), '40')
  assert.equal(starts[1].value('--gpu-layers'), '0')
  await assert.rejects(startLlama({ ...config, gpuLayers: 12 }), /invalid GGUF/)
  assert.equal(starts.length, 3)
})

test('invalid overrides, untrusted projector paths and altered runtime directories cannot start a server', async t => {
  const { home, config, starts } = await fixture(t, () => assert.fail('Unexpected process'))
  for (const gpuLayers of [0, -1, 2.5, '200', 'max', Number.NaN]) {
    await assert.rejects(startLlama({ ...config, gpuLayers }), /слоёв/)
  }
  await assert.rejects(startLlama({ ...config, device: 'external' }), /ускорения/)
  await assert.rejects(startLlama({ ...config, vision: true, mmproj: '../bad.gguf' }), /полный локальный путь/)
  const dir = path.join(home, 'runtime', 'llama-b13837-vulkan')
  await mkdir(dir, { recursive: true })
  const llamaPath = path.join(dir, 'llama-server.exe')
  await writeFile(llamaPath, 'altered')
  await assert.rejects(startLlama({ ...config, llamaPath }), /контрольная сумма/)
  assert.equal(starts.length, 0)
})

test('cancellation during an attempted offload does not silently launch another server', async t => {
  const ctrl = new AbortController()
  const { config, starts } = await fixture(t, ({ child, close }) => {
    child.stderr.write('GPU error: out of device memory')
    ctrl.abort()
    close(1)
  })
  await assert.rejects(startLlama(config, ctrl.signal), { name: 'AbortError' })
  assert.equal(starts.length, 1)
  assert.equal(starts[0].child.exitCode, 1)
})

test('the official runtime size includes both packages and setup honours cancellation before any IO', async () => {
  assert.equal(runtimeSizes.gpu, 31243733)
  assert.equal(runtimeSizes.cpu, 27825826)
  assert.equal(runtimeBytes, runtimeSizes.gpu + runtimeSizes.cpu)
  assert.equal(runtimeSizes.auto, runtimeBytes)
  await assert.rejects(setupLlamaRuntime({ device: 'other' }), /ускорения/)
  await assert.rejects(setupLlamaRuntime({ device: 'gpu', signal: AbortSignal.abort() }), { name: 'AbortError' })
})
