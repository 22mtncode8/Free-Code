import path from 'node:path'
import { lstat } from 'node:fs/promises'
import { check } from '../validate.mjs'
import { checksum } from './download.mjs'
import { reveal } from '../native.mjs'

// Verified against Microsoft winget-pkgs: Roblox.RobloxStudio 1.6.3.172 and
// Unity.UnityHub 4.0.4.65535. Never trust a new binary at a rolling publisher URL.
export const installers={
  roblox: {
    name: 'Roblox Studio',
    url: 'https://setup.rbxcdn.com/RobloxStudioInstaller.exe',
    sha: 'a0c1bb12fc1a78ffd74fa28442bbd8c54bc0933fa65c61b2605bb2011b108533',
    bytes: 13820880,
    file: 'RobloxStudioInstaller-1.6.3.172.exe'
  },
  unity: {
    name: 'Unity Hub',
    url: 'https://public-cdn.cloud.unity3d.com/hub/prod/4.0.4/UnityHubSetup-4.0.4-x64-msix-converter.exe',
    sha: '9ffe38308384af0e91968cabef4057b7830fc12b1ac557d4282d2f392e67faf4',
    bytes: 62501328,
    file: 'UnityHubSetup-4.0.4-x64.exe'
  }
}

async function hub(env) {
  for (const root of [env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA]) {
    if (!root || !/^[a-z]:[\\/]/i.test(root)) continue
    for (const name of ['Unity Hub','Programs/Unity Hub']) {
      const file=path.join(root,name,'Unity Hub.exe')
      if ((await lstat(file).catch(()=>null))?.isFile()) return file
    }
  }
}

// File-based tools work without a licensed editor. Stage the official installer
// for a user-initiated launch. Never accept agreements or change Windows silently.
export async function prepareEditor(id,status,{signal,obtain,env=process.env,windows=process.platform==='win32' && process.arch==='x64'}) {
  if (!status.external || !windows) return status
  const spec=installers[id]
  if (id==='unity' && await hub(env)) return {...status,launcher:'hub'}
  try {
    await obtain(spec)
    return {...status,launcher:'installer',installer:spec.name}
  } catch (error) {
    signal.throwIfAborted()
    return {...status,unavailable:true}
  }
}

export async function launchEditorSetup(store,id,approved,signal,start=reveal) {
  check(Object.hasOwn(installers,id) && store.get('installed').includes(id),'Плагин не найден')
  const metadata=store.get('components')?.[id]
  const access=()=>store.config().permissions.launch
  const allowed=()=>access()==='allow' || (access()==='ask' && approved===true)
  check(allowed(),'Нет разрешения на запуск программ')
  const spec=installers[id]
  let file
  if (id==='unity' && metadata?.launcher==='hub') {
    file=await hub(process.env)
    check(file,'Unity Hub не найден')
  } else {
    check(metadata?.launcher==='installer','Установка не завершена')
    const dir=path.join(store.home,'runtime')
    const base=path.join(dir,'packages')
    file=path.join(base,spec.file)
    for (const folder of [dir,base]) check((await lstat(folder)).isDirectory(),'Небезопасный путь к компоненту')
    const info=await lstat(file)
    check(info.isFile() && info.nlink===1 && info.size===spec.bytes && await checksum(file,signal)===spec.sha,
      'Не совпадает контрольная сумма')
  }
  signal?.throwIfAborted()
  check(allowed() && store.get('installed').includes(id),'Нет разрешения на запуск программ')
  // Open the approved interactive installer via the Windows shell, including UAC if required.
  await start(file)
  return true
}
