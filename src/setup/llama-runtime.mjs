import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { checksum, packageTools } from './download.mjs'
import { dualCandidate } from '../../public/model-sizes.mjs'
import { selectDual } from './dual-gpu.mjs'

const run = promisify(execFile)
const release = 'b13837'

// Official Windows x64 release. Install only the local server and its dependencies.
// https://github.com/ggml-org/llama.cpp/releases/tag/b13837
const builds = {
  cpu: {
    name: 'llama.cpp CPU', bytes: 27825826,
    sha: '34849d991854bd5c1fe021415e14e872ff58152adc56b51ac91d1e5d3fbe7883',
    size: 51840797, digest: '1ebd6e3fd621d6277093e7d8f5ca81b022b679e1327dc7368e3a84abb8fb337b'
  },
  vulkan: {
    name: 'llama.cpp Vulkan', bytes: 31243733,
    sha: 'ec871399ee85e862c5c4062e423d11ecbaeefb13707724241fae65d44aad5ccd',
    size: 60465949, digest: 'aa2f6d08f6e661f55201033f28ff4dfed949f47c28a444d9f6caddfa85520a8d'
  }
}
export const runtimeBytes = builds.cpu.bytes + builds.vulkan.bytes
export const runtimeSizes = { cpu: builds.cpu.bytes, gpu: builds.vulkan.bytes, auto: runtimeBytes }
function archive(kind) {
  const {name,bytes,sha}=builds[kind]
  const file='llama-'+release+'-bin-win-'+kind+'-x64.zip'
  return {file,name,bytes,sha,url:'https://github.com/ggml-org/llama.cpp/releases/download/'+release+'/'+file}
}

export async function remainingRuntime(remaining) {
  const [cpu,gpu]=await Promise.all([remaining(archive('cpu')),remaining(archive('vulkan'))])
  return {cpu,gpu,auto:cpu+gpu}
}

const folder = kind => 'llama-' + release + '-' + kind
export function isManagedServerPath(home,exe) {
  return Object.keys(builds).some(kind=>exe===path.join(home,'runtime',folder(kind),'llama-server.exe'))
}

const entries = [
  'llama-server.exe', 'llama-server-impl.dll', 'llama-common.dll', 'llama.dll', 'mtmd.dll',
  'ggml-base.dll', 'ggml.dll', 'ggml-cpu-*.dll', 'libomp.dll', 'LICENSE-LLVM-OpenMP'
]

// A dynamic GGML backend can load another DLL from this directory, so include
// every filename and its digest in the check, including nonselected CPU variants.
async function verify(root, build, signal) {
  const invalid = () => Error('Не совпадает контрольная сумма · ' + build.name)
  if (!(await lstat(root)).isDirectory()) throw invalid()
  const names = (await readdir(root)).sort()
  const files = []
  let size = 0
  for (const name of names) {
    signal?.throwIfAborted()
    const file = path.join(root, name)
    const stat = await lstat(file)
    size += stat.size
    if (!stat.isFile() || stat.nlink !== 1 || size > build.size) throw invalid()
    files.push(name + ' ' + await checksum(file, signal))
  }
  if (size !== build.size || createHash('sha256').update(files.join('\n')).digest('hex') !== build.digest) throw invalid()
}

export async function managedBuild(exe, signal) {
  const dir = path.dirname(exe)
  if (path.basename(path.dirname(dir)) !== 'runtime') return
  const kind = Object.keys(builds).find(key => path.basename(dir) === folder(key))
  if (kind) await verify(dir, builds[kind], signal)
  return kind
}

export function llamaEnv() {
  return Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => !/^(?:LLAMA_|GGML_BACKEND_PATH$|FREE_CODE_REQUIRE_DUAL$)/i.test(name)))
}

export function gpuFailure(reason) {
  if (reason==='opencl') return Error('Не удалось задействовать GPU · 2 × AMD FirePro D700 · OpenCL 1.2')
  const hint = reason === 'vulkan-version' ? 'Нужен драйвер с поддержкой Vulkan 1.2 или новее.' :
    'Нет подтверждения выгрузки слоёв модели на видеокарту.'
  return Error('Ускорение GPU недоступно. ' + hint + ' Выберите автоматический режим или CPU.')
}

export async function setupLlamaRuntime({ home, device = 'auto', hardware, progress = () => {}, signal }) {
  if (!['auto', 'cpu', 'gpu'].includes(device)) throw Error('Неизвестный режим ускорения')
  signal?.throwIfAborted()
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Автоустановка доступна для Windows x64')
  const { unpack } = packageTools({ home, progress, signal })
  async function prepare(kind) {
    const build = builds[kind]
    const root = await unpack({
      archive: archive(kind),
      entries: kind === 'cpu' ? entries : [...entries, 'ggml-vulkan.dll'],
      component: build.name, folder: folder(kind), bytes: build.size,
      check: dir => verify(dir, build, signal)
    })
    progress({ phase: 'test', component: build.name })
    const llamaPath = path.join(root, 'llama-server.exe')
    const env=llamaEnv()
    const dual=await selectDual({exe:llamaPath,build:kind,device,gpuLayers:'auto',hardware},signal)
    if (dual) env.GGML_BACKEND_PATH=dual.file
    const { stdout, stderr } = await run(llamaPath, ['--list-devices'],
      { signal, cwd: root, env, windowsHide: true, timeout: 30000, maxBuffer: 128000 })
    if (device === 'gpu' && !(dual && /^\s*FreeCodeD700\s*:/im.test(stdout)) && !/^\s*Vulkan\d+\s*:/im.test(stdout)) {
      throw gpuFailure(/Vulkan 1\.2 required/i.test(stderr) ? 'vulkan-version' : 'unsupported')
    }
    return { llamaPath, device }
  }
  if (device === 'cpu' || (hardware && dualCandidate(hardware)) || (device === 'auto' && hardware?.gpus?.length === 0)) return prepare('cpu')
  try {
    // This build includes CPU backends. If the driver is too old but the
    // process starts, llama.cpp can use them without a second download.
    return await prepare('vulkan')
  } catch (error) {
    signal?.throwIfAborted()
    if (device !== 'auto') throw error
    return prepare('cpu')
  }
}
