import test from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, realpath, rename, rm, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { animationOutput } from '../src/diagnostics/animation-output.mjs'
import { paths } from '../src/paths.mjs'

// Two 1×1 frames with a global black/white palette, LZW codes [clear,pixel,end].
const header='47494638396101000100800000000000ffffff'
const black='21f90400050000002c0000000001000100000202440100'
const white='21f90400090000002c00000000010001000002024c0100'
const gif=Buffer.from(header+black+white+'3b','hex')

async function fixture(t) {
  const dir=await realpath(await mkdtemp(path.join(tmpdir(),'fc-gif-')))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const root=path.join(dir,'project')
  await mkdir(root)
  const controller=new AbortController()
  const ctx={...paths(root),signal:controller.signal}
  const since=Date.now()-50
  const file=name=>path.join(root,name)
  const inspect=async(name,data)=>{
    await writeFile(file(name),data)
    return animationOutput(ctx,name,since)
  }
  return {ctx,controller,since,file,inspect}
}

test('a fresh GIF reports its dimensions, frames and total delay, including local palettes and comments',async t=>{
  const {inspect}=await fixture(t)
  const name='прыжок мяча.GIF'
  assert.deepEqual(await inspect(name,gif),{path:name,format:'gif',bytes:gif.length,width:1,height:1,frames:2,durationMs:140})
  const local=white.replace('0100000202','010080000000ffffff0202')
  const data=Buffer.from(header+'21fe032c3b2100'+black+local+'3b','hex')
  assert.equal((await inspect('local.gif',data)).durationMs,140)
})

// Synthetic image descriptors only. No test relies on decoding pixel data.
function rectangles(points) {
  const screen=Buffer.from(header,'hex')
  screen.writeUInt16LE(100,6)
  screen.writeUInt16LE(100,8)
  const frames=points.map(([x,y,size=6,delay=4])=>{
    const block=Buffer.from(black,'hex')
    block.writeUInt16LE(delay,4)
    block.writeUInt16LE(x,9)
    block.writeUInt16LE(y,11)
    block.writeUInt16LE(size,13)
    block.writeUInt16LE(size,15)
    return block
  })
  return Buffer.concat([screen,...frames,Buffer.of(0x3b)])
}

test('motion is optional and measures only the local update rectangles, with one timing bound for all frames',async t=>{
  const {ctx,since,inspect}=await fixture(t)
  const points=[80,80,74,68,62,56,56,56,62,68,74,80,80].map(y=>[40,y])
  points.splice(6,0,[0,0,100,140])
  const plain=await inspect('up-down.gif',rectangles([[0,0,100],...points]))
  assert.ok(!('motion' in plain))
  const {motion,...info}=await animationOutput(ctx,'up-down.gif',since,{motion:true})
  assert.deepEqual(info,plain)
  assert.deepEqual(motion,{spanX:0,spanY:.24,verticalReversal:true,longestFrameMs:1400})
})

test('monotone motion, one noisy point and a small wobble do not prove a vertical reversal',async t=>{
  const {ctx,since,inspect}=await fixture(t)
  const xs=Array.from({length:16},(_,i)=>10+i*4)
  for(const ys of [xs,[...xs].reverse(),xs.map((_,i)=>i===8?50:40+i%3)]) {
    await inspect('move.gif',rectangles(xs.map((x,i)=>[x,ys[i]])))
    const {motion}=await animationOutput(ctx,'move.gif',since,{motion:true})
    assert.ok(motion.spanX>.4)
    assert.equal(motion.verticalReversal,false)
  }
})

test('short, noisy, scattered, mostly full or unbounded update sequences remain inconclusive',async t=>{
  const {ctx,since,inspect}=await fixture(t)
  const points=Array.from({length:15},(_,i)=>[10+i*2,20+i*3])
  for(const sequence of [
    points.slice(0,4),points.map((_,i)=>[10+i%2,20+i%3]),
    points.map((_,i)=>[35,i%2?25:36]),points.map((_,i)=>[i%2?40:48,26]),
    [...points,...Array(3).fill([0,0,100]),...points],
    points.map((_,i)=>[i%2?70:5,20+i]),points.map(()=>[0,0,100]),
    points.map((p,i)=>i%3?p:[0,0,100]),points.map(([x,y])=>[x,y,6,0]),
    Array.from({length:4100},(_,i)=>[20,10+Math.abs(i%30-15)])
  ]) {
    const plain=await inspect('unknown.gif',rectangles(sequence))
    assert.ok(plain)
    assert.deepEqual(await animationOutput(ctx,'unknown.gif',since,{motion:true}),plain)
  }
})

