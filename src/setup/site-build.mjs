// Optional Windows compiler for local React previews. No package lifecycle scripts.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { runtime, digest } from '../site-build.mjs'
import { check } from '../validate.mjs'

check(process.platform==='win32' && process.arch==='x64','Сборщик предназначен для Windows x64.')
const valid=data=>data && createHash('sha256').update(data).digest('hex')===digest
const installed=await readFile(runtime).catch(error=>{
  if (error.code!=='ENOENT') throw error
})
if (installed) {
  check(valid(installed),'Контрольная сумма существующего файла не совпадает. Файл не изменён.')
} else {
  const url='https://registry.npmjs.org/@esbuild/win32-x64/-/win32-x64-0.28.2.tgz'
  const response=await fetch(url,{signal:AbortSignal.timeout(60000),redirect:'error'})
  check(response.ok,'Не удалось получить esbuild из реестра npm.')
  const archive=Buffer.from(await response.arrayBuffer())
  check(createHash('sha512').update(archive).digest('base64')===
    '5ebpxr3nWMzrL/rnUI755Jkuee0bHL/Gq0WTF9lvcpv73wAp5eu8MfBUgWK9bhWvZjj7yX8etf/8tI8Ney695g==','Архив не прошёл проверку.')
  const binary=execFileSync(path.join(process.env.SystemRoot,'System32','tar.exe'),['-xzOf','-','package/esbuild.exe'],
    {input:archive,maxBuffer:32*1024**2,windowsHide:true,timeout:30000})
  check(valid(binary),'Файл esbuild не прошёл проверку.')
  await mkdir(path.dirname(runtime),{recursive:true})
  await writeFile(runtime,binary,{flag:'wx'})
}
console.log('esbuild 0.28.2 готов для локального предпросмотра.')
