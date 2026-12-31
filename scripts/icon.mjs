// Optional developer command, using the same installed Chrome and Playwright as the UI tests.
// The app ships with the compiled ICO. No browser automation is needed at runtime.
import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'

const { chromium }=createRequire(import.meta.url)('playwright')
const mark=await readFile(new URL('../public/mark.svg',import.meta.url),'utf8')
const sizes=[16,20,24,28,30,32,36,40,44,48,56,60,64,72,80,96,128,256]
const browser=await chromium.launch({channel:'chrome',headless:true})
let frames
try {
  const page=await browser.newPage()
  frames=await page.evaluate(({mark,sizes})=>{
    const source=new DOMParser().parseFromString(mark,'image/svg+xml')
    const portrait=new Path2D(source.getElementById('portrait').getAttribute('d'))
    const code=new Path2D(source.getElementById('code').getAttribute('d'))
    const view=source.documentElement.viewBox.baseVal.width
    const canvas=document.createElement('canvas')
    const ctx=canvas.getContext('2d',{willReadFrequently:true})
    return sizes.map(size=>{
      // Render every frame directly from paths. Give the otherwise subpixel
      // white strokes a little more weight at small taskbar and caption sizes.
      const sample=size<64 ? 12 : 4
      const inset=size<=32 ? 1 : Math.round(size*.078)
      const scale=(size-2*inset)/view
      canvas.width=canvas.height=size*sample
      ctx.scale(sample,sample)
      ctx.fillStyle='#080808'
      ctx.beginPath()
      ctx.roundRect(0,0,size,size,size*.2)
      ctx.fill()
      if (size>=48) {
        ctx.lineWidth=Math.max(.65,size/120)
        ctx.strokeStyle='#666'
        ctx.stroke()
      }
      if (size<=32) {
        // At caption sizes the fine hair and lace of the master drawing fuse.
        // Hint its silhouette, bangs and pendant on pixel centres instead.
        const c=size/2
        const snap=q=>Math.floor(size*q)+.5
        const head=snap(.32), jaw=snap(.57),chin=snap(.64), fringe=snap(.37)
        const shoulder=snap(.75),edge=snap(.099),bow=snap(.245), bottom=size-1.5
        ctx.save()
        ctx.lineJoin='round'
        ctx.lineCap='round'
        ctx.fillStyle=ctx.strokeStyle='#fff'
        ctx.lineWidth=size===16 ? .78 : size>=28 ? 1.05 : .9
        for(let side=0;side<2;side++){
          ctx.beginPath()
          ctx.moveTo(c,1.5)
          ctx.bezierCurveTo(head,1.5,head,fringe-2,head,fringe)
          ctx.lineTo(head,jaw-1)
          ctx.quadraticCurveTo(head+.35,chin-.7,c,chin)
          ctx.moveTo(c,fringe)
          const teeth=size>=28 ? 2 : 1
          const gap=(c-head)/teeth
          for (let n=0;n<teeth;n++) {
            const x=c-gap*(n+.5)
            ctx.lineTo(x+(size>=28 ? .98 : .7),fringe)
            ctx.lineTo(x,fringe-size*(size>=28 ? .15 : .095))
            ctx.lineTo(x-(size>=28 ? .98 : .7),fringe)
          }
          ctx.lineTo(head,fringe)
          ctx.moveTo(head+1,snap(.17))
          ctx.bezierCurveTo(edge,0,edge-1,size*.38,bow,chin)
          ctx.quadraticCurveTo(edge+1,fringe,bow,fringe-1)
          ctx.moveTo(bow,snap(.084))
          ctx.lineTo(bow+1,snap(.17))
          ctx.lineTo(bow-1,snap(.14))
          ctx.moveTo(head,fringe)
          ctx.lineTo(bow,shoulder)
          ctx.lineTo(head,bottom-1.25)
          ctx.moveTo(c,bottom)
          ctx.lineTo(edge,bottom)
          ctx.quadraticCurveTo(edge,shoulder,bow,shoulder)
          ctx.lineTo(head+1.4,shoulder)
          ctx.lineTo(head+1.4,chin)
          if (size>=20) {
            const y=snap(.79)
            ctx.moveTo(c-1,y-1)
            ctx.lineTo(c-(size>=28?2.75:2),y)
            ctx.lineTo(c-1,y+1)
          }
          ctx.stroke()
          ctx.translate(size,0)
          ctx.scale(-1,1)
        }
        ctx.restore()
      } else {
        ctx.translate(inset,inset)
        ctx.scale(scale,scale)
        ctx.lineJoin='round'
        ctx.strokeStyle=ctx.fillStyle='#fff'
        ctx.fill(portrait,'evenodd')
        if (size<=64) {
          ctx.lineWidth=.17/scale
          ctx.stroke(portrait)
        }
        ctx.fill(code)
      }
      const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data
      const frame=ctx.createImageData(size,size)
      for (let y=0;y<size;y++) for (let x=0;x<size;x++) {
        const pos=(y*size+x)*4
        let luminance=0,alpha=0
        for (let dy=0;dy<sample;dy++) for (let dx=0;dx<sample;dx++) {
          const i=4*((y*sample+dy)*canvas.width+x*sample+dx)
          luminance+=pixels[i]
          alpha+=pixels[i+3]
        }
        let value=luminance/(sample*sample)
        if (size<=48) value=(value-110)*(size<=28?1.85:1.45)+110
        frame.data[pos]=frame.data[pos+1]=frame.data[pos+2]=value
        frame.data[pos+3]=alpha/(sample*sample)
      }
      canvas.width=canvas.height=size
      ctx.putImageData(frame,0,0)
      return canvas.toDataURL('image/png').split(',')[1]
    })
  },{mark,sizes})
} finally { await browser.close() }

const header=Buffer.alloc(6+16*sizes.length)
header.writeUInt16LE(1,2)
header.writeUInt16LE(sizes.length,4)
let offset=header.length
const images=frames.map((data,i)=>{
  const png=Buffer.from(data,'base64')
  const start=6+i*16
  header[start]=header[start+1]=sizes[i]%256
  header.writeUInt16LE(1,start+4)
  header.writeUInt16LE(32,start+6)
  header.writeUInt32LE(png.length,start+8)
  header.writeUInt32LE(offset,start+12)
  offset+=png.length
  return png
})
await writeFile(new URL('../public/app.ico',import.meta.url),Buffer.concat([header,...images]))
console.log('public/app.ico · '+sizes.join(', ')+' px')
