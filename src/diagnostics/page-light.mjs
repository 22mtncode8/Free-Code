// Called in Chrome's isolated world after all passive measurements. The
// disposable page has no external or project access. No pixel values,
// captions, user events or screen captures leave this check.
export async function probeCanvasLight() {
  const sliders=document.querySelectorAll('input[type="range"]')
  const canvases=document.querySelectorAll('canvas')
  if(sliders.length!==1 || canvases.length!==1 || document.querySelector(':modal,[aria-modal="true"]'))return
  const slider=sliders[0],art=canvases[0]
  const visible=el=>el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && el.offsetWidth && el.offsetHeight
  const caption=[slider.getAttribute('aria-label'),...[...slider.labels].map(el=>el.textContent)].join(' ')
  if(!/яркост|свечени|интенсивност|свет|\b(?:brightness|glow|intensity|light)\b/iu.test(caption) ||
      slider.form || slider.matches(':disabled,[readonly]') || slider.closest('a,form,dialog,[hidden],[inert],[aria-disabled="true"]') ||
      !visible(slider) || !visible(art) || art.width<96 || art.height<96 || art.width*art.height>8_500_000)return
  const box=slider.getBoundingClientRect()
  if(!slider.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2)))return
  const low=Number(slider.min||0),high=Number(slider.max||100)
  if(!Number.isFinite(low) || !Number.isFinite(high) || high<=low)return
  const view=new OffscreenCanvas(192,128)
  const ctx=view.getContext('2d',{willReadFrequently:true})
  const url=location.href
  const start=slider.value
  const change=value=>{
    slider.value=value
    slider.dispatchEvent(new Event('input',{bubbles:true}))
  }
  const sample=()=>{
    if(location.href!==url || !slider.isConnected || !art.isConnected || !visible(art))return
    const style=getComputedStyle(art)
    if(style.opacity!=='1' || style.filter!=='none' || style.mixBlendMode!=='normal')return
    ctx.clearRect(0,0,view.width,view.height)
    // clearRect leaves the canvas bitmap transparent. Composite its own
    // solid CSS background only. Never sample other page layers.
    if(style.backgroundImage==='none' && /^rgb\(\d+, \d+, \d+\)$/.test(style.backgroundColor)) {
      ctx.fillStyle=style.backgroundColor
      ctx.fillRect(0,0,view.width,view.height)
    }
    ctx.drawImage(art,0,0,view.width,view.height)
    const pixels=ctx.getImageData(0,0,view.width,view.height).data
    let total=0,bright=0
    for(let i=0;i<pixels.length;i+=4) {
      // A transparent canvas may depend entirely on the CSS behind it.
      if(pixels[i+3]!==255)return
      const value=.2126*pixels[i]+.7152*pixels[i+1]+.0722*pixels[i+2]
      total+=value
      if(value>=110)bright++
    }
    return {mean:total*4/pixels.length,bright}
  }
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  const measure=async value=>{
    change(String(value))
    await wait(240)
    const a=sample()
    await wait(120)
    const b=sample()
    if(!a || !b || !visible(slider) || Math.abs(a.mean-b.mean)>6)return
    return {mean:(a.mean+b.mean)/2,bright:(a.bright+b.bright)/2,value:slider.valueAsNumber}
  }
  try {
    const min=await measure(low)
    if(!min)return
    const max=await measure(high)
    if(!max || !(max.value>min.value))return
    // Tiny shifts in hue or in an animation should not pass as a visibly
    // stronger light. A localized brightening can pass without a large mean.
    return max.mean-min.mean>=1 || max.bright-min.bright>=30
  } catch { return }
  finally { if(location.href===url && slider.isConnected)change(start) }
}
