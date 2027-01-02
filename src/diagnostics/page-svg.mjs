// Runs in the isolated browser world. Sample one significant in-flow vector,
// never a screenshot, external resource, decorative background or icon.
// Only two numbers leave the page. Uncertain / animated scenes are skipped.
export async function inspectSvg(){
  const allowed=/^(?:svg|g|rect|circle|ellipse|path|polygon|defs|filter|feTurbulence|feColorMatrix|feDiffuseLighting|feDistantLight|feBlend|feComposite|title|desc)$/
  const paint=['fill','stroke','stroke-width','fill-opacity','stroke-opacity','opacity','visibility','display']
  for(const svg of [...document.querySelectorAll('svg')].slice(0,40)){
    if(!svg.closest('main,article,figure,section,[role=img]') || svg.closest('nav,aside,button,a,header,footer'))continue
    const box=svg.getBoundingClientRect(), view=svg.viewBox?.baseVal
    if(!view || view.width<=0 || view.height<=0 || Math.min(box.width,box.height)<140 ||
      box.top>=innerHeight || box.bottom<=0 || svg.childElementCount>100)continue
    let background=false, paper
    for(let el=svg;el;el=el.parentElement){
      const style=getComputedStyle(el)
      if(['fixed','absolute'].includes(style.position) || +style.zIndex<0 ||
        /(?:^|[\s_-])(?:decor\w*|background|bg|icon|logo|pattern|ornament|divider)(?:$|[\s_-])/i.test(el.id+' '+el.getAttribute('class'))){
        background=true
        break
      }
      if(el!==svg && !paper && style.backgroundColor.startsWith('rgb('))paper=style.backgroundColor
    }
    const nodes=[svg,...svg.querySelectorAll('*')]
    if(background || nodes.length>120 || svg.outerHTML.length>45000 || svg.getAnimations({subtree:true}).length ||
      nodes.some(el=>!allowed.test(el.localName) || el!==svg && el.localName==='svg'))continue
    const shapes=nodes.filter(el=>{
      if(!['path','polygon','ellipse','circle'].includes(el.localName) || getComputedStyle(el).fill==='none')return false
      const r=el.getBBox()
      return r.width*r.height>view.width*view.height*.035
    })
    if(shapes.length<2)continue
    const copy=svg.cloneNode(true), copies=[copy,...copy.querySelectorAll('*')]
    for(const [i,el] of copies.entries()){
      for(const name of el.getAttributeNames()){
        if(!/^(?:viewBox|id|d|points|x|y|cx|cy|rx|ry|r|width|height|filter|transform|baseFrequency|type|numOctaves|stitchTiles|lighting-color|surfaceScale|in|in2|result|azimuth|elevation|values|mode|operator)$/.test(name))el.removeAttribute(name)
      }
      if(el.hasAttribute('filter') && !/^url\(#[\w-]+\)$/.test(el.getAttribute('filter')))return {}
      const style=getComputedStyle(nodes[i])
      for(const key of paint){
        const value=style.getPropertyValue(key)
        if(value.includes('url('))return {}
        if(value)el.setAttribute(key,value)
      }
    }
    const width=160, height=Math.round(width*view.height/view.width)
    if(height<48 || height>280)return {}
    const canvas=document.createElement('canvas')
    canvas.width=width
    canvas.height=height
    const ctx=canvas.getContext('2d')
    copy.setAttribute('width',width)
    copy.setAttribute('height',height)
    const img=new Image()
    img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(copy))
    await img.decode()
    ctx.fillStyle=paper||'white'
    ctx.fillRect(0,0,width,height)
    ctx.drawImage(img,0,0)
    // Ignore hairlines at filter boundaries. A uniform paper tone is
    // different from an illustration, even if it contrasts with the page.
    const {data}=ctx.getImageData(8,5,width-16,height-10)
    const channels=[0,1,2].map(c=>data.filter((_,i)=>i%4===c).sort()[data.length>>3])
    let ink=0
    for(let i=0;i<data.length;i+=4){
      if(channels.some((median,c)=>Math.abs(data[i+c]-median)>32))ink++
    }
    const svgInk=Math.round(4000*ink/data.length)
    return {svgInk,blankSvg:Number(svgInk<=3)}
  }
  return {}
}
