// Optional, for maintainers. The Windows ZIP ships the verified accelerator.
// Rebuild with Zig 0.14.1 on Windows x64, using the exact GGML v3 ABI of b13837.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const build=path.join(root,'.omx','fc-gpu-build')
const output=path.join(root,'windows','dual')
const zig=process.env.ZIG || 'zig'
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const ggml='https://raw.githubusercontent.com/ggml-org/llama.cpp/46974534e211561782ef15fe145db495d09871de/ggml/'
const cl='https://raw.githubusercontent.com/KhronosGroup/OpenCL-Headers/v2025.07.22/'
const headers=[
  [ggml+'include/ggml.h','ggml.h','08e576b8622d7b44f1c790ff0b64caa986c557e977c350a9e9df999ecd1ac159'],
  [ggml+'include/ggml-alloc.h','ggml-alloc.h','d759012aa9a7ec0bc9b23a690d17bb42d56d839b2131d7ac3e65d45f764eac84'],
  [ggml+'include/ggml-backend.h','ggml-backend.h','9c6ae50c00c698b4433166dc2e938863c84245a57ab2db4c99601466d8b80482'],
  [ggml+'src/ggml-backend-impl.h','ggml-backend-impl.h','559808cf0ebe3a29ad5e08c9dac6ea458d90261cc4bb9f02294fa7071c61648f'],
  [cl+'CL/cl.h','CL/cl.h','0e695976bc3014c8376efc6436ef4dafce25deb74ddd7b1c8c07924444f293fc'],
  [cl+'CL/cl_version.h','CL/cl_version.h','1b161f73c0f0b07121314055f75df6c19d6a93e3a0d24202c6f3e2dd1615b2a2'],
  [cl+'CL/cl_platform.h','CL/cl_platform.h','be9647d121bfea20cfac9fe2be2e3ac7851a0dd77a141363dcc72f126a1a358c']
]
async function header([url,filename,sha]) {
  const file=path.join(build,filename)
  const cached=await readFile(file).catch(()=>null)
  if (cached && digest(cached)===sha) return
  const response=await fetch(url,{signal:AbortSignal.timeout(60000),redirect:'error'})
  if (!response.ok) throw Error(filename+' HTTP '+response.status)
  const bytes=Buffer.from(await response.arrayBuffer())
  if (digest(bytes)!==sha) throw Error(filename+' SHA-256')
  await writeFile(file,bytes)
}

await mkdir(path.join(build,'CL'),{recursive:true})
const opts={windowsHide:true,cwd:build,encoding:'utf8',timeout:240000}
if (execFileSync(zig,['version'],opts).trim()!=='0.14.1') throw Error('Use Zig 0.14.1')
await Promise.all(headers.map(header))
const kernel=(await readFile(path.join(output,'quant.cl'),'utf8')).replaceAll('\r\n','\n')
await writeFile(path.join(build,'kernel.h'),'static const char source[] = '+JSON.stringify(kernel)+';\n')
const binary='FreeCode-D700-b13837.dll'
execFileSync(zig,['cc','-target','x86_64-windows-gnu','-std=c17','-O3','-s','-shared','-Wall','-Wextra',
  '-Werror','-Wno-unused-parameter','-I.',path.join(output,'accelerator.c'),'-o',binary],
  {...opts,stdio:'inherit'})
const bytes=await readFile(path.join(build,binary))
if (process.argv.includes('--check')) {
  if (!bytes.equals(await readFile(path.join(output,binary)))) throw Error('Native binary differs from source')
} else await writeFile(path.join(output,binary),bytes)
console.log(binary,digest(bytes))

if (process.argv.includes('--test')) {
  const {managedBuild,llamaEnv}=await import('../src/setup/llama-runtime.mjs')
  const home=process.env.FREE_CODE_DUAL_TEST_HOME
  if (!home || !path.isAbsolute(home)) throw Error('Set FREE_CODE_DUAL_TEST_HOME to a local profile')
  const dir=path.join(home,'runtime','llama-b13837-cpu')
  if (await managedBuild(path.join(dir,'llama-server.exe'))!=='cpu') throw Error('Expected b13837')
  const env=llamaEnv()
  const integration=path.join(build,'IntegrationTest.exe')
  const math=path.join(build,'MathTest.exe')
  const compiler=path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
  const test={...opts,stdio:'inherit',env}
  execFileSync(compiler,['/nologo','/warnaserror+','/optimize+','/platform:x64','/out:'+math,path.join(output,'MathTest.cs')],test)
  execFileSync(zig,['cc','-target','x86_64-windows-gnu','-std=c17','-O2','-Wall','-Wextra','-Werror',
    '-Wno-unused-parameter','-I.',path.join(output,'IntegrationTest.c'),'-o',integration],test)
  execFileSync(math,[path.join(dir,'ggml-base.dll'),path.join(output,'quant.cl')],test)
  execFileSync(integration,[],{...test,cwd:dir})
}
