import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { extname } from 'node:path'

const gifLimit=16*1024*1024
const formats=new Set(['gif','apng','webp','mp4','mov','webm','mkv','avi'])

// GIF image descriptors bound the area refreshed by the encoder. Their
// centres can suggest a trajectory, but do not identify anything depicted.
const median=(a,b,c)=>a+b+c-Math.min(a,b,c)-Math.max(a,b,c)
function motionEstimate(points,width,height,frames,longestFrameMs) {
  if(!points || points.length<7 || points.length<(frames-1)*.8 ||
      points[0].index>3 || frames-1-points.at(-1).index>2) return
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity
  let up=false,down=false
  const vertical=Math.max(3,.05*height)
  for(let i=1;i<points.length;i++) {
    const a=points[i-1],b=points[i],c=points[i+1]
    // Missing runs or sudden jumps may join two unrelated regions.
    if(b.index-a.index>3 || Math.abs(b.x-a.x)>width*.16 || Math.abs(b.y-a.y)>height*.16) return
    if(!c)break
    // Discard isolated outliers and require a material excursion in each
    // direction. Do not count the jump from the final frame back to frame 1.
    const x=median(a.x,b.x,c.x),y=median(a.y,b.y,c.y)
    if(maxY-y>=vertical)up=true
    if(y-minY>=vertical)down=true
    minX=Math.min(minX,x)
    maxX=Math.max(maxX,x)
    minY=Math.min(minY,y)
    maxY=Math.max(maxY,y)
  }
  const horizontal=maxX-minX>=Math.max(3,.05*width)
  if(!up && !down && !horizontal)return
  // Two blinking regions can alternate indefinitely without travelling.
  // Require samples between the extremes on every significant axis.
  const crosses=(axis,lo,hi)=>{
    const margin=(hi-lo)/5
    return points.some(p=>p[axis]>lo+margin && p[axis]<hi-margin)
  }
  if(horizontal && !crosses('x',minX,maxX) || (up || down) && !crosses('y',minY,maxY))return
  return {spanX:(maxX-minX)/width,spanY:(maxY-minY)/height,verticalReversal:up&&down,longestFrameMs}
}

// Inspect blocks, never decompress pixels. The reader caps both input bytes
// and the number of blocks a malformed chain of tiny extensions can consume.
function gifInfo(data,track) {
  if(!['GIF87a','GIF89a'].includes(data.toString('latin1',0,6))) return null
  const width=data.readUInt16LE(6),height=data.readUInt16LE(8)
  if(!width || !height) return null
  const palette=flags=>flags&128 ? 6<<(flags&7) : 0
  const global=palette(data[10])
  let pos=13+global,frames=0,durationMs=0,delay=0,blocks=0
  let points=track?[]:null,longestFrameMs=0
  while(pos<data.length && ++blocks<=131072) {
    const tag=data[pos++]
    if(tag===0x3b) {
      if(frames<2 || pos!==data.length) return null
      const motion=motionEstimate(points,width,height,frames,longestFrameMs)
      return {width,height,frames,...(durationMs?{durationMs}:{}),...(motion?{motion}:{})}
    }
    if(tag===0x21) {
      const label=data[pos++]
      if(label===0xf9) {
        if(data[pos]!==4 || data[pos+5]!==0) return null
        delay=data.readUInt16LE(pos+2)*10
        if(data[pos+1]&2)points=null // waits for input
      } else if(label===0x01) {
        delay=0 // plain text consumes the preceding graphic control
        points=null
      }
    } else if(tag===0x2c) {
      const x=data.readUInt16LE(pos),y=data.readUInt16LE(pos+2)
      const w=data.readUInt16LE(pos+4),h=data.readUInt16LE(pos+6)
      const local=palette(data[pos+8])
      if(!w || !h || !(local || global) || x+w>width || y+h>height) return null
      if(points) {
        longestFrameMs=Math.max(longestFrameMs,delay)
        if(!delay || frames>=4096)points=null
        else if(frames && w<=width/2 && h<=height/2)points.push({index:frames,x:x+w/2,y:y+h/2})
      }
      pos+=9+local
      const bits=data[pos++]
      if(!(bits>=2 && bits<=8) || !data[pos]) return null
      frames++
      durationMs+=delay
      delay=0
    } else return null
    while(data[pos]) {
      if(++blocks>131072) return null
      pos+=1+data[pos]
    }
    if(data[pos++]!==0) return null
  }
  return null
}

