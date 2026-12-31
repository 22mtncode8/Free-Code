import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { paths } from '../src/paths.mjs'
import { settings } from '../src/settings.mjs'
import { shortcut } from '../src/shortcuts.mjs'
import { execute, ffmpeg } from '../src/plugins/media/common.mjs'
import { planAds, videoPlugin } from '../src/plugins/media/video.mjs'

test('video ads preserve the end placement, honour settings and let the request override them',()=>{
  assert.deepEqual(settings({}).videoAds,{placement:'end',interval:30})
  const saved=settings({videoAds:{placement:'interval',interval:10}})
  assert.deepEqual(settings({videoAds:{placement:'middle'}},saved).videoAds,{placement:'middle',interval:10})
  for (const invalid of [{placement:'other'},{interval:0},{interval:1.2},{interval:301}]) {
    assert.throws(()=>settings({videoAds:invalid}))
  }
  assert.deepEqual(planAds(30,2,{}).cuts,[30])
  assert.deepEqual(planAds(30,2,{},saved.videoAds).cuts,[10,20])
  assert.deepEqual(planAds(30,2,{adPlacement:'middle'},saved.videoAds).cuts,[15])
  const plan=planAds(24,2.5,{adInterval:10})
  assert.deepEqual(plan.cuts,[10,20])
  assert.deepEqual(plan.starts,[10,22.5])
  assert.equal(plan.total,29)
  assert.deepEqual(planAds(30,1,{adPlacement:'end'},saved.videoAds).starts,[30])
  for (const invalid of [{adPlacement:'invalid'},{adPlacement:null},{adInterval:0},{adInterval:30},{adInterval:'5'},
    {adInterval:null},
    {adInterval:2.5},{adInterval:Infinity},{adInterval:5,adPlacement:'middle'}]) {
    assert.throws(()=>planAds(30,1,invalid))
  }
  assert.throws(()=>planAds(299,2,{adInterval:30}),/пятью минутами/)
  assert.throws(()=>planAds(0.04,2,{adPlacement:'middle'}),/коротк/)
  assert.throws(()=>planAds(30,2,{},{placement:'interval',interval:0}))
})

test('Russian and English requests preserve the ad source, placement, timing and output',()=>{
  const cases=[
    ['Смонтируй видео игра.mp4 с рекламой «Мой спонсор.mp4» посередине в результат.mp4',
      'video.remix',{input:'игра.mp4',ad:'Мой спонсор.mp4',adPlacement:'middle',output:'результат.mp4'}],
    ['Сделай нарезку из записи.mp4 на три клипа по 10 секунд с рекламой ad.mp4 каждые 8 секунд и озвучкой имя.wav',
      'video.remix',{count:3,seconds:10,ad:'ad.mp4',adPlacement:'interval',adInterval:8,voice:'имя.wav'}],
    ['Добавь рекламу ad.mp4 в видео «мой ролик.mp4» каждые 2 минуты и сохрани в готово.mp4',
      'video.clip',{input:'мой ролик.mp4',ad:'ad.mp4',adPlacement:'interval',adInterval:120,output:'готово.mp4',duration:300}],
    ['Вырежи из game.mp4 с 2 по 22 секунду с рекламой ad.mp4 в середине',
      'video.clip',{input:'game.mp4',start:2,duration:20,ad:'ad.mp4',adPlacement:'middle'}],
    ['Insert ad spot.mp4 into show.mp4 every minute as out.mp4',
      'video.clip',{ad:'spot.mp4',adPlacement:'interval',adInterval:60,output:'out.mp4'}],
    ['Вставь рекламу из файла promo.mp4 в середину ролика demo.mp4',
      'video.clip',{input:'demo.mp4',ad:'promo.mp4',adPlacement:'middle',format:'source'}],
    ['Remix show.mp4 with ad spot.mp4 at the end',
      'video.remix',{input:'show.mp4',ad:'spot.mp4',adPlacement:'end'}],
  ]
  for (const [text,tool,expected] of cases) {
    const result=shortcut(text)
    assert.equal(result?.tool,tool,text)
    for (const [key,value] of Object.entries(expected)) assert.equal(result.args[key],value,text)
  }
  for (const text of ['Вставь рекламу ../вне.mp4 в show.mp4 посередине','Смонтируй show.mp4 с рекламой ad.mp4 каждые 0 секунд',
    'Вставь рекламу ad.mp4 в show.mp4 каждые 2 минуты и удали оригинал','Remix show.mp4 with ad a.mp4 in the middle and open browser',
    'Вставь рекламу ad.mp4 в шоу.mp4 и сохрани в шоу.mp4','Смонтируй show.mp4 с рекламой ad.mp4 в середине и в конце']) {
    assert.equal(shortcut(text),null,text)
  }
})

