import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dualCandidate } from '../../public/model-sizes.mjs'
import { checksum } from './download.mjs'
import { inspectHardware } from './hardware.mjs'

// Only the verified x64 server from b13837 may load the bundled GGML v3
// accelerator. Never pass a DLL, flags or device identities supplied by a chat.
export const dualBinary=fileURLToPath(new URL('../../windows/dual/FreeCode-D700-b13837.dll',import.meta.url))
const sha='ca4eb1ec6fe6658ac81dc6e87922f352ae566cf3d24a2f41fb75edc695e0cdea'

export async function verifyDual(file=dualBinary,signal) {
  const stat=await lstat(file)
  if (!stat.isFile() || stat.nlink!==1 || stat.size>512*1024 || await checksum(file,signal)!==sha)
    throw Error('Не совпадает контрольная сумма · Free Code OpenCL')
  return file
}

export async function selectDual({exe,build,device,size,gpuLayers,hardware},signal) {
  if (!['cpu','vulkan'].includes(build) || device==='cpu' || gpuLayers!=='auto' ||
      process.platform!=='win32' || process.arch!=='x64') return
  const host=hardware||await inspectHardware(path.dirname(exe))
  signal?.throwIfAborted()
  if (!dualCandidate(host,size)) return
  return {file:await verifyDual(dualBinary,signal),args:dualArgs(host)}
}

export function dualArgs(hardware) {
  // The host keeps the original GGUF layout. The OpenCL code accelerates
  // projections of CPU layers and joins the two sets of rows before attention.
  const threads=Math.max(1,Math.min(12,Math.floor(hardware.threads/2)))
  return ['--no-repack','--ubatch-size','128','--threads',String(threads),'--threads-batch',String(threads)]
}

export function dualStatus() {
  let partial='', active=false, failed=''
  // A loaded plugin or a list of cards alone is insufficient. The backend
  // reports only after two distinct devices have returned their matrix rows.
  const marker=/^FC_DUAL active ([\da-f]{2}:[\da-f]{2}\.\d) ([\da-f]{2}:[\da-f]{2}\.\d) rows=([1-9]\d*)\+\3$/
  function read(chunk) {
    if (failed) return
    const lines=(partial+chunk).split(/\r?\n/)
    partial=lines.pop().slice(-96)
    for (const line of lines) {
      const match=marker.exec(line)
      if (match && match[1]!==match[2]) active=true
      const fallback=/^FC_DUAL fallback(?: (\w+))?$/.exec(line)
      if (fallback) {
        active=false
        failed=fallback[1]||'driver'
        return
      }
    }
  }
  function info() {
    return {
      device:active?'gpu':'cpu',acceleration:active?'opencl':'cpu',gpuCount:active?2:0,
      gpuName:active?'2 × AMD FirePro D700 · OpenCL 1.2 + CPU':'',
      offloadedLayers:0,totalLayers:0,fallback:active?'':'opencl',
      fallbackReason:active?'':/^(budget|allocation)$/.test(failed)?'LOW_VRAM':'GPU_FAILED'
    }
  }
  return {read,info,get active(){return active},get failed(){return !!failed}}
}
