import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { check } from '../validate.mjs'
import { localPath } from '../paths.mjs'
import { checkContents, safeName, maxEntries, maxFile, maxFiles } from '../../public/studio-files.mjs'

const clipboardCommand = [
  '$ErrorActionPreference="Stop"',
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$paths=@([System.Windows.Forms.Clipboard]::GetFileDropList() | Select-Object -First '+(maxEntries+1)+')',
  'ConvertTo-Json -Compress -InputObject $paths'
].join('\n')

// Only the explicit paste action invokes this fixed command. No client-supplied path or script.
export async function clipboard(signal) {
  if(process.platform!=='win32')return null
  const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const {stdout}=await promisify(execFile)(powershell,['-NoProfile','-NonInteractive','-STA','-Command',clipboardCommand],
    {windowsHide:true,timeout:10000,signal,maxBuffer:2_000_000})
  const paths=JSON.parse(stdout.replace(/^\uFEFF/,''))
  return paths.length?listClipboard(paths,signal):null
}

async function metadata(file) {
  const info=await lstat(file)
  check(!info.isSymbolicLink() && path.relative(file,await realpath(file))==='','Ссылки при вставке запрещены')
  return info
}

export async function listClipboard(paths,signal) {
  const entries=[]
  let visited=0,skipped=0,folder=false
  async function visit(full,name,depth=0) {
    signal?.throwIfAborted()
    if(++visited>maxEntries || depth>24 || !safeName(name)){skipped++;return}
    try {
      const info=await metadata(full)
      if(info.isDirectory()){
        folder=true
        for await(const child of await opendir(full)){
          await visit(path.join(full,child.name),name+'/'+child.name,depth+1)
          if(visited>maxEntries)break
        }
      } else if(info.isFile() && info.nlink===1){
        entries.push({name,size:info.size,full,ino:info.ino,dev:info.dev,mtime:info.mtimeMs})
      } else skipped++
    } catch(error) {
      signal?.throwIfAborted()
      skipped++
    }
  }
  for(const item of paths){
    if(visited>maxEntries)break
    if(!path.isAbsolute(item)||/^[\\/]{2}/.test(item)){skipped++;continue}
    const full=localPath(item)
    // Explorer can hand us an individual file from inside a protected
    // directory. Check all path components before even getting its metadata.
    const relative=full.slice(path.parse(full).root.length).split(path.sep).join('/')
    if(!safeName(relative)){skipped++;continue}
    await visit(full,path.basename(full))
  }
  return {entries,folder,skipped,truncated:visited>maxEntries}
}

export async function readSelection(listing,indices,signal) {
  check(Array.isArray(indices) && indices.length>=1 && indices.length<=maxFiles &&
    new Set(indices).size===indices.length,'Выберите от одного до шести файлов')
  const selected=[]
  for(const index of indices) {
    signal?.throwIfAborted()
    const item=listing.entries[index]
    check(Number.isInteger(index) && item && item.size<=maxFile,'Проверьте выбранные файлы и их размер')
    const valid=info=>info.isFile() && info.nlink===1 && item.ino===info.ino && item.dev===info.dev &&
      item.size===info.size && item.mtime===info.mtimeMs
    const changed='Файл изменился после вставки. Повторите выбор.'
    check(valid(await metadata(item.full)),changed)
    const handle=await open(item.full,'r')
    try {
      check(valid(await handle.stat()) && valid(await metadata(item.full)),changed)
      const data=Buffer.alloc(item.size)
      let offset=0
      while(offset<data.length) {
        const {bytesRead}=await handle.read(data,offset,data.length-offset,offset)
        check(bytesRead>0,changed)
        offset+=bytesRead
      }
      check(valid(await handle.stat()),changed)
      checkContents(data)
      selected.push({name:item.name,data})
    } finally {await handle.close()}
  }
  return selected
}
