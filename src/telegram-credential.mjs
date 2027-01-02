import {readFile,writeFile,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {dpapi} from './models/remote.mjs'
import {check} from './validate.mjs'

// SQLite/export contains a reference only. The key stays in this user's
// Windows DPAPI vault file, independent of the database and backup snapshots.
function filename(store,ref) {
  check(typeof ref==='string' && /^[a-f0-9-]{36}$/.test(ref),'Ссылка на ключ')
  return join(store.home,'telegram-'+ref+'.dpapi')
}
const context=device=>({id:device.id,base:device.url,service:'telegram:'+device.owner})

export async function protect(store,device,signal) {
  if(process.platform!=='win32') return
  const ref=crypto.randomUUID()
  const sealed=await dpapi(true,device.token,context(device),signal)
  signal.throwIfAborted()
  await writeFile(filename(store,ref),sealed,{flag:'wx',mode:0o600})
  if(signal.aborted) {
    await forget(store,ref)
    signal.throwIfAborted()
  }
  return ref
}

export async function recover(store,device,signal) {
  const sealed=await readFile(filename(store,device.ref),{encoding:'utf8',signal})
  return dpapi(false,sealed,context(device),signal)
}

export async function forget(store,ref) {
  if(!ref) return true
  try {
    await unlink(filename(store,ref))
    return true
  } catch(error) {
    return error.code==='ENOENT'
  }
}