test('video.clip and remix insert full-screen ads, pause main audio, then resume both streams', {
  skip:process.env.FREE_CODE_MEDIA_TEST!=='1',timeout:120_000
},async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'fc-ad-schedule-')))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const ctx={root,...paths(root),signal:new AbortController().signal,
    settings:{ffmpeg:process.env.FFMPEG||'ffmpeg',ffprobe:process.env.FFPROBE||'ffprobe'}}
  const run=(name,args)=>videoPlugin.tools.find(tool=>tool.name===name).run(args,ctx)
  async function video(file,color,seconds,hz) {
    await ffmpeg(ctx,['-f','lavfi','-i','color=c='+color+':size=160x90:r=30:duration='+seconds,
      ...(hz?['-f','lavfi','-i','sine=frequency='+hz+':duration='+seconds,'-c:a','aac']:[]),
      '-c:v','libx264',await ctx.output(file)])
  }
  async function check(file,seconds,frames) {
    const input=await ctx.input(file)
    const info=JSON.parse(await execute(ctx,ctx.settings.ffprobe,['-v','error','-of','json','-show_entries',
      'stream=codec_name,duration:format=duration',input]))
    assert.deepEqual(info.streams.map(s=>s.codec_name),['h264','aac'])
    for (const entry of [...info.streams,info.format]) {
      assert.ok(Math.abs(Number(entry.duration)-seconds)<0.075,JSON.stringify(info))
    }
    const capture=async args=>{
      const buffers=[]
      await ffmpeg(ctx,['-i',input,...args,'pipe:1'],{onData:chunk=>buffers.push(chunk)})
      return Buffer.concat(buffers)
    }
    const pixels=await capture(['-an','-vf','scale=1:1,format=rgb24','-f','rawvideo'])
    const sound=await capture(['-vn','-ar','8000','-ac','1','-f','s16le'])
    for (const [time,red,audible] of frames) {
      const pos=3*Math.floor(time*30)
      const rgb=pixels.subarray(pos,pos+3)
      assert.equal(rgb[0]>rgb[2],red,file+' '+time+'s RGB '+Array.from(rgb))
      const start=Math.floor(time*8000)
      let peak=0
      for (let i=start;i<start+400;i++) peak=Math.max(peak,Math.abs(sound.readInt16LE(2*i)))
      assert.equal(peak>150,audible,file+' '+time+'s audio peak '+peak)
    }
    return pixels
  }
  function verifyStarts(colors,expected) {
    const actual=[]
    for(let offset=3;offset<colors.length;offset+=3) {
      if(colors[offset]>colors[offset+2] && colors[offset-3]<colors[offset-1]) actual.push(offset/90)
    }
    assert.equal(actual.length,expected.length)
    for(const [i,time] of actual.entries())assert.ok(Math.abs(time-expected[i])<1/30)
  }
  await video('source.mp4','blue',6,450)
  await video('silent.mp4','blue',1)
  await video('promo.mp4','red',1)
  await video('loud.mp4','red',1,780)
  const options={format:'square',input:'source.mp4',ad:'promo.mp4'}
  ctx.videoAds={placement:'interval',interval:2}
  const sequence=await run('video.clip',{...options,secondary:'silent.mp4',voice:'source.mp4',adSeconds:0.5,output:'interval.mp4'})
  assert.deepEqual(sequence.adStarts,[2,4.5])
  assert.equal(sequence.requestedSeconds,7)
  await check(sequence.output,7,[[1.8,false,true],[2.25,true,false],[2.7,false,true],[4.75,true,false],[5.3,false,true],[6.8,false,true]])
  const middle=await run('video.remix',{...options,adPlacement:'middle',seconds:2,count:2,
    heatmap:[{time:0,score:1},{time:5,score:2}],output:'half.mp4'})
  assert.deepEqual(middle.adStarts,[2])
  await check(middle.output,5,[[1.8,false,true],[2.5,true,false],[3.3,false,true],[4.8,false,true]])
  const silent=await run('video.clip',{...options,input:'silent.mp4',format:'source',ad:'loud.mp4',adPlacement:'middle',output:'voice.mp4'})
  assert.deepEqual([silent.width,silent.height],[160,90])
  await check(silent.output,2,[[0.2,false,false],[0.8,true,true],[1.7,false,false]])
  // 50 ms is 1.5 frames. Rounding each spot independently can accumulate
  // enough drift to cut off the final part of the content.
  const fractional=await run('video.clip',{...options,adInterval:1,adSeconds:0.05,output:'fractional.mp4'})
  const colors=await check(fractional.output,6.25,[[6.1,false,true]])
  verifyStarts(colors,[1,2.05,3.1,4.15,5.2])
  // The graph for this many insertions exceeds a Windows command line.
  await video('long.mp4','blue',229)
  const dense=await run('video.clip',{...options,input:'long.mp4',format:'source',duration:229,
    adInterval:1,adSeconds:0.2,output:'dense.mp4'})
  assert.equal(dense.adStarts.length,228)
  assert.equal(dense.adStarts.at(-1),273.4)
  verifyStarts(await check(dense.output,274.6,[[273.5,true,false],[274.4,false,false]]),dense.adStarts)
  await assert.rejects(run('video.clip',{...options,output:'overwrite.mp4',adInterval:15}),/интервал/iu)
  await assert.rejects(run('video.clip',{...options,output:'interval.mp4'}))
  await assert.rejects(run('video.clip',{...options,ad:'../forbidden.mp4',output:'unsafe.mp4'}))
  await assert.rejects(readFile(join(root,'unsafe.mp4')))
})
