// Only the new single-page React scaffolding opts in. Keep generated JSX intact.
export function artworkScript(source) {
  if (!/<svg\b/.test(source) || !/\boverflow\s*[:=]\s*['"]?visible\b/i.test(source) ||
      /<(?:svg|g|path|circle|rect|line|polygon|polyline|ellipse)\b[^>]*\bon[A-Z]\w*\s*=/.test(source)) return ''
  return '<script>('+fitIllustrations.toString()+')()</script>'
}

// Runs in the standalone page. Ignore ambiguous cases rather than clipping
// artwork or changing deliberately overlapping and interactive compositions.
function fitIllustrations() {
  const root=document.getElementById('root')
  if(!root || !window.SVGGeometryElement || !root.getAnimations)return
  const interactive='button,a,input,select,[tabindex],[contenteditable],[role]:not([role="img"]),[data-allow-overlap]'
  const painted=color=>color!=='none' && !/^rgba\(.*,\s*0\)$/.test(color)
  // Clip a solid line's centre segment to the open text rectangle. Horizontal
  // and vertical lines have no bounding area, and a thin stroke can pass
  // entirely between sampled points even after its parent rotates it.
  function lineCrosses(line,view,text) {
    const a=new DOMPoint(line.x1.baseVal.value,line.y1.baseVal.value).matrixTransform(view)
    const b=new DOMPoint(line.x2.baseVal.value,line.y2.baseVal.value).matrixTransform(view)
    if(a.x===b.x && a.y===b.y)return false
    let start=0,end=1
    for(const [x,delta,low,high] of [[a.x,b.x-a.x,text.left,text.right],[a.y,b.y-a.y,text.top,text.bottom]]) {
      if(!delta) {
        if(!(low<x && x<high))return false
        continue
      }
      const u=(low-x)/delta,v=(high-x)/delta
      start=Math.max(start,Math.min(u,v))
      end=Math.min(end,Math.max(u,v))
    }
    return start<end
  }
  function crosses(shape,text) {
    const style=getComputedStyle(shape),view=shape.getScreenCTM()
    if(!view || style.display==='none' || style.visibility!=='visible' || !Number(style.opacity))return false
    const fill=painted(style.fill) && Number(style.fillOpacity)
    const stroke=painted(style.stroke) && Number(style.strokeOpacity) && parseFloat(style.strokeWidth)>0
    if(shape.localName==='line')return stroke && style.strokeDasharray==='none' && lineCrosses(shape,view,text)
    if(!fill && !stroke)return false
    const box=shape.getBoundingClientRect()
    const left=Math.max(text.left,box.left),right=Math.min(text.right,box.right)
    const top=Math.max(text.top,box.top),bottom=Math.min(text.bottom,box.bottom)
    if(right-left<2 || bottom-top<2)return false
    const matrix=view.inverse()
    // Sample within the actual text line, not the width of the whole heading.
    // The local inverse includes nested SVG translations, rotations and scale.
    for(let i=0;i<12;i++)for(let j=0;j<4;j++) {
      const point=new DOMPoint(left+(i+.5)*(right-left)/12,top+(j+.5)*(bottom-top)/4).matrixTransform(matrix)
      if((fill && shape.isPointInFill(point)) || (stroke && shape.isPointInStroke(point)))return true
    }
    return false
  }
  function fit(svg) {
    const label=svg.nextElementSibling
    if(!label?.matches('h1,h2,h3,h4,h5,h6,figcaption') || label.childElementCount || !label.textContent.trim() ||
      svg.ownerSVGElement || svg.closest(interactive) || svg.querySelector(interactive) || svg.getAnimations({subtree:true}).length)return
    const style=getComputedStyle(svg),caption=getComputedStyle(label)
    if(style.overflow!=='visible' || style.position!=='static' || caption.position!=='static' ||
      style.transform!=='none' || caption.transform!=='none' || caption.visibility!=='visible' ||
      !Number(caption.opacity) || parseFloat(caption.marginTop)<0 || parseFloat(style.marginBottom)<0)return
    const frame=svg.getBoundingClientRect(),box=svg.viewBox.baseVal
    if(Math.min(frame.width,frame.height)<60 || !(box.width>0 && box.height>0))return
    const range=document.createRange()
    range.selectNodeContents(label)
    const lines=range.getClientRects()
    if(!lines.length || lines.length>3 || lines[0].top<frame.bottom)return
    const shapes=svg.querySelectorAll('*')
    if(shapes.length>32)return
    // Most cards already fit. Avoid per-path hit testing on each keystroke.
    const art=svg.getBBox(),view=svg.getScreenCTM()
    if(!view || view.b || view.c || view.d<=0 || (art.y+art.height)*view.d+view.f<=lines[0].top)return
    for(const node of [svg,...shapes]) {
      const css=getComputedStyle(node)
      if(!node.matches('svg,g,path,line,circle,ellipse,rect,polygon,polyline,title,desc') ||
        node.onclick || css.cursor==='pointer' || css.animationName!=='none' || !Number(css.opacity) ||
        css.transitionDuration!=='0s' || css.clipPath!=='none' || css.maskImage!=='none' || css.filter!=='none')return
    }
    if(![...shapes].some(node=>node instanceof SVGGeometryElement && [...lines].some(line=>crosses(node,line))))return
    const scale=Math.max(1,1.08*art.width/box.width,1.08*art.height/box.height)
    const w=box.width*scale,h=box.height*scale
    svg.setAttribute('viewBox',[art.x+(art.width-w)/2,art.y+(art.height-h)/2,w,h].join(' '))
  }
  let scheduled=false
  // React inserts and replaces cards after boot and filter changes. Batch at
  // most once per frame. Our adjustment never causes another child mutation.
  new MutationObserver(()=>{
    if(scheduled)return
    scheduled=true
    requestAnimationFrame(()=>{
      scheduled=false
      const drawings=root.getElementsByTagName('svg')
      for(let i=0;i<Math.min(drawings.length,40);i++)fit(drawings[i])
    })
  }).observe(root,{childList:true,subtree:true})
}
