import test from 'node:test'
import assert from 'node:assert/strict'
import { artworkView, embedIllustration, illustratePage, illustrationInstruction, repeatedDrawing, vectorImage } from '../src/site-illustration.mjs'
import { noPageArtwork } from '../src/site-art-intent.mjs'
import { photoIntent } from '../src/site-photo.mjs'

test('only long runs of redundant solid paths stop a drawing in progress',()=>{
  const path=(x,y=20,other=50,fill='#f8fafc')=>'<path d="M50,20 L'+x+','+y+' L'+other+',30 Z" fill="'+fill+'"/>'
  const series=(draw,n=30)=>'<svg><g transform="translate(5,5)">'+Array.from({length:n},(_,i)=>draw(i)).join('\n ')
  assert.ok(repeatedDrawing(series(i=>path(-10*i))))
  assert.ok(repeatedDrawing(series(()=>path(0))))
  assert.ok(!repeatedDrawing(series(i=>path(-10*i),20)))
  assert.ok(!repeatedDrawing(series(i=>path(i,20,i+4)))) // visible tiling
  assert.ok(!repeatedDrawing(series(i=>path(i,20,50,i%2?'#abc':'#fafafa'))))
  assert.ok(!repeatedDrawing(series(i=>path(i%10))))
  assert.ok(!repeatedDrawing(series(i=>path(i,24)))) // fan of distinct angles
  assert.ok(!repeatedDrawing(series(i=>path(i).replace('/>',' opacity="0.35"/>'))))
  assert.ok(!repeatedDrawing(series(i=>i%15?path(i):'</g><g>'+path(i))))
  assert.ok(!repeatedDrawing(series(i=>path(i)).replace('<svg>','')))
})

const drawing='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480">'+
  '<defs><linearGradient id="sun"><stop offset="0" stop-color="#fff"/></linearGradient></defs>'+
  '<g fill="url(#sun)"><circle cx="25" cy="50" r="20"/><ellipse rx="15" ry="3"/>'+
  '<rect width="20" height="50"/><path d="M1 1L20 50Z"/><line x1="20" x2="53"/></g></svg>'
const decode=image=>Buffer.from(image.uri.split(',')[1],'base64').toString('utf8')
const options={
  config:{effort:'max',model:{provider:'llama',context:8192}},
  design:{direction:'Layout and interaction instructions',palette:'palette_123',artwork:'art for this brief',illustrate:true},
  text:'Сделай сайт студии',generate:async()=>drawing,signal:new AbortController().signal,send:()=>{}
}

test('standalone artwork preserves what the model drew with its own viewBox and paint references',()=>{
  const image=vectorImage('\x60\x60\x60svg\n'+drawing+'\n\x60\x60\x60')
  assert.equal(image.width,640)
  assert.equal(image.height,480)
  assert.equal(decode(image),drawing)
  const paint=drawing.replace('stop-color="#fff"','style="stop-color:#050510;stop-opacity:1"')
  assert.equal(decode(vectorImage(paint)),paint)
  const glow=drawing.replace('</defs>','<filter id="glow"><feGaussianBlur stdDeviation="3"/></filter></defs>')
    .replace('<g fill','<g filter="url(#glow)" fill')
  assert.equal(decode(vectorImage(glow)),glow)
  assert.equal(vectorImage(glow.replace('stdDeviation="3"','stdDeviation="800"')),undefined)
  assert.match(illustrationInstruction(image),/640 × 480/)
  const html='<p>original-art.svg</p><img src="./original-art.svg" alt="work"><img src="local.svg">'
  assert.equal(embedIllustration(html,image),html.replace('./original-art.svg',image.uri))
  assert.equal(embedIllustration("url('original-art.svg')",image),"url('"+image.uri+"')")
  assert.equal(embedIllustration(html),html)
  assert.equal(embedIllustration('<img src="https://example.test/original-art.svg">',image),'<img src="https://example.test/original-art.svg">')
  const jpeg={uri:'data:image/jpeg;base64,abc=',photo:{}}
  const css='<div style="background:url(original-art.jpg)"></div>'
  assert.equal(embedIllustration(css,jpeg),css.replace('original-art.jpg',jpeg.uri))
  const hidden='<!-- <img src="original-art.jpg"> --><script>const s = "url(original-art.jpg)"</script><style>/* url(original-art.jpg) */</style>'
  assert.equal(embedIllustration(hidden,jpeg),hidden)
  const nested='<img alt="Photo" src="./images/original-art.jpg">'
  assert.equal(embedIllustration(nested,jpeg),nested.replace('./images/original-art.jpg',jpeg.uri))
  const dynamic='<script>const item = \x60<img src="original-art.jpg" alt="${item.alt}">\x60; photo.src = "./original-art.jpg"</script>'
  assert.equal(embedIllustration(dynamic,jpeg),dynamic.replace(/(?:\.\/)?original-art\.jpg/g,jpeg.uri))
  const disabled='<script>// image.src = "original-art.jpg"\n/* <img src="original-art.jpg"> */</script>'
  assert.equal(embedIllustration(disabled,jpeg),disabled)
  const legacy=drawing.replace('<rect ','<rect id="a" ').replace('</svg>','<use xlink:href="#a"/></svg>')
  assert.equal(vectorImage(legacy),undefined)
  assert.ok(vectorImage(legacy.replace('<svg ','<svg xmlns:xlink="http://www.w3.org/1999/xlink" ')))
})

