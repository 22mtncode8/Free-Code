import path from 'node:path'
import { availableParallelism } from 'node:os'
import { open, writeFile } from 'node:fs/promises'
import { localUrl } from '../validate.mjs'
import { execute, encode } from '../plugins/media/common.mjs'
import { randomInt } from 'node:crypto'
import { checkedModel, verifyRuntime } from './image-runtime.mjs'
import { directMLFiles, setupDirectML, onnxRenderer } from './image-directml.mjs'

// Stable Diffusion CPU build and the single-file checkpoint recommended in
// docs/models/distilled_sd.md (upstream revision 400a530).
const engine = {
  name: 'stable-diffusion.cpp',
  url: 'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1352-400a530/sd-master-400a530-bin-win-cpu-x64.zip',
  file: 'sd-master-400a530-bin-win-cpu-x64.zip',
  bytes: 21088491,
  sha: '3e33a8c40f7527dcf2a9e0942f44df200529badc1ba7e747c3bc023dcd7e4be0'
}
const model = {
  name: 'SDXS-512 DreamShaper',
  file: 'sdxs-512-17ef024.safetensors',
  url: 'https://huggingface.co/akleine/sdxs-512/resolve/17ef024d73ebee1db9b0643f9c90454dae6c5772/sdxs.safetensors',
  bytes: 882587118,
  sha: '6cca5bfd11b588cdfb4602018c7e623d24c95fdfdc5ab2d4b9e6978b3186980f'
}
const folder = 'sd-400a530'
const binaries = {
  'ggml-base.dll': 'd668ad3a5053569d6c80b8d20803089b2ce79ad4c06d89e942e5224d09427d07',
  'ggml-cpu-alderlake.dll': '67854d27bccb895cf4411fc3e54e4a122eea00b8c31e71a7c1648279ff112dfa',
  'ggml-cpu-cannonlake.dll': 'b4f32990fd0f7aa0733a175a2776a0400d6f9b1a8e9e5c14dbf4df1b8a8fa656',
  'ggml-cpu-cascadelake.dll': 'f9c3aeed4f1e83036d0d0fa9fd36b22f2ddb83ecef1e9846e5f7ad7afa079261',
  'ggml-cpu-haswell.dll': '3e596e50dc58665801f31fc0f9088fabfaf1bfb24669f2ea005d53dfa88fa31d',
  'ggml-cpu-icelake.dll': '8a5755bc5a0c87245da634a3f0e5b75061542107acec5489c751dab0422a78bf',
  'ggml-cpu-sandybridge.dll': '7ab3a55f01d904f5b567bc15deea82a41b1a1cc0be616953ef1c8e4d091bc259',
  'ggml-cpu-skylakex.dll': '8436af3099d5bd0dbf633d2b8a23ed260d9cfab718593680f5efe4b10045ca41',
  'ggml-cpu-sse42.dll': '12f81dc1dce87c96cf1ed8600df0246057799f729a63a433ab4f9e91c2ffebff',
  'ggml-cpu-x64.dll': '839508d5310e42a8b26f3b349acda6a7bcb96e8e94ed419f92af9fcab34da1bd',
  'ggml.dll': '2af6ca034d9eeb4e69df1523dc309aa5b67abaa7a236ccb9d2701540a540e817',
  'sd-cli.exe': 'dd2f1c444ad70de3c3433ce1c0244b9c53e9b582c1dc1704c7671adb1433ddf6',
  'stable-diffusion.dll': '3ad5f10cde0209e30500eae7a880b26dcd960bb273c858cb93f3f65fb6b0be02'
}
const photoModel = {
  name: 'Realistic Vision 5.1',
  file: 'realistic-vision-5.1-1e9f017-fp16.safetensors',
  url: 'https://huggingface.co/SG161222/Realistic_Vision_V5.1_noVAE/resolve/1e9f017a7b1eaefb63a1900ea6c5953d2739fd21/Realistic_Vision_V5.1_fp16-no-ema.safetensors',
  bytes: 2132625894,
  sha: '99a75a901f4fec732056930a89fa34cf360f6f72d75ce5bf333ddf82adf8dd2a'
}
const vae = {
  name: 'Stable Diffusion VAE',
  file: 'vae-ft-mse-840000-629b3ad.safetensors',
  url: 'https://huggingface.co/stabilityai/sd-vae-ft-mse-original/resolve/629b3ad3030ce36e15e70c5db7d91df0d60c627f/vae-ft-mse-840000-ema-pruned.safetensors',
  bytes: 334641190,
  sha: '735e4c3a447a3255760d7f86845f09f937809baa529c17370d83e4c3758f3c75'
}
export const diffusionWeights = quality=>quality==='photo'?[photoModel,vae]:[model]
const vulkan = {
  name: 'stable-diffusion.cpp Vulkan',
  url: 'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1352-400a530/sd-master-400a530-bin-win-vulkan-x64.zip',
  file: 'sd-master-400a530-bin-win-vulkan-x64.zip',
  bytes: 23999917,
  sha: '8deed846e8ca3d3aff009f64bbde37b23719b9484e8fd091382640bfecce694a'
}
const vulkanBinaries = {
  'ggml-base.dll': '77b0b429323b1544f4e1316a4d57e1120147c066ea419c42b795de0a9ceba2e1',
  'ggml-cpu-alderlake.dll': '4c6aa8b0e107acdbf72f9b9d17b0196b8711bddb5d158103174b3baf579afebc',
  'ggml-cpu-cannonlake.dll': '6371e74786c6bf50c8cfec9aa5634be1470338b4200dc357f4143f808ff38af3',
  'ggml-cpu-cascadelake.dll': 'ebe98e18779c9ab3e74757ad7128b0791ebb4d78aeaff4ffe451f2e9a5a5ee9e',
  'ggml-cpu-haswell.dll': 'f9b7d650be847b8f16135e988d923d06e2cf7f6203e62e5020cd27fb9cb8cb4b',
  'ggml-cpu-icelake.dll': '4c3a5be067170887cddd2996b0493112173d2c2dcdaab6e1837152b75dab84a5',
  'ggml-cpu-sandybridge.dll': '885dc158914fe309570f457b84ca23669e6bb21523766a6bb01dd2daf896f473',
  'ggml-cpu-skylakex.dll': '7270b448ffa0dcaffac26245fc9a6dc763659102265027e1a07767f9e73ee6f5',
  'ggml-cpu-sse42.dll': 'fb4f0ba82d8d0e674a39bf2b9f1e2eadb1f2d4094e5a935a1fbd6c71b1396ab5',
  'ggml-cpu-x64.dll': 'd41e4cb202d35bde54b4c0d09241177cfc573e9764cb074095ab8e9ff004a783',
  'ggml-vulkan.dll': 'df35fd4e10e40f3724030324c8d3d9d5ab42d01446174b0d25d8391355a4dade',
  'ggml.dll': 'acc806a58e33680e8049d2d28bb9046b3ab9f58428ba74bdd400a0c35a2c8b0e',
  'sd-cli.exe': '4739d81ab59563f6cef35824aee8aced35e9168d122191e0a692a86e2f8e849b',
  'stable-diffusion.dll': '50b8e0bc964d4f3ee9029a31de6c88ee488a152a38b235e69f2e799e8fadb884'
}

