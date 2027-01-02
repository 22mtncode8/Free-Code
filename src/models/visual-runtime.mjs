import path from 'node:path'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { execute } from '../plugins/media/common.mjs'
import { check } from '../validate.mjs'
import { packageTools } from '../setup/download.mjs'
import { verifyRuntime } from '../setup/image-runtime.mjs'
import { installCli, runtimePaths, parameters } from '../setup/diffusion.mjs'
import { activeMedia, mediaSpec } from './media-inference.mjs'
import { activeMedia as selectedMedia } from './local-registry.mjs'

export async function prepareVisual(store,progress,signal) {
  const {cli}=await installCli({home:store.home,signal,...packageTools({home:store.home,signal,progress})},false)
  return cli
}

export async function visualCli(store,signal) {
  const {cli,root,files}=runtimePaths(store.home,false)
  await verifyRuntime(root,signal,files)
  return cli
}

function imageFiles(item,spec=mediaSpec(item,'generateImage')) {
  const [checkpoint,decoder]=item.files.map(f=>path.join(item.root,f.file))
  return {checkpoint,decoder,sdxl:spec.id==='sdxl',name:item.name,quality:spec.id==='sdxs'?'fast':'photo'}
}

export function visualTrial(spec) {
  if(spec.engine!=='diffusion') return {}
  return spec.id==='sdxs'?{trialImageSize:256}:{configurationOnly:true}
}

// Keep the trial away from both the runtime DLLs and the user's weights.
export async function testImageCli(home,item,signal,render) {
  const spec=mediaSpec(item,'generateImage')
  const {checkpoint,decoder,sdxl}=imageFiles(item,spec)
  const trial=visualTrial(spec)
  const side=trial.trialImageSize || 512
  const cwd=await mkdtemp(path.join(home,'image-probe-'))
  try {
    const args=parameters(cwd,checkpoint,decoder,'cpu',{width:side,height:side,steps:20,seed:42,sdxl})
    args.push('-p','A red apple')
    if(trial.configurationOnly) args.push('--dry-run')
    else args.push('-o','trial.png')
    await render(args,cwd)
    signal?.throwIfAborted()
    if(!trial.configurationOnly) {
      const png=await readFile(path.join(cwd,'trial.png'),{signal})
      check(png.length>64 && png.toString('hex',0,8)==='89504e470d0a1a0a' &&
        png.toString('ascii',12,16)==='IHDR' && png.readUInt32BE(16)===side && png.readUInt32BE(20)===side &&
        png.toString('hex',png.length-12)==='0000000049454e44ae426082',
        'Движок не создал контрольное изображение нужного размера.')
      return {...trial,bytes:png.length}
    }
    return trial
  } finally { await rm(cwd,{recursive:true,force:true,maxRetries:3}) }
}

export async function probeImage(store,item,progress,signal) {
  return testImageCli(store.home,item,signal,async(args,cwd)=>{
    const cli=await prepareVisual(store,progress,signal)
    progress({phase:'test',component:item.name})
    await execute({signal},cli,args,{cwd,timeout:300000})
  })
}

// Snapshots only the assignment. Re-check files, memory and role immediately
// before running, even if a model initiated the request from an older chat.
export function imageProvider(store) {
  if (!store.get('mediaModels')?.generateImage) return
  const item=selectedMedia(store,'generateImage')
  return {
    component:item.name,device:'cpu',quality:item.provider==='sdxs'?'fast':'photo',
    async resolve(signal) {
      const current=await activeMedia(store,'generateImage',signal)
      check(current?.id===item.id,'Генератор изображений изменился. Повторите задачу.')
      return imageFiles(current)
    }
  }
}
