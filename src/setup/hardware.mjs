import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { readFile, statfs } from 'node:fs/promises'
import { promisify } from 'node:util'

const exec=promisify(execFile)
const clean=value=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,128):''
const bytes=value=>Number.isSafeInteger(value)&&value>=0?value:0

async function windowsAdapters() {
  const cmd=await readFile(new URL('./adapters.ps1',import.meta.url),'utf8')
  const cwd=path.join(process.env.SystemRoot,'System32')
  const ps=path.join(cwd,'WindowsPowerShell','v1.0','powershell.exe')
  const {stdout}=await exec(ps,['-NoProfile','-NonInteractive','-OutputFormat','Text','-EncodedCommand',Buffer.from(cmd,'utf16le').toString('base64')],
    {cwd,windowsHide:true,timeout:14000,maxBuffer:64000})
  const data=JSON.parse(stdout.replace(/^\uFEFF/,''))
  const gpus=data.gpus.map(card=>({name:clean(card.name),vramBytes:bytes(card.vramBytes)}))
    .filter(card=>card.name&&!/Microsoft (Basic|Remote)/i.test(card.name))
  return {gpus,d3d12:data.d3d12===true,avx2:typeof data.avx2==='boolean'?data.avx2:null,vulkan:clean(data.vulkan)}
}

// One local adapter scan per process. Memory pressure and disk space are live.
let adapters
export async function inspectHardware(home,{refresh=false}={}) {
  if (!adapters || refresh) {
    const empty={gpus:[],avx2:null,vulkan:'',d3d12:false}
    adapters=process.platform==='win32' ? windowsAdapters().catch(()=>empty) : Promise.resolve(empty)
  }
  const cpus=os.cpus()
  const disk=await statfs(home).catch(()=>null)
  return {
    cpu:clean(cpus[0]?.model)||os.arch(),threads:os.availableParallelism(),platform:process.platform,arch:os.arch(),
    ramBytes:os.totalmem(),freeRamBytes:os.freemem(),freeDiskBytes:disk?bytes(disk.bsize*disk.bavail):null,
    ...await adapters
  }
}
