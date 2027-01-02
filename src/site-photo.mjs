import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { localImage } from './setup/diffusion.mjs'
import { ffmpeg } from './plugins/media/common.mjs'
import { skipPhoto } from './site-art-intent.mjs'
import { compactJPEG } from './site-illustration.mjs'

// Exact geometry, data and editable artwork belong in source. The local
// studio can paint an independent scene but cannot make an interactive map.
const exactArt=/векторн|диаграмм|черт[её]ж|логотип|инфографик|схем[уаые]|(?:точн|интерактивн)\p{L}* карт|карт[ауые] маршрут|без (?:растров|генерац)|(?:только|на|через) css|\b(?:svg|vectors?|diagrams?|charts?|blueprints?|logos?|infographics?|(?:accurate|interactive|route) maps?|(?:only|just|using) css|css[- ]only|no raster)\b/iu

// Asset references and explicit "no" instructions take priority even when
// the image plugin was previously granted unattended access.
export function photoIntent(text) {
  if (skipPhoto(text)) return 'off'
  if (/(?:^|[^\p{L}])(?:с|добавь|нужн\p{L}*|сгенерируй|создай|помести|покажи|вставь)\s+(?:[\p{L}-]+\s+){0,3}фото(?:графи\p{L}*)?(?!\p{L})|(?:крупн|больш|реалистичн)\p{L}* фото|\b(?:(?:with|add|generate|include|create) (?:[\w-]+ ){0,4}(?:photographs?|photos?)|photographic|photorealistic)\b/iu.test(text))
    return 'requested'
  return 'auto'
}

// A photograph is optional. Only use the installed, native renderer. Neither
// setup, downloads, WebUI nor an API provider can be started by this path.
export function photoMode(text,config,components,tool,assigned) {
  const {paths,permissions}=config
  const image=assigned||components?.image
  if (config.effort!=='max' || !tool || !paths.ffmpeg || (!assigned && (paths.sdEngine==='webui' ||
      image?.backend!=='native' || !image.engine || image.quality!==paths.imageQuality ||
      (image.requestedDevice||'auto')!==paths.imageDevice)) ||
      tool.permissions.some(k=>!['allow','ask'].includes(permissions[k])))
    return
  const intent=photoIntent(text)
  // The model can propose a photo when a photographic renderer is already
  // installed. "Ask" still requires a separate image.generate approval.
  if (intent==='requested' || intent==='auto' && image.quality==='photo' && !exactArt.test(text)) return intent
}

export function studioIllustration(mode,design) {
  return mode==='auto' && !!design?.illustrate && !design.photograph &&
    !/\b(?:svg|diagram|chart|technical drawing|wireframe|logo)\b|диаграмм|черт[её]ж|схематич|логотип/iu.test(design.artwork)
}

function validJPEG(jpg) {
  return Buffer.isBuffer(jpg) && jpg.length>=128 && jpg.length<=165000 &&
    jpg.readUInt16BE()===0xffd8 && jpg.readUInt16BE(jpg.length-2)===0xffd9
}

// Keep a small, optional copy for repeated references in the final HTML.
// The same already-rendered studio JPEG is the only permitted input.
export async function smallPhoto(ctx,jpg) {
  ctx.signal.throwIfAborted()
  if (!validJPEG(jpg)) return
  const parts=[]
  let length=0
  try {
    await ffmpeg(ctx,['-protocol_whitelist','pipe','-f','mjpeg','-i','pipe:0','-frames:v','1',
      '-map_metadata','-1','-vf','scale=224:224:flags=area','-pix_fmt','yuvj420p',
      '-c:v','mjpeg','-q:v','12','-f','image2pipe','pipe:1'],{
      input:[jpg],timeout:8000,onData:part=>{
        if ((length+=part.length)>32000) throw Error('Слишком большая миниатюра.')
        parts.push(part)
      }
    })
    ctx.signal.throwIfAborted()
    const small=Buffer.concat(parts)
    if (small.length<jpg.length && validJPEG(small)) return 'data:image/jpeg;base64,'+small.toString('base64')
  } catch { ctx.signal.throwIfAborted() }
}

// The author can match the palette of the finished shot without copying
// the JPEG into a prompt or assuming every coding model supports vision.
export async function photoColors(ctx,jpg) {
  ctx.signal.throwIfAborted()
  if (!validJPEG(jpg)) return
  const grid=Buffer.alloc(27)
  let length=0
  try {
    await ffmpeg(ctx,['-protocol_whitelist','pipe','-f','mjpeg','-i','pipe:0','-frames:v','1',
      '-vf','format=rgb24,scale=3:3:flags=area','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{
      input:[jpg],timeout:8000,onData:part=>{
        if (length+part.length>grid.length) throw Error('Неверный размер палитры.')
        length+=part.copy(grid,length)
      }
    })
    if (length===grid.length) return grid.toString('hex').match(/.{6}/g).map(hex=>'#'+hex)
  } catch { ctx.signal.throwIfAborted() }
}

// Invoked only inside the normal image.generate permission and runtime lock.
// Never write an additional image into a project (or accept a model path).
export async function renderSitePhoto(ctx,prompt) {
  ctx.signal.throwIfAborted()
  if ((!ctx.assignedImage && (ctx.components.image?.backend!=='native' || ctx.settings.sdEngine==='webui')) || !ctx.settings.ffmpeg)
    throw Error('Для фотографии нужен настроенный локальный генератор и FFmpeg.')
  const dir=await mkdtemp(path.join(ctx.home,'site-photo-'))
  try {
    // Test the configured encoder before spending GPU time on an image.
    await ffmpeg(ctx,['-version'],{cwd:dir,timeout:10000})
    ctx.assertSiteAccess()
    const target=path.join(dir,'source.png')
    const result=await localImage(ctx,target,{prompt,width:512,height:512,steps:18,seed:-1,
      negative:'text, typography, logos, watermark, signature, low resolution, distorted, blurry'})
    ctx.assertSiteAccess()
    const buffers=[]
    let length=0
    await ffmpeg(ctx,['-protocol_whitelist','file,pipe','-i',target,'-frames:v','1','-map_metadata','-1',
      '-c:v','mjpeg','-q:v','4','-f','image2pipe','pipe:1'],{
      cwd:dir,timeout:30000,onData:chunk=>{
        if ((length+=chunk.length)>165000) throw Error('Слишком большое изображение для одной страницы.')
        buffers.push(chunk)
      }
    })
    ctx.assertSiteAccess()
    const jpg=Buffer.concat(buffers)
    if (!validJPEG(jpg))
      throw Error('Не удалось подготовить фотографию для сайта.')
    const colorGrid=await photoColors(ctx,jpg)
    ctx.assertSiteAccess()
    const small=await smallPhoto(ctx,jpg)
    ctx.assertSiteAccess()
    const {width,height,model,device,seed}=result
    return {width,height,colorGrid,photo:{model,device,seed},uri:'data:image/jpeg;base64,'+jpg.toString('base64'),
      [compactJPEG]:small}
  } finally {
    await rm(dir,{recursive:true,force:true,maxRetries:3})
  }
}
