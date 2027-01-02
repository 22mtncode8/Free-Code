// Compare the registered CPU graphs on common inputs, without network.
import path from 'node:path'
import { mkdtemp, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { openStore } from '../src/store.mjs'
import { visualOptions } from '../src/models/media-options.mjs'
import { checksum } from '../src/setup/download.mjs'
import { runEngine } from '../src/engines/isolate.mjs'
import { ffmpeg } from '../src/plugins/media/common.mjs'

const tmp=await mkdtemp(path.resolve('.local/fc08-experiments/сравнение ONNX '))
const signal=AbortSignal.timeout(900000)
const ctx={settings:{ffmpeg:process.env.FFMPEG||'ffmpeg'},signal}
const store=await openStore(path.resolve('.local/fc08-experiments/lab'))
const square=path.join(tmp,'source.png'),small=path.join(tmp,'sample.png')
const values=[]
const render=(input,out)=>ffmpeg(ctx,['-f','lavfi','-i',input,'-frames:v','1',out])
async function raw(file,size,fmt='rgb24',flags='lanczos') {
  const buffers=[]
  await ffmpeg(ctx,['-i',file,'-vf','scale='+size+':'+size+':flags='+flags,'-pix_fmt',fmt,'-f','rawvideo','pipe:1'],
    {onData:c=>buffers.push(c)})
  const data=Buffer.concat(buffers)
  assert.equal(data.length,size*size*(fmt==='rgba'?4:3))
  return data
}
const psnr=(data,ref)=>{
  assert.equal(data.length,ref.length)
  let sum=0
  for(let i=0;i<ref.length;i++)sum+=(ref[i]-data[i])**2
  return 10*Math.log10(255**2/(sum/ref.length))
}
function overlap(data) {
  let tp=0,fp=0,fn=0
  for(let i=0;i<data.length/4;i++) {
    const x=i%192,y=Math.floor(i/192)
    const actual=data[i*4+3]>=128
    const reference=x>=40 && x<152 && y>=52 && y<140
    if(reference && actual)tp++
    if(!reference && actual)fp++
    if(reference && !actual)fn++
  }
  return {iou:tp/(tp+fn+fp),center:data[4*(96*192+96)+3],corner:data[3]}
}
try {
  await render('color=white:s=192x192,drawbox=x=40:y=52:w=112:h=88:c=red:t=fill',square)
  const detail=path.join(tmp,'detail.png')
  await render('testsrc2=s=288x288:r=1,format=rgb24',detail)
  await ffmpeg(ctx,['-i',detail,'-vf','scale=48:48:flags=bicubic','-frames:v','1',small])
  const reference=await raw(detail,96)
  const bicubic=psnr(await raw(small,96,'rgb24','bicubic'),reference)
  for(const item of visualOptions.filter(f=>f.engine==='onnx' && f.role!=='videoAnalysis')) {
    const spec=item.assets[0]
    const graph=item.id==='u2netp'?path.resolve('.local/fc08-experiments/media/u2netp.onnx'):
      path.join(store.home,'runtime','packages',spec.folder,spec.file)
    assert.equal(await checksum(graph,signal),spec.sha)
    const mask=item.role==='background'
    const start=performance.now()
    const output=path.join(tmp,item.id+'.png')
    const result=await runEngine(store,'media','media',{provider:item.id,role:item.role,graph,
      input:mask?square:small,output},{signal,timeout:600000,memoryMiB:Math.ceil(item.ram/1048576)})
    const elapsedSec=(performance.now()-start)/1000
    const size=mask?192:item.id==='espcn'?144:96
    assert.deepEqual(result.size,[size,size])
    const score=mask?overlap(await raw(output,192,'rgba')):{psnr:psnr(await raw(output,96),reference)}
    const row={model:item.id,...result,elapsedSec,...score}
    console.log(JSON.stringify(row))
    values.push(row)
    await writeFile(path.join(tmp,'report.json'),JSON.stringify({bicubic,values},null,2))
  }
  assert.equal(values.length,6)
  console.log(tmp,'reference bicubic PSNR',bicubic)
} finally { store.close() }
