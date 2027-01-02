import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, open, readFile, realpath, rename, statfs, unlink, writeFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { check } from '../validate.mjs'
import { checksum } from '../setup/download.mjs'
import { spaceShortfall } from '../../public/model-sizes.mjs'

const marker='.free-code-library'
const unavailable='Папка моделей недоступна. Подключите диск или выберите другое место.'
const unsafe='Небезопасный путь к компоненту'
const normalize=file=>process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file)
export const sameFile=(left,right)=>!!left && !!right && normalize(left)===normalize(right)
export const modelPath=(home,file)=>path.join(home,'runtime',file.legacy?'':'packages',file.folder||'',file.file)
const inside=(parent,dir)=>sameFile(parent,dir) || normalize(dir).startsWith(normalize(parent)+path.sep)

export async function fileInfo(file) {
  return lstat(file).catch(error=>{ if(error.code!=='ENOENT') throw error })
}

export async function safeDirectory(dir) {
  const stat=await fileInfo(dir)
  check(stat?.isDirectory() && !stat.isSymbolicLink() && sameFile(await realpath(dir),dir),unsafe)
  return dir
}

export async function subdirectory(parent,name) {
  check(/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,170}$/.test(name) && !name.endsWith('.'),unsafe)
  const dir=path.join(parent,name)
  await mkdir(dir).catch(e=>{ if(e.code!=='EEXIST') throw e })
  return safeDirectory(dir)
}

// Only a path selected in a native dialog reaches this registration boundary.
// Other requests refer to a registered id. A drive letter alone is not identity.
async function identity(home) {
  const file=path.join(home,marker)
  const stat=await fileInfo(file)
  check(stat?.isFile() && !stat.isSymbolicLink() && stat.nlink===1 && stat.size===36,unavailable)
  const value=await readFile(file,'utf8')
  check(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value),unavailable)
  return value
}
export function registered(store) {
  return [{id:'profile',home:store.home},...store.get('modelFolders')||[]]
}
export const defaultFolder=store=>store.get('defaultModelFolder')||'profile'

export async function addFolder(store,selected) {
  check(typeof selected==='string' && path.isAbsolute(selected) && !/^[\\/]{2}/.test(selected),'Нужна локальная папка')
  const dir=await safeDirectory(path.resolve(selected))
  if (sameFile(dir,store.home)) return 'profile'
  const home=path.basename(dir)==='Free Code Models'?dir:path.join(dir,'Free Code Models')
  check(!store.projects().some(project=>inside(project.root,home)),'Выберите папку вне рабочих проектов')
  const folders=registered(store)
  const known=folders.find(f=>sameFile(f.home,home))
  if (!known) check(folders.length<25,'Можно подключить до 24 папок с моделями')
  if (!await fileInfo(home)) {
    await mkdir(home)
    await safeDirectory(home)
    await writeFile(path.join(home,marker),randomUUID(),{flag:'wx'})
  }
  await safeDirectory(home)
  const id=await identity(home)
  if (known) {
    check(id===known.id,unavailable)
    return id
  }
  check(!folders.some(f=>f.id===id),'Эта библиотека уже подключена по другому пути')
  store.set('modelFolders',[...folders.slice(1),{id,home}])
  return id
}

export async function modelFolder(store,id=defaultFolder(store)) {
  const folder=registered(store).find(f=>f.id===id)
  check(folder,'Выберите зарегистрированную папку моделей')
  if (folder.id!=='profile') {
    await safeDirectory(folder.home).catch(()=>{throw Error(unavailable)})
    check(await identity(folder.home)===folder.id,unavailable)
  }
  return folder
}

export async function setDefaultFolder(store,id) {
  const folder=await modelFolder(store,id)
  store.set('defaultModelFolder',folder.id)
  return folder.id
}

export async function diskSpace(home) {
  const {bavail,bsize}=await statfs(home)
  return bavail*bsize
}