test('only repeated JPEG references exceeding the byte budget use the in-memory small copy',async()=>{
  const {compactJPEG}=await import('../src/site-illustration.mjs')
  const jpeg=(n,value)=>'data:image/jpeg;base64,'+Buffer.concat([
    Buffer.from([255,216,255]),Buffer.alloc(n,value),Buffer.from([255,217])
  ]).toString('base64')
  const uri=jpeg(110000,123),small=jpeg(12000,87)
  const image={width:512,height:512,photo:{},uri,[compactJPEG]:small}
  const tag='<img src="original-art.jpg">'
  const picture=data=>tag.replace('original-art.jpg',data)
  const pair=tag+'<script>img.src="./original-art.jpg"</script>'
  assert.equal(embedIllustration(tag,image),picture(uri))
  assert.equal(embedIllustration(pair,image),picture(uri)+'<script>img.src="'+small+'"</script>')
  const moderate=jpeg(64000,92)
  assert.equal(embedIllustration(tag.repeat(2),{...image,uri:moderate}),picture(moderate).repeat(2))
  assert.equal(embedIllustration(tag.repeat(9),image),picture(small).repeat(9))
  const count=3
  const padding=256000-Buffer.byteLength(picture(uri)+picture(small).repeat(count-1))
  const prefix='я'.repeat(Math.floor(padding/2))+' '.repeat(padding%2)
  assert.equal(Buffer.byteLength(embedIllustration(prefix+tag.repeat(count),image)),256000)
  assert.equal(embedIllustration(prefix+'я'+tag.repeat(count),image),prefix+'я'+picture(small).repeat(count))
  assert.equal(embedIllustration(tag.repeat(3),{...image,uri:'__embedded__'}),picture('__embedded__').repeat(3))
  assert.equal(embedIllustration('<!-- '+tag+' -->'+tag,image),'<!-- '+tag+' -->'+picture(uri))
  assert.throws(()=>embedIllustration(tag.repeat(20),image),/слишком велика/)
  assert.throws(()=>embedIllustration('я'.repeat(65000)+tag,image),/слишком велика/)
  for (const bad of [undefined,'https://example.test/asset.jpg','data:image/svg+xml;base64,abc=','x" onload="abc'])
    assert.throws(()=>embedIllustration(tag.repeat(2),{...image,[compactJPEG]:bad}),/слишком велика/)
  assert.throws(()=>embedIllustration('<img src="original-art.svg">'.repeat(2),{...image,photo:undefined}),/слишком велика/)
  assert.ok(!JSON.stringify(image).includes(small))
  const view=artworkView(image,[{role:'user',content:'Сайт'}],8192)
  assert.deepEqual(view[0].images,[uri.split(',')[1]])
  assert.ok(!illustrationInstruction(image).includes(small))
})

