// These are estimates for choosing a profile. Actual downloads and launches
// are verified by the backend before any settings change.
export const GiB = 1024 ** 3

// Library downloads reserve a quarter GiB after accounting for partial files.
// Vision support is optional. Only include its size when explicitly selected.
export const spaceShortfall=(remaining,free)=>remaining>0?Math.max(0,remaining+GiB*.25-free):0
export const tooLargeForRAM=(bytes,ram)=>!Number.isFinite(ram) || bytes+GiB>=ram*.94

// The D700 pair is a linked DXGI adapter. Free Code can distribute the dense
// GGUF projections over two physical OpenCL devices, up to 3 GiB per device.
export function dualCandidate(hardware,bytes=0) {
  const {platform,arch,gpus}=hardware
  return platform==='win32' && arch==='x64' && gpus.length===2 && bytes<=6*GiB &&
    gpus.every(card=>/\bFirePro D700\b/i.test(card.name) && card.vramBytes>=5*GiB)
}

export function estimateModels(data, selection) {
  const {hardware,models,runtimeSizes,diffusionSizes}=data
  const {analysis,code,vision,image,device}=selection
  const main=models.find(entry=>entry.id===analysis)
  const developer=models.find(entry=>entry.id===code)
  const graphics=image==='none' ? 0 : diffusionSizes[image][device]
  const runtime=main?.standalone && !developer ? 0 : runtimeSizes[dualCandidate(hardware)?'cpu':device]
  const total=runtime+graphics+(main?.download??0)+(vision?main?.visionDownload??0:0)+(developer?.download??0)
  // The text worker only keeps one GGUF in memory at a time. Include working
  // space for the context and projector, and never sum VRAM across cards.
  const text=Math.max((main?.bytes??0)+(vision?main?.projector??0:0),developer?.bytes??0)
  const needed=Math.max(text*1.14+Math.min(3*GiB,0.72*GiB+text*0.15),
    image==='photo'?5*GiB:image==='fast'?2.4*GiB:0)
  const available=Math.min(hardware.ramBytes*0.76,hardware.freeRamBytes+hardware.ramBytes*0.07)
  const reserve=(image==='none'?0.55:1.35)*GiB
  const runtimeMissing=hardware.profileFree==null?0:Math.max(0,runtime+GiB*.25-hardware.profileFree)
  const space=!runtimeMissing && (hardware.freeDiskBytes==null || hardware.freeDiskBytes>=total+reserve)
  return {total,space,memory:needed<=available,needed,available,
    missing:space?0:Math.ceil(Math.max(runtimeMissing,total+reserve-hardware.freeDiskBytes))}
}