test('a GIF awaiting user input cannot provide a reliable animation timing signal',async t=>{
  const {ctx,since,inspect}=await fixture(t)
  const data=rectangles(Array.from({length:15},(_,i)=>[10+i*2,20+i*3]))
  data[header.length/2+3]=2
  const plain=await inspect('manual.gif',data)
  assert.ok(plain)
  assert.deepEqual(await animationOutput(ctx,'manual.gif',since,{motion:true}),plain)
})

test('a malformed, static, incomplete or oversized GIF cannot confirm a render',async t=>{
  const {ctx,since,file,inspect}=await fixture(t)
  for(const data of [
    Buffer.alloc(0),Buffer.alloc(64),gif.subarray(0,-1),gif.subarray(0,-5),Buffer.concat([gif,gif]),
    ...[header+black+'3b',header+black+white.replace('21f904','21f903')+'3b',
      header+black+white.replace('02024c01','02fe4c01')+'3b',
      header+black+white.replace('2c0000','2c0200')+'3b',
      header+black+white.replace('02024c01','00024c01')+'3b'].map(s=>Buffer.from(s,'hex'))
  ]) assert.equal(await inspect('bad.gif',data),null)
  await truncate(file('bad.gif'),16*1024*1024+1)
  assert.equal(await animationOutput(ctx,'bad.gif',since),null)
})

test('an output must be current, inside the project, regular, unlinked and unchanged during inspection',async t=>{
  const {ctx,since,file,inspect}=await fixture(t)
  await inspect('old.gif',gif)
  await utimes(file('old.gif'),new Date(since-60000),new Date(since-60000))
  await mkdir(file('folder.gif'))
  await writeFile(file('../outside.gif'),gif)
  await link(file('../outside.gif'),file('linked.gif'))
  for(const name of ['old.gif','folder.gif','missing.gif','../outside.gif','linked.gif']) {
    assert.equal(await animationOutput(ctx,name,since),null,name)
  }
  for(const replaceAt of [2,3]) {
    const target='changed-'+replaceAt+'.gif'
    await writeFile(file(target),gif)
    await writeFile(file('new.gif'),gif)
    let count=0
    const input=async name=>{
      if(++count===replaceAt) {
        await rename(file(name),file('previous-'+replaceAt+'.gif'))
        await rename(file('new.gif'),file(name))
      }
      return ctx.input(name)
    }
    assert.equal(await animationOutput({...ctx,input},target,since),null)
    assert.equal(count,replaceAt)
  }
})

test('cancellation is propagated, including while resolving the project path',async t=>{
  const {ctx,since,controller}=await fixture(t)
  const input=async()=>{controller.abort();throw Error('interrupted')}
  await assert.rejects(animationOutput({...ctx,input},'a.gif',since),{name:'AbortError'})
  await assert.rejects(animationOutput(ctx,'a.gif',since),{name:'AbortError'})
})

test('container probes reject mislabelled data and never infer timing for an undecoded file',async t=>{
  const {inspect}=await fixture(t)
  const samples={
    mp4:'000000186674797069736f6d0000020069736f6d6d703431',
    mov:'0000001466747970717420200000020071742020000000086d646174',
    webm:'1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810242858102',
    mkv:'1a45dfa3a34286810142f7810142f2810442f381084282886d6174726f736b614287810442858102',
    avi:'5249464610000000415649204c495354040000006864726c',
    webp:'524946461600000057454250565038580a00000002000000000000000000',
    apng:'89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489000000086163544c0000000200000000f38d9370'
  }
  for(const [format,hex] of Object.entries(samples)) {
    const data=Buffer.from(hex,'hex'),name='animation.'+format
    assert.deepEqual(await inspect(name,data),{path:name,format,bytes:data.length})
    assert.equal(await inspect(name,gif),null)
  }
  assert.equal(await inspect('image.png',gif),null)
})