// Other containers get only a signature check, not a decoding or timing claim.
function container(data,format,bytes) {
  const tag=i=>data.toString('latin1',i,i+4)
  switch(format) {
    case 'webp':
    case 'avi':
      return tag(0)==='RIFF' && data.readUInt32LE(4)+8<=bytes && data.readUInt32LE(4)>=12 &&
        tag(8)===(format==='avi'?'AVI ':'WEBP')
    case 'apng':
      return data.readBigUInt64BE(0)===0x89504e470d0a1a0an && tag(12)==='IHDR' && data.includes('acTL')
    case 'mov':
    case 'mp4':
      return (tag(4)==='ftyp' || format==='mov' && ['moov','mdat','wide'].includes(tag(4))) &&
        data.readUInt32BE(0)>=8 && data.readUInt32BE(0)<=bytes
    case 'webm':
    case 'mkv':
      return data.readUInt32BE(0)===0x1a45dfa3 && data.includes(format==='webm'?'webm':'matroska')
  }
}

function unchanged(a,b) {
  return b.isFile() && b.nlink===1n && a.dev===b.dev && a.ino===b.ino &&
    a.size===b.size && a.mtimeNs===b.mtimeNs && a.ctimeNs===b.ctimeNs
}

export async function animationOutput(ctx,name,since,{motion=false}={}) {
  ctx.signal?.throwIfAborted()
  if(typeof name!=='string' || !Number.isSafeInteger(since) || since<0) return null
  const format=extname(name).slice(1).toLowerCase()
  if(!formats.has(format)) return null
  const options={bigint:true}
  try {
    const file=await ctx.input(name)
    const before=await lstat(file,options)
    const bytes=Number(before.size)
    // FAT timestamps can be rounded down to an even second. NTFS and modern
    // Unix filesystems normally retain sub-millisecond precision.
    const slack=before.mtimeNs%2000000000n===0n?1999:1
    if(!before.isFile() || before.nlink!==1n || Number(before.mtimeMs)+slack<since ||
      !Number.isSafeInteger(bytes) || bytes<24 || format==='gif' && bytes>gifLimit) return null
    ctx.signal?.throwIfAborted()
    const handle=await open(file,constants.O_RDONLY | (constants.O_NOFOLLOW||0) | (constants.O_NONBLOCK||0))
    try {
      // Re-check all path segments after opening and compare with the pinned
      // handle, so a replaced parent directory cannot redirect the read.
      if(!unchanged(before,await handle.stat(options)) ||
        !unchanged(before,await lstat(await ctx.input(name),options))) return null
      const data=Buffer.alloc(format==='gif'?bytes:Math.min(bytes,4096))
      for(let offset=0;offset<data.length;) {
        ctx.signal?.throwIfAborted()
        const {bytesRead}=await handle.read(data,offset,data.length-offset,offset)
        if(!bytesRead) return null
        offset+=bytesRead
      }
      const after=await lstat(await ctx.input(name),options)
      ctx.signal?.throwIfAborted()
      if(!unchanged(before,after)) return null
      const info=format==='gif'?gifInfo(data,motion===true):container(data,format,bytes)?{}:null
      return info && {path:name,bytes,format,...info}
    } finally { await handle.close() }
  } catch { return null }
  finally { ctx.signal?.throwIfAborted() }
}