function imageSizes(cost) {
  const sum=items=>items.reduce((n,item)=>n+cost(item),0)
  function sizes(quality,assets) {
    const cpu=cost(engine)+sum(assets)
    const gpu=cost(vulkan)+Math.max(sum(assets),sum(directMLFiles(quality)))
    // The full U-Net is probed for photos. A CPU fallback may therefore
    // require a second set of weights even after the initial GPU checks.
    const probe=sum(directMLFiles(quality,quality==='fast'))
    return {cpu,gpu,auto:Math.max(gpu,cost(vulkan)+probe+cpu)}
  }
  return {fast:sizes('fast',[model]),photo:sizes('photo',[photoModel,vae])}
}
export const diffusionSizes=imageSizes(item=>item.bytes)

export async function remainingDiffusion(remaining) {
  const files=new Set([engine,vulkan,model,photoModel,vae,...directMLFiles('fast'),...directMLFiles('photo')])
  const sizes=new Map(await Promise.all([...files].map(async file=>[file,await remaining(file)])))
  return imageSizes(file=>sizes.get(file))
}
export const diffusionBytes = diffusionSizes.fast.cpu

async function liveWebUI(address,signal) {
  const url = new URL('sdapi/v1/sd-models',localUrl(address)+'/')
  if (url.hostname==='localhost') url.hostname='127.0.0.1'
  try {
    const response=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(2000)]),redirect:'error'})
    if (!response.ok) { await response.body?.cancel(); return false }
    const chunks=[]
    let size=0
    for await (const chunk of response.body) {
      if ((size+=chunk.length)>1024*1024) return false
      chunks.push(chunk)
    }
    const list=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return Array.isArray(list) && list.some(item=>item?.model_name || item?.title)
  } catch { signal.throwIfAborted();return false }
}

