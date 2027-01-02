import { extname } from 'node:path'
import { readSmall } from '../../paths.mjs'
import { check } from '../../validate.mjs'
import { destination, encode, ffmpeg, number, save, string } from './common.mjs'
import { formats, inspect } from './video.mjs'

const inputLimit=20_000_000, outputLimit=12_000_000, pngLimit=24_000_000
const decoder=new Map([['.png','png'],['.jpg','mjpeg'],['.jpeg','mjpeg'],['.webp','webp']])
const permissions=['read','write','media']

async function pixels(ctx,input,options,limit) {
  const chunks=[]
  let bytes=0
  await ffmpeg(ctx,['-threads','2',...options],{
    input:[input],timeout:60_000,onData:chunk=>{
      bytes+=chunk.length
      check(bytes<=limit,'Изображение слишком большое. Уменьшите разрешение.')
      chunks.push(chunk)
    }
  })
  check(bytes,'Не удалось декодировать изображение. Проверьте формат и кодеки FFmpeg.')
  return Buffer.concat(chunks,bytes)
}

// Decode one frame via stdin. A renamed playlist or a numbered filename must
// never let FFmpeg open other files or follow references to the network.
async function decode(ctx,data,codec) {
  const pam=await pixels(ctx,data,['-protocol_whitelist','pipe','-f','image2pipe','-c:v',codec,
    '-max_pixels',String(inputLimit),'-i','pipe:0','-frames:v','1','-c:v','pam','-pix_fmt','rgba',
    '-f','image2pipe','pipe:1'],inputLimit*4+256)
  const offset=pam.indexOf('ENDHDR\n')+7
  const header=pam.subarray(0,offset).toString('ascii')
  const width=Number(/^WIDTH (\d+)$/m.exec(header)?.[1])
  const height=Number(/^HEIGHT (\d+)$/m.exec(header)?.[1])
  check(offset>6 && width>0 && height>0 && width*height<=inputLimit && pam.length-offset===width*height*4,
    'Некорректный размер изображения.')
  return {rgba:pam.subarray(offset),width,height}
}

const raw=(width,height)=>['-f','rawvideo','-pix_fmt','rgba','-s',width+'x'+height,'-i','pipe:0','-frames:v','1']
const png=['-pix_fmt','rgba','-c:v','png','-f','image2pipe','pipe:1']

// Keep enclosed regions intact. Starting from the border, visit only pixels
// near the most common corner colour. Alpha zero doubles as the visited mark.
export function clearBackground(rgba,width,height,tolerance) {
  const last=width*height-1
  const corners=[0,width-1,last-width+1,last].map(i=>4*i).filter(i=>rgba[i+3])
  if(!corners.length)return
  const near=(a,b)=>Math.max(Math.abs(rgba[a]-rgba[b]),Math.abs(rgba[a+1]-rgba[b+1]),
    Math.abs(rgba[a+2]-rgba[b+2]))<=tolerance
  const score=i=>corners.filter(j=>near(i,j)).length
  const key=corners.sort((a,b)=>score(b)-score(a))[0]
  const queue=new Uint32Array(width*height)
  let start=0,end=0
  function visit(index){
    const i=4*index
    if(!rgba[i+3] || !near(i,key))return
    rgba[i+3]=0
    queue[end++]=index
  }
  for(let x=0;x<width;x++){visit(x);visit(last-x)}
  for(let y=0;y<height;y++){visit(y*width);visit(y*width+width-1)}
  while(start<end){
    const index=queue[start++]
    if(index%width)visit(index-1)
    if(index%width<width-1)visit(index+1)
    if(index>=width)visit(index-width)
    if(index+width<=last)visit(index+width)
  }
}

