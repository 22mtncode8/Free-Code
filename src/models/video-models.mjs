import path from 'node:path'
import { availableParallelism } from 'node:os'
import { writeFile } from 'node:fs/promises'
import { samplingProgress } from '../setup/diffusion.mjs'
import { activeMedia, mediaSpec, runMedia } from './media-inference.mjs'
import { prepareVisual, visualCli } from './visual-runtime.mjs'
import { execute, number, string } from '../plugins/media/common.mjs'
import { check } from '../validate.mjs'

// Wan 2.1 T2V accepts 4n+1 frames. Keep the CPU job bounded to ~2 s at
// 480p. Numbered lossless frames avoid relying on an external muxer in sd-cli.
export function wanArguments(item,{prompt,seed,frames},cwd){
  mediaSpec(item,'generateVideo')
  const [model,encoder,vae]=item.files.map(asset=>path.relative(cwd,path.join(item.root,asset.file)))
  const text=string(prompt,1000).trim()
  check(/^[A-Za-z0-9]/.test(text) && /[A-Za-z]/.test(text) && !/[<>\x00-\x1f]/.test(text),
    'Для Wan нужно короткое описание сцены на английском без управляющих тегов.')
  number(seed,0,2147483647,undefined,true)
  number(frames,5,33,undefined,true)
  check(frames%4===1,'Число кадров Wan должно иметь вид 4n + 1.')
  return ['-M','vid_gen','--backend','cpu','--auto-fit','off','--diffusion-model',model,
    '--t5xxl',encoder,'--vae',vae,'--vae-tiling','--cfg-scale','6','--sampling-method','euler',
    '--flow-shift','3','--steps','30','-t',String(Math.max(1,Math.min(8,availableParallelism()-1))),
    '-W','832','-H','480','--video-frames',String(frames),'--fps','16','-s',String(seed),
    '--prompt-file','prompt.txt','-o','frame-%03d.png','--output-begin-idx','0']
}

export async function probeVideo(store,item,progress,signal){
  mediaSpec(item,'generateVideo')
  const cli=await prepareVisual(store,progress,signal)
  const cwd=path.dirname(cli)
  const args=wanArguments(item,{prompt:'A green field',seed:42,frames:33},cwd)
  args.splice(args.indexOf('--prompt-file'),2,'-p','A green field')
  progress?.({phase:'test',component:item.name})
  await execute({signal},cli,[...args,'--dry-run'],{cwd,timeout:300000})
  return {configurationOnly:true}
}

export function videoProviders(store){
  const {videoAnalysis,generateVideo}=store.get('mediaModels')||{}
  const providers={}
  if(videoAnalysis)providers.analyze=async(frames,signal)=>{
    const item=await activeMedia(store,'videoAnalysis',signal)
    check(item?.id===videoAnalysis,'Назначение анализа видео изменилось.')
    const {scores,seconds}=await runMedia(store,item,'videoAnalysis',{frames},signal)
    return {model:item.name,scores,seconds}
  }
  if(generateVideo)providers.generate=async({dir,...options},signal,progress)=>{
    const item=await activeMedia(store,'generateVideo',signal)
    check(item?.id===generateVideo,'Назначение генерации видео изменилось.')
    const args=wanArguments(item,options,dir)
    const cli=await visualCli(store,signal)
    await writeFile(path.join(dir,'prompt.txt'),options.prompt.trim(),{flag:'wx',signal})
    const observe=samplingProgress(30,step=>progress?.({step,steps:30,model:item.name,device:'cpu'}))
    await execute({signal},cli,args,{cwd:dir,observe,timeout:12*60*60*1000})
    check(store.get('mediaModels')?.generateVideo===item.id,'Модель видео отключена во время генерации.')
    return {model:item.name}
  }
  return providers
}
