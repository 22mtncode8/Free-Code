import { randomInt } from 'node:crypto'
import { mkdtemp, readdir, rm, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { check } from '../../validate.mjs'
import { destination, encode, ffmpeg, number, string } from './common.mjs'
import { formats, inspect } from './video.mjs'

async function analyze(args,ctx){
  const infer=ctx.videoModels?.analyze
  check(infer,'Сначала назначьте модель для анализа видео в разделе моделей.')
  const source=await inspect(ctx,args.input)
  const start=number(args.start,0,source.duration-.04,0)
  const duration=Math.min(number(args.duration,1,1800,1800),source.duration-start)
  const count=number(args.count,1,12,5,true)
  const interval=Math.ceil(duration*2/256)/2
  const dir=await mkdtemp(join(tmpdir(),'fc-analysis-'))
  try{
    await ffmpeg(ctx,['-ss',String(start),'-t',String(duration),...formats,'-threads','2','-i',source.path,
      '-map','0:V:0','-an','-sn','-dn','-vf','fps=1/'+interval+':start_time=0:round=up:eof_action=pass,scale=224:224',
      '-frames:v','256','-threads','2','-start_number','0','frame-%03d.png'],{cwd:dir})
    const frames=(await readdir(dir)).filter(name=>/^frame-\d{3}\.png$/.test(name)).sort().map(name=>join(dir,name))
    check(frames.length>=2,'Нужно минимум два кадра. Выберите более длинный отрезок.')
    ctx.signal?.throwIfAborted()
    const {model,scores}=await infer(frames,ctx.signal)
    check(Array.isArray(scores) && scores.length===frames.length && scores.every(x=>Number.isFinite(x) && x>=0 && x<=2),
      'Некорректный результат анализа видео.')
    const changes=scores.map((score,i)=>({time:+(start+i*interval).toFixed(3),score:+score.toFixed(5)}))
      .filter((entry,i)=>i>0 && entry.score>.0001).sort((a,b)=>b.score-a.score).slice(0,count)
    const summary=changes.length?'Самые заметные изменения кадра около '+changes.map(c=>c.time+' с').join(', ')+'.':
      'Заметных изменений между выбранными кадрами нет.'
    return {input:args.input,model,start,duration,interval,frames:frames.length,changes,
      summary:summary+' Сравнение визуальных признаков через '+interval+' с. Короткие сцены могут быть пропущены.'}
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:3})}
}

async function generate(args,ctx){
  const render=ctx.videoModels?.generate
  check(render,'Сначала назначьте модель для генерации видео в разделе моделей.')
  const target=await destination(ctx,args.output,'.mp4')
  const prompt=string(args.prompt,1000).trim()
  const seed=number(args.seed,0,2147483647,randomInt(2147483647),true)
  const frames=number(args.frames,5,33,33,true)
  check(frames%4===1,'Доступно 5, 9, 13, 17, 21, 25, 29 или 33 кадра.')
  let model
  const bytes=await encode(ctx,target,async file=>{
    const dir=dirname(file)
    ctx.signal?.throwIfAborted()
    const result=await render({dir,prompt,seed,frames},ctx.signal,ctx.imageProgress)
    ctx.signal?.throwIfAborted()
    model=result.model
    // sd-cli may exit successfully after saving just one of the requested
    // frames. Check every slot before allowing FFmpeg to assemble a clip.
    for(let i=0;i<frames;i++){
      const stat=await lstat(join(dir,'frame-'+String(i).padStart(3,'0')+'.png')).catch(()=>null)
      check(stat?.isFile() && stat.nlink===1 && stat.size>0 && stat.size<4*1024*1024,'Неполный набор кадров Wan.')
    }
    await ffmpeg(ctx,['-xerror','-protocol_whitelist','file','-f','image2','-framerate','16','-start_number','0',
      '-i','frame-%03d.png','-frames:v',String(frames),'-an','-map_metadata','-1','-c:v','libx264','-threads','2',
      '-pix_fmt','yuv420p','-movflags','+faststart',file],{cwd:dir})
    const info=await inspect({...ctx,input:async()=>file},'result.mp4')
    check(info.width===832 && info.height===480 && !info.audio && Math.abs(info.duration-frames/16)<.01,
      'Неверный размер или длительность результата Wan.')
    ctx.assertSiteAccess?.()
  })
  return {output:args.output,model,bytes,seed,frames,width:832,height:480,fps:16,duration:frames/16,audio:false}
}

export const videoAiTools=[
  {name:'video.analyze',description:'Сравнить кадры локальной моделью и найти время заметных изменений.',
    args:{input:'видео проекта',start:'начало, с (0)',duration:'секунд анализа до 1800',count:'сколько изменений, 1–12 (5)'},
    permissions:['read','media'],run:analyze},
  {name:'video.generate',description:'Создать короткое немое MP4 с помощью Wan на CPU. Может занять несколько часов.',
    args:{output:'новый .mp4',prompt:'описание сцены на английском',frames:'5–33, вид 4n+1 (33)',seed:'0–2147483647'},
    permissions:['write','media'],run:generate}
]