export function vulkanDevice(output,gpus=[]) {
  // sd-cli --list-devices writes name<TAB>description. Only accept explicit
  // Vulkan IDs, never a CPU entry or a software rasterizer.
  const devices=[]
  for (const [,id,name] of output.matchAll(/^(Vulkan\d+)\t([^\r\n]+)/gim)) {
    if (/llvmpipe|swiftshader|lavapipe|software|basic render/i.test(name)) continue
    const gpu=gpus.find(g=>g.name?.toLowerCase()===name.trim().toLowerCase())
    devices.push({id,gpuName:name.trim(),vram:gpu?.vramBytes??0})
  }
  return devices.sort((a,b)=>b.vram-a.vram)[0]
}

export const visualArchive=engine

export function runtimePaths(home,isVulkan) {
  const dir=isVulkan?'sd-vulkan-400a530':folder
  const root=path.join(home,'runtime',dir)
  return {root,dir,cli:path.join(root,'sd-cli.exe'),files:isVulkan?vulkanBinaries:binaries}
}

export async function installCli(ctx,isVulkan) {
  const archive=isVulkan?vulkan:engine
  const runtime=runtimePaths(ctx.home,isVulkan)
  await ctx.unpack({archive,folder:runtime.dir,component:archive.name,bytes:65000000,
    entries:[...Object.keys(runtime.files),'*.txt'],check:root=>verifyRuntime(root,ctx.signal,runtime.files)})
  return runtime
}

export function parameters(cwd,checkpoint,decoder,backend,{width,height,seed,steps,sdxl}) {
  const sampler=sdxl
    ? ['--cfg-scale','6','--steps',String(steps),'--sampling-method','dpm++2m','--scheduler','karras']
    : decoder ? ['--vae',path.relative(cwd,decoder),'--cfg-scale','6','--steps',String(steps),'--sampling-method','dpm++2m','--scheduler','karras']
    : ['--cfg-scale','1','--steps','1','--sampling-method','euler_a']
  return ['-m',path.relative(cwd,checkpoint),'--backend',backend,'--auto-fit','off',...sampler,
    '-t',String(Math.max(1,Math.min(8,availableParallelism()-1))),'-W',String(width),'-H',String(height),'-s',String(seed)]
}

function gpuReason(error) {
  return ['LOW_VRAM','GPU_RESET'].includes(error.code)?error.code:'GPU_FAILED'
}

async function gpuRuntime(ctx,quality,withDevice) {
  const {hardware,signal}=ctx
  const failures=[]
  if (!ctx.preferDirectML && !/^1\.[01](?:\.|$)/.test(hardware?.vulkan)) {
    try {
      const {root,cli}=await installCli(ctx,true)
      const list=await withDevice(()=>execute({signal},cli,['--list-devices'],{cwd:root,timeout:30000}))
      const gpu=vulkanDevice(list,hardware?.gpus)
      if (gpu) return {engine:'vulkan',gpuName:gpu.gpuName,deviceId:gpu.id}
      failures.push('Vulkan · нет устройства')
    } catch (error) {
      signal.throwIfAborted()
      failures.push('Vulkan · '+error.message)
    }
  } else if (!ctx.preferDirectML) failures.push('Vulkan < 1.2')
  try {
    const direct=await setupDirectML(ctx,quality,withDevice)
    return {engine:'directml',...direct}
  } catch (error) {
    signal.throwIfAborted()
    failures.push('DirectML · '+error.message)
    if (ctx.paths.imageDevice==='gpu') throw Object.assign(Error(failures.join('\n')),{code:gpuReason(error)})
    return {engine:'cpu',fallback:'gpu',fallbackReason:gpuReason(error)}
  }
}