export async function renderImage(args,ctx) {
  const codec=decoder.get(extname(string(args.input)).toLowerCase())
  check(codec,'Выберите PNG, JPG или WebP.')
  check(args.removeBackground===undefined || typeof args.removeBackground==='boolean','Проверьте настройку удаления фона.')
  check(args.enhance===undefined || typeof args.enhance==='boolean','Проверьте настройку увеличения.')
  if(args.enhance) check(ctx.enhancement,'Назначьте модель увеличения в разделе «Модели → Медиа → Редактирование изображений».')
  const source=await decode(ctx,await readSmall(await ctx.input(args.input),40_000_000),codec)
  const x=number(args.x,0,source.width-1,0,true),y=number(args.y,0,source.height-1,0,true)
  const w=number(args.width,1,source.width-x,source.width-x,true)
  const h=number(args.height,1,source.height-y,source.height-y,true)
  const width=number(args.resizeWidth,1,8192,args.resizeHeight?Math.max(1,Math.round(w*args.resizeHeight/h)):w,true)
  const height=number(args.resizeHeight,1,8192,Math.max(1,Math.round(h*width/w)),true)
  check(width<=8192 && height<=8192 && width*height<=outputLimit,'Выберите размер до 12 мегапикселей, не более 8192 на сторону.')
  const filter='crop='+[w,h,x,y].join(':')+',scale='+width+':'+height+':flags=lanczos'
  const transform=[...raw(source.width,source.height),'-vf',filter]
  let data,method='none'
  if(args.removeBackground && !ctx.backgroundRemoval){
    const rgba=await pixels(ctx,source.rgba,[...transform,'-pix_fmt','rgba','-f','rawvideo','pipe:1'],width*height*4)
    check(rgba.length===width*height*4,'Не удалось прочитать все пиксели изображения.')
    clearBackground(rgba,width,height,number(args.tolerance,0,160,36,true))
    data=await pixels(ctx,rgba,[...raw(width,height),...png],pngLimit)
    method='edge'
  } else {
    data=await pixels(ctx,source.rgba,[...transform,...png],pngLimit)
    if(args.removeBackground){
      ctx.assertSiteAccess?.()
      const result=await ctx.backgroundRemoval(data,ctx.signal)
      check(Buffer.isBuffer(result)&&result.length<=pngLimit,'Некорректный ответ модели удаления фона.')
      const output=await decode(ctx,result,'png')
      check(output.width===width && output.height===height,'Модель изменила размер изображения.')
      data=await pixels(ctx,output.rgba,[...raw(width,height),...png],pngLimit)
      method='model'
    }
  }
  ctx.assertSiteAccess?.()
  if (args.enhance) {
    const result=await ctx.enhancement(data,ctx.signal)
    check(Buffer.isBuffer(result) && result.length<=pngLimit,'Некорректный результат увеличения.')
    const next=await decode(ctx,result,'png')
    const factor=next.width/width
    check((factor===2 || factor===3) && next.height===height*factor && next.width*next.height<=outputLimit,
      'Модель вернула неподдерживаемый масштаб.')
    data=await pixels(ctx,next.rgba,[...raw(next.width,next.height),...png],pngLimit)
    ctx.assertSiteAccess?.()
    return {data,width:next.width,height:next.height,method:method==='none'?'enhance':method+'+enhance'}
  }
  return {data,width,height,method}
}

export async function saveImage(ctx,output,{data,width,height,method}) {
  ctx.assertSiteAccess?.()
  const file=await destination(ctx,output,'.png')
  ctx.assertSiteAccess?.()
  const bytes=await save(ctx,file,data)
  return {path:output,bytes,width,height,method}
}

async function trim(args,ctx) {
  const audio=extname(string(args.output)).toLowerCase()==='.wav'
  const source=await inspect(ctx,args.input,audio?'audio':'video')
  const start=number(args.start,0,source.duration,0)
  const end=number(args.end,start+0.01,Math.min(start+600,source.duration+0.01))
  const target=await destination(ctx,args.output,'.wav','.mp4')
  const tracks=audio?['-map','0:a:0','-vn','-c:a','pcm_s16le','-ac','2','-ar','48000']:
    ['-map','0:V:0','-map','0:a:0?','-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2',
      '-c:v','libx264','-preset','veryfast','-threads','2','-pix_fmt','yuv420p',
      '-c:a','aac','-movflags','+faststart']
  const bytes=await encode(ctx,target,async temp=>{
    await ffmpeg(ctx,['-ss',String(start),...formats,'-max_pixels',String(4096*2304),'-i',source.path,
      '-t',String(end-start),...tracks,'-map_metadata','-1','-map_chapters','-1',temp])
    ctx.assertSiteAccess?.()
    check(await destination(ctx,args.output,'.wav','.mp4')===target,'Путь изменился.')
  })
  return {path:args.output,bytes,start,end}
}

export const editTool={
  name:'image.edit',description:'Обрезать, изменить размер, убрать фон и сохранить копию PNG.',
  permissions,args:{
    input:'PNG, JPG или WebP проекта',output:'новая копия .png',
    x:'слева, пиксели (0)',y:'сверху, пиксели (0)',width:'ширина области',height:'высота области',
    resizeWidth:'новая ширина',resizeHeight:'новая высота. Одно измерение сохраняет пропорции',
    enhance:'true — увеличить назначенной моделью в 2 или 3 раза после обрезки',
    removeBackground:'true — удалить фон',tolerance:'допуск простого фона 0–160 (36)'
  },
  run:async(args,ctx)=>saveImage(ctx,args.output,await renderImage(args,ctx))
}
export const trimTool={
  name:'video.trim',description:'Сохранить отрезок видео или аудио в MP4 или WAV.',
  permissions,args:{input:'медиафайл проекта',output:'новый MP4 или WAV',start:'начало, с (0)',end:'конец, с. Фрагмент до 600 с'},
  run:trim
}