test('native studio JPEG can be downsampled in memory without a second render',
  {skip:!process.env.FREE_CODE_MEDIA_TEST},async()=>{
    const {smallPhoto}=await import('../src/site-photo.mjs')
    const {ffmpeg}=await import('../src/plugins/media/common.mjs')
    const ctx={signal:AbortSignal.timeout(20000),settings:{ffmpeg:process.env.FFMPEG||'ffmpeg'}}
    const parts=[]
    await ffmpeg(ctx,['-f','lavfi','-i','testsrc2=s=512x512','-frames:v','1','-c:v','mjpeg','-q:v','4',
      '-f','image2pipe','pipe:1'],{onData:part=>parts.push(part)})
    const jpg=Buffer.concat(parts),original=Buffer.from(jpg)
    const uri=await smallPhoto(ctx,jpg)
    assert.match(uri,/^data:image\/jpeg;base64,\/9j\//)
    const compact=Buffer.from(uri.split(',')[1],'base64')
    assert.ok(compact.length<jpg.length)
    assert.deepEqual(jpg,original)
    let bytes=0
    await ffmpeg(ctx,['-protocol_whitelist','pipe','-f','mjpeg','-i','pipe:0','-frames:v','1',
      '-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{input:[compact],onData:part=>{bytes+=part.length}})
    assert.equal(bytes,224*224*3)
    assert.equal(await smallPhoto(ctx,Buffer.alloc(500)),undefined)
    await assert.rejects(smallPhoto({...ctx,signal:AbortSignal.abort()},jpg),{name:'AbortError'})
  })

test('only a measured three by three photo palette can guide the HTML author',()=>{
  const colors=['#191d26','#6f7054','#aa8a6f','#d6ae88','#d7bb91','#ae5423','#89501b','#c6956c','#35331e']
  const image={photo:{},uri:'data:image/jpeg;base64,private',colorGrid:colors}
  const guidance=illustrationInstruction(image)
  assert.match(guidance,/#191d26.*#aa8a6f.*#c6956c.*#35331e/)
  assert.match(guidance,/changes in brightness.*unless the client requested/)
  assert.doesNotMatch(illustrationInstruction({...image,colorGrid:Array(9).fill('#ac9887')}),/changes in brightness/)
  assert.doesNotMatch(guidance,/private/)
  for(const colorGrid of [undefined,{},colors.slice(1),[...colors,'#123456'],[...colors.slice(1),'/run shell']]) {
    assert.doesNotMatch(illustrationInstruction({...image,colorGrid}),/#aa8a6f|\/run|private/)
  }
  assert.doesNotMatch(illustrationInstruction({...image,photo:undefined}),/#aa8a6f/)
})

test('native photo palette uses the embedded JPEG in memory and preserves the order of its tones',
  {skip:!process.env.FREE_CODE_MEDIA_TEST},async()=>{
    const {photoColors}=await import('../src/site-photo.mjs')
    const {ffmpeg}=await import('../src/plugins/media/common.mjs')
    const ctx={signal:AbortSignal.timeout(20000),settings:{ffmpeg:process.env.FFMPEG||'ffmpeg'}}
    const parts=[]
    await ffmpeg(ctx,['-f','lavfi','-i','color=red:s=96x96,drawbox=x=0:y=64:w=96:h=32:color=blue:t=fill',
      '-frames:v','1','-c:v','mjpeg','-q:v','3','-f','image2pipe','pipe:1'],{onData:part=>parts.push(part)})
    const jpg=Buffer.concat(parts)
    const bytes=Buffer.from(jpg)
    const colors=await photoColors(ctx,jpg)
    assert.deepEqual(bytes,jpg)
    assert.equal(colors.length,9)
    for (const [i,color] of colors.entries()) {
      assert.match(color,/^#[a-f\d]{6}$/)
      const [r,g,b]=Buffer.from(color.slice(1),'hex')
      assert.ok(i<6?r>220 && b<32:b>220 && r<32,color)
      assert.ok(g<32)
    }
    assert.equal(await photoColors(ctx,Buffer.alloc(512)),undefined)
    const stopped=AbortSignal.abort()
    await assert.rejects(photoColors({...ctx,signal:stopped},jpg),{name:'AbortError'})
  })

test('incomplete drawings, active content, broken paint references and external resources are rejected',()=>{
  const invalid=[
    '<a href="x"/>','<script>alert(1)</script>','<foreignObject/>','<image href="https://example.org/a"/>',
    '<animate attributeName="href"/>','<style>body{display:none}</style>','<g onload="x"/>',
    '<g fill="url(https://example.org/a)"/>','<g xlink:href="javascript:alert(1)"/>',
    '<g/><svg/>','<g><path/></circle>','<g id="sun"/>','<path d="M" d="L"/>','<path fill="url(#missing)"/>','<desc><3</desc>',
    '<g style="display:none"/>','<path fill="&#60;"/>','<!DOCTYPE x>','<path an=unquoted/>',
    '<path style="fill:url(http://example.test)"/>','<path style="stroke:#fff;filter:url(#missing)"/>'
  ]
  for (const fragment of invalid) assert.equal(vectorImage(drawing.replace('</svg>',fragment+'</svg>')),undefined,fragment)
  for (const raw of [null,'','x'.repeat(24005),drawing.slice(0,-2),drawing+drawing,drawing.replace('640','0'),drawing.replace('480','NaN'),
    drawing.replace(/<g fill=.*<\/g>/,'<circle/>'),drawing.replace('0 0 640 480','0 0 2'),drawing.replace('url(#sun)','url(#other)')])
    assert.equal(vectorImage(raw),undefined)
})

test('a visual plan cannot override explicit requests for a site without artwork',async()=>{
  for (const text of ['Сделай сайт кафе, не используй картинки','Создай сайт. Не добавляй иллюстрации',
    'Не добавляй рисунок','Сайт без картин','Сайт, только\nтекст',
    'Сайт без каких-либо изображений','Картинки не нужны','Не рисуй ничего, только текст',
    'Без шаблонов и графики','Никаких рисунков','No images','Do not add any illustrations',
    'Build the page without any graphics','Don’t use pictures','A text-only website','Use only text']) {
    let calls=0
    assert.equal(noPageArtwork(text),true,text)
    assert.equal(photoIntent(text),'off',text)
    assert.equal(await illustratePage({...options,text,generate:async()=>{calls++;return drawing}}),undefined,text)
    assert.equal(calls,0,text)
  }
})

test('photo, vector and supplied artwork constraints keep their individual scope',async()=>{
  for(const text of ['Без фото, нарисуй SVG','Только SVG','No photos, draw a vector illustration','SVG only']) {
    assert.equal(noPageArtwork(text),false,text)
    assert.equal(photoIntent(text),'off',text)
    assert.equal(decode(await illustratePage({...options,text})),drawing,text)
  }
  for(const text of ['Сайт без SVG с фото','Не используй SVG, добавь фото','Without SVG with a photo']) {
    assert.equal(noPageArtwork(text),false,text)
    assert.equal(photoIntent(text),'requested',text)
    assert.equal(await illustratePage({...options,text}),undefined,text)
  }
  for(const text of ['Сайт с фотографией из hero.jpg','Возьми изображения из папки','Use the attached image']) {
    assert.equal(noPageArtwork(text),false,text)
    assert.equal(photoIntent(text),'off',text)
    assert.equal(await illustratePage({...options,text}),undefined,text)
  }
  assert.equal(noPageArtwork('Сайт без шаблона с картинками'),false)
  assert.equal(noPageArtwork('No template with original illustrations'),false)
})

test('artwork is optional, local, bounded and cancellable with no access to tools',async()=>{
  for (const change of [{design:{illustrate:false}},{text:'Сайт без иллюстраций'},{text:'A text-only website'},
    {config:{...options.config,effort:'high'}},{config:{effort:'max',model:{provider:'remote',context:8192}}},
    {config:{effort:'max',model:{provider:'llama',context:2048}}}]) {
    let calls=0
    assert.equal(await illustratePage({...options,...change,generate:async()=>{calls++;return drawing}}),undefined)
    assert.equal(calls,0)
  }
  assert.equal(decode(await illustratePage(options)),drawing)
  const events=[]
  await illustratePage({...options,send:event=>events.push(event),generate:async(_,messages,progress)=>{
    const body=messages.at(-1).content
    assert.ok(body.includes(options.design.palette) && body.includes(options.design.artwork))
    assert.ok(!body.includes(options.design.direction) && !body.includes(options.text))
    progress(drawing)
    return drawing
  }})
  assert.equal(events.at(-1).label,'Рисую иллюстрацию для сайта · фигур 5')
  assert.doesNotMatch(JSON.stringify(events),/<svg|<path|art for this brief/i)
  assert.equal(await illustratePage({...options,generate:async()=>{throw Error('offline')}}),undefined)
  let continued=false
  assert.equal(await illustratePage({...options,generate:async(_,__,progress)=>{
    progress('<svg><te')
    progress('xt x="10">12:00')
    continued=true
    return drawing
  }}),undefined)
  assert.equal(continued,false)
  for (const tag of ['feTurbulence','feImage','a','animateTransform','font-face']) {
    let tail=false
    assert.equal(await illustratePage({...options,generate:async(_,__,progress)=>{
      progress('<svg><defs><filter><'+tag.slice(0,2))
      progress(tag.slice(2)+' ')
      tail=true
      return drawing
    }}),undefined)
    assert.equal(tail,false,tag)
  }
  const split=await illustratePage({...options,generate:async(_,__,progress)=>{
    for (const chunk of ['<svg><!-- Avoid <text','> and <image> -->','<defs><linearGrad','ient id="sky"','/>']) progress(chunk)
    return drawing
  }})
  assert.equal(decode(split),drawing)
  const controller=new AbortController()
  await assert.rejects(illustratePage({...options,signal:controller.signal,generate:async()=>{controller.abort();return drawing}}),{name:'AbortError'})
})