export async function setupDiffusion(ctx) {
  // Keep the chat available while downloading the model. Only probes that
  // actually start a renderer must wait for the other local workers to exit.
  const {home,paths,signal,progress,obtain,withDevice=work=>work()}=ctx
  progress({phase:'checking',component:'Stable Diffusion'})
  if (paths.sdEngine!=='native' && await liveWebUI(paths.sdUrl,signal)) {
    return {component:'Stable Diffusion WebUI',backend:'webui'}
  }
  if (paths.sdEngine==='webui') throw Error('Не удалось подключиться к Stable Diffusion WebUI')
  if (process.platform!=='win32' || process.arch!=='x64') throw Error('Автоустановка доступна для Windows x64')
  const quality=paths.imageQuality==='photo'?'photo':'fast'
  const requestedDevice=['cpu','gpu'].includes(paths.imageDevice)?paths.imageDevice:'auto'
  const info={backend:'native',quality,requestedDevice}
  let choice=requestedDevice==='cpu'?{engine:'cpu'}:await gpuRuntime(ctx,quality,withDevice)
  if (choice.engine==='directml') {
    await choice.install()
    try {
      if (quality==='photo') await withDevice(()=>choice.testPhoto())
      return {...info,engine:'directml',device:'gpu',acceleration:'directml',gpuName:choice.gpuName,
        component:'Stable Diffusion · '+choice.name+' · DirectML'}
    } catch (error) {
      signal.throwIfAborted()
      if (requestedDevice!=='auto') throw error
      choice={engine:'cpu',fallback:'directml',fallbackReason:gpuReason(error)}
    }
  }
  const isVulkan=choice.engine==='vulkan'
  const {root,cli}=isVulkan?runtimePaths(home,true):await installCli(ctx,false)
  const selected=quality==='photo'?photoModel:model
  const checkpoint=await obtain(selected)
  const decoder=quality==='photo'?await obtain(vae):null
  progress({phase:'test',component:selected.name})
  const test=backend=>withDevice(()=>execute({signal},cli,[...parameters(root,checkpoint,decoder,backend,
    {width:512,height:512,seed:42,steps:20}),'-p','test','--dry-run'],{cwd:root,timeout:180000}))
  let gpu=isVulkan
  try { await test(choice.deviceId??'cpu') }
  catch (error) {
    signal.throwIfAborted()
    if (!gpu || requestedDevice!=='auto') throw error
    gpu=false
    await test('cpu')
  }
  return {...info,engine:choice.engine,device:gpu?'gpu':'cpu',acceleration:gpu?'vulkan':'cpu',
    ...(gpu?{gpuName:choice.gpuName,deviceId:choice.deviceId}:{}),
    ...(!gpu && requestedDevice==='auto'?{fallback:choice.fallback??'vulkan',fallbackReason:choice.fallbackReason??'GPU_FAILED'}:{}),
    component:'Stable Diffusion · '+selected.name+' · '+(gpu?'Vulkan':'CPU')}
}

async function cliRenderer(ctx,quality,component,override) {
  const isVulkan=component.engine==='vulkan'
  const {root,cli,files}=runtimePaths(ctx.home,isVulkan)
  await verifyRuntime(root,ctx.signal,files)
  const selected=quality==='photo'?photoModel:model
  const checkpoint=override?.checkpoint??await checkedModel(ctx.weightHome||ctx.home,selected,ctx.signal)
  const decoder=override?override.decoder:quality==='photo'?await checkedModel(ctx.weightHome||ctx.home,vae,ctx.signal):null
  return {name:override?.name??selected.name,async render(output,gpu,options,observe) {
    const cwd=path.dirname(output)
    const backend=gpu?component.deviceId:'cpu'
    if (gpu && (!isVulkan || !/^Vulkan\d+$/i.test(backend))) throw Error('Проверьте устройство Vulkan')
    const params=parameters(cwd,checkpoint,decoder,backend,{...options,sdxl:override?.sdxl})
    // User text is only read from files in the disposable working directory.
    async function addPrompt(flag,file,data) {
      await writeFile(path.join(cwd,file),data,{flag:'wx',signal:ctx.signal})
      params.push(flag,file)
    }
    await addPrompt('--prompt-file','prompt.txt',options.prompt)
    if ((decoder || override?.sdxl) && options.negative) await addPrompt('--negative-prompt-file','negative.txt',options.negative)
    await execute(ctx,cli,[...params,'-o',path.basename(output)],
      {cwd,observe,timeout:decoder || override?.sdxl?3600000:600000})
    return gpu?component.gpuName:undefined
  }}
}