export async function folderList(store) {
  return Promise.all(registered(store).map(async folder=>{
    const location={id:folder.id,path:modelPath(folder.home,{file:''})}
    try {
      await modelFolder(store,folder.id)
      return {...location,free:await diskSpace(folder.home),online:true}
    } catch { return {...location,free:0,online:false} }
  }))
}

// Resolve only manifests supplied by the app. Never enumerate arbitrary files
// in the user's directory, including when removing a partial download.
export async function describe(home,asset) {
  let parent=home
  for(const name of ['runtime',!asset.legacy && 'packages',asset.folder].filter(Boolean)){
    parent=path.join(parent,name)
    if (!await fileInfo(parent)) return {size:0,ready:false,files:[]}
    await safeDirectory(parent)
  }
  const base=modelPath(home,asset)
  const files=[]
  let size=0,ready=false,partial=0
  for(const file of [base,base+'.part']){
    const info=await fileInfo(file)
    if (!info) continue
    check(info.isFile() && !info.isSymbolicLink() && info.nlink===1,unsafe)
    files.push(file)
    size+=info.size
    if(file===base) ready=info.size===asset.bytes
    else partial=info.size<=asset.bytes?info.size:0
  }
  return {files,size,ready,partial}
}

export async function verifyAsset(home,asset,signal) {
  const file=modelPath(home,asset)
  check((await describe(home,asset)).ready && await checksum(file,signal)===asset.sha,
    'Не совпадает размер или контрольная сумма · '+asset.name)
  return file
}

export async function copyAssets(from,to,assets,progress,signal,{registeredRoot=false}={}) {
  check(!sameFile(from,to),'Выберите другую папку')
  const plan=[]
  let bytes=0
  for (const asset of assets) {
    signal.throwIfAborted()
    const info=await describe(to,asset)
    if(info.ready) { await verifyAsset(to,asset,signal); continue }
    check(!info.files.includes(modelPath(to,asset)),'В выбранной папке уже есть другой файл · '+asset.name)
    bytes+=asset.bytes
    plan.push(asset)
  }
  check(!spaceShortfall(bytes,await diskSpace(to)),'Не хватает места на диске')
  for (const asset of plan) {
    progress({phase:'verify',component:asset.name})
    let source
    if(registeredRoot) {
      await safeDirectory(from)
      source=path.join(from,asset.file)
      const info=await fileInfo(source)
      check(sameFile(path.dirname(source),from) && info?.isFile() && !info.isSymbolicLink() &&
        info.nlink===1 && info.size===asset.bytes,'Изменены файлы подключённой модели')
    } else source=await verifyAsset(from,asset,signal)
    let parent=await subdirectory(await subdirectory(to,'runtime'),'packages')
    if(asset.folder) parent=await subdirectory(parent,asset.folder)
    const temp=path.join(parent,'copy-'+randomUUID()+'.tmp')
    const destination=modelPath(to,asset)
    let reserved=false,loaded=0,last=-1
    try {
      await pipeline(createReadStream(source),async function* (chunks) {
        for await(const chunk of chunks) {
          loaded+=chunk.length
          const percent=Math.floor(loaded/asset.bytes*100)
          if (percent!==last) progress({phase:'copy',component:asset.name,loaded,bytes:asset.bytes,percent})
          last=percent
          yield chunk
        }
      },createWriteStream(temp,{flags:'wx'}),{signal})
      progress({phase:'verify',component:asset.name})
      check(loaded===asset.bytes && await checksum(temp,signal)===asset.sha,'Повреждена копия · '+asset.name)
      signal.throwIfAborted()
      await safeDirectory(parent)
      const reservation=await open(destination,'wx')
      reserved=true
      await reservation.close()
      await rename(temp,destination)
      reserved=false
    } finally {
      if(reserved) await unlink(destination).catch(()=>{})
      await unlink(temp).catch(()=>{})
    }
  }
}
