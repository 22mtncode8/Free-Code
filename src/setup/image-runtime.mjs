import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { checksum } from './download.mjs'

export async function verifyRuntime(root,signal,binaries) {
  const stat=await lstat(root)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Проверьте папку Stable Diffusion')
  // GGML picks a matching CPU backend at runtime. Reject extra loadable modules.
  for (const name of await readdir(root)) {
    if (/\.(exe|dll)$/i.test(name) && !Object.hasOwn(binaries,name)) throw Error('Неизвестный модуль Stable Diffusion')
  }
  for (const [file,sha] of Object.entries(binaries)) {
    const source=path.join(root,file)
    const stat=await lstat(source)
    if (!stat.isFile() || stat.nlink!==1 || stat.size>50000000 || await checksum(source,signal)!==sha) {
      throw Error('Не совпадает контрольная сумма · '+file)
    }
  }
}


export async function checkedModel(home,spec,signal) {
  const file=path.join(home,'runtime','packages',spec.file)
  const info=await lstat(file)
  if (!info.isFile() || info.nlink!==1 || info.size!==spec.bytes || await checksum(file,signal)!==spec.sha) {
    throw Error('Проверьте установку · '+spec.name)
  }
  return file
}