// The CLI writes carriage-return updates, DirectML emits one line per step.
// Ignore weight loading (#), duplicate positions and arbitrary diagnostic text.
export function samplingProgress(steps,report) {
  let tail='',last=0
  return chunk=>{
    const data=tail+chunk.toString('utf8')
    tail=data.slice(-128)
    const previous=last
    for (const match of data.matchAll(/(?:^|[\r\n])(?:FC_STEP | *\|[ =>]{1,60}\| +)(\d{1,2})\/(\d{1,2})(?= - |[\r\n])/g)) {
      const step=Number(match[1])
      if (Number(match[2])!==steps || step<=last || step>steps) continue
      last=step
      report(step)
    }
    return last>previous
  }
}

export async function localImage(ctx,target,args) {
  const override=await ctx.assignedImage?.resolve(ctx.signal)
  const component=override?{engine:'cpu',device:'cpu',quality:override.quality}:ctx.components?.image??{}
  if (component.folderId && component.folderId!=='profile') {
    if (!ctx.modelHome) throw Error('Подключите папку с моделью для изображений')
    ctx={...ctx,weightHome:await ctx.modelHome(component.folderId)}
  }
  const quality=component.quality==='photo'?'photo':'fast'
  const options={...args,steps:quality==='photo'?(args.steps??20):1,seed:args.seed===-1?randomInt(2**32):args.seed}
  const {width,height,seed,steps}=options
  let renderer=component.engine==='directml'?await onnxRenderer(ctx,quality):await cliRenderer(ctx,quality,component,override)
  let gpu=component.device==='gpu'
  let gpuName,fallback=component.fallback,fallbackReason=component.fallbackReason
  const attempt=()=>encode(ctx,target,async output=>{
    const report=step=>ctx.imageProgress?.({step,steps,model:renderer.name,device:gpu?'gpu':'cpu'})
    report(0)
    gpuName=await renderer.render(output,gpu,options,steps>1?samplingProgress(steps,report):undefined)
    ctx.assertSiteAccess?.()
    const png=await open(output,'r')
    try {
      const header=Buffer.alloc(24)
      await png.read(header,0,24,0)
      if (header.toString('hex',0,8)!=='89504e470d0a1a0a' || header.toString('ascii',12,16)!=='IHDR'
        || header.readUInt32BE(16)!==width || header.readUInt32BE(20)!==height) {
        throw Error('Stable Diffusion не вернул PNG нужного размера')
      }
    } finally { await png.close() }
  },ctx.home)
  let bytes
  try { bytes=await attempt() }
  catch (error) {
    ctx.signal?.throwIfAborted()
    if (!gpu || component.requestedDevice!=='auto' || ['EEXIST','ENOSPC','EACCES','EPERM'].includes(error.code)) throw error
    gpu=false
    fallback=component.engine
    fallbackReason=gpuReason(error)
    if (component.engine==='directml' && quality==='photo') {
      // The optimized photo graph requires GPU-only GroupNorm kernels. A
      // fallback can only use an already verified native CPU model. Download
      // requests must go through the normal plugin installation UI.
      try { renderer=await cliRenderer(ctx,quality,{engine:'cpu'}) }
      catch {
        ctx.signal?.throwIfAborted()
        throw Object.assign(Error('Для продолжения генерации фото на CPU требуется установить Realistic Vision 5.1.'),
          {imageCpuRequired:true,code:fallbackReason})
      }
    }
    bytes=await attempt()
  }
  return {bytes,width,height,seed,steps,model:renderer.name,quality,device:gpu?'gpu':'cpu',
    acceleration:gpu?component.engine:'cpu',...(gpu?{gpuName}:{}),...(fallback?{fallback,fallbackReason}:{})}
}
