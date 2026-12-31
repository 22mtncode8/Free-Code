(() => {
  'use strict'
  const canvas = document.getElementById('waves')
  const ctx = canvas.getContext('2d',{alpha:true})
  if (!ctx) return
  const root = document.documentElement
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const {sin,cos,PI} = Math
  let width, height, ink, light, density, small
  let targetX=0, targetY=0, mouseX=0, mouseY=0
  let frame=0, last=0, elapsed=0, visible=true
  // Fixed scatter keeps stars still across resizes and theme changes.
  let seed = 41
  function random() {
    seed = (seed*16807) % 2147483647
    return seed/2147483647
  }
  const stars = Array.from({length:162},() => [random(),random(),random(),random()*PI*2])
  const color = a => 'rgba('+ink+','+a+')'

  function drawStars(t) {
    ctx.fillStyle = color(1)
    for (const [u,v,size,phase] of stars) {
      const edge = Math.abs(u-.5)*2
      if (edge < (small ? .68 : .36) && v>.18 && v<.64) continue
      const x = u*width + mouseX*size*9 + cos(phase+t*.38)*4
      const y = (.105 + v*.76)*height + mouseY*size*6 + sin(phase+t*.46)*7
      const radius = .28 + size*size*(small ? .66 : .88)
      ctx.globalAlpha = (.22+.19*sin(phase+t*1.1)+.09*size)*Math.min(1,edge+.35)
      ctx.beginPath()
      ctx.arc(x,y,radius,0,PI*2)
      ctx.fill()
      if (size>.975) {
        ctx.fillRect(x-3.5,y-.28,7,.56)
        ctx.fillRect(x-.28,y-3.5,.56,7)
      }
    }
    ctx.globalAlpha = 1
  }

  // Each side is a twisting surface made of continuous curves.
  // Varying the phase across the strands lets the highlights travel along folds.
  function silk(side,t) {
    const right = side===1
    const stretch = Math.min(1,Math.max(0,(width-520)/620))
    const w = width*(.36+.098*stretch)
    const h = Math.min(height,950)
    const bias = right ? .083 : 0
    const phase = t*.34 + (right ? 2.45 : .24)
    const drift = (mouseY*.021+side*mouseX*.013)*h
    const sway = .028*sin(phase*.83) - side*mouseX*.018
    const strength = (light ? .59 : 1)*(.64+.36*stretch)
    ctx.save()
    ctx.translate(right ? width : 0,drift + (small ? 20 : 0))
    if (right) ctx.scale(-1,1)
    // A soft glow at the crossing avoids an abrupt edge on OLED screens.
    const haze = ctx.createRadialGradient(w*.23,h*.46,1,w*.26,h*.46,w*.68)
    haze.addColorStop(0,color(strength*.074))
    haze.addColorStop(.52,color(strength*.026))
    haze.addColorStop(1,color(0))
    ctx.fillStyle = haze
    ctx.fillRect(0,0,w,h)
    const gradient = ctx.createLinearGradient(0,0,w,0)
    gradient.addColorStop(0,color(.73))
    gradient.addColorStop(.24,color(1))
    gradient.addColorStop(.47,color(.62))
    gradient.addColorStop(.7,color(.19))
    gradient.addColorStop(1,color(0))
    ctx.strokeStyle = gradient
    ctx.lineWidth = small ? .7 : .79
    for (let i=0;i<density;i++) {
      const v = i/(density-1)
      const end = cos(PI*v)
      const fold = sin(PI*v+phase*.9)
      const depth = sin(PI*(v+.07))
      const x = .29+.13*v+sway+.025*fold
      const y = .37+.10*v-bias*.44 + .039*cos(phase+v*3.1)
      const start = .26+.28*v+bias+.051*sin(phase+v*3.45)
      const slope = .07+.085*end+.055*fold
      const shine = .46+.54*Math.pow(cos(v*3.65+phase*.48),4)
      ctx.globalAlpha = strength*(.14+.24*shine+.075*depth)
      ctx.beginPath()
      ctx.moveTo(-.09*w,start*h)
      ctx.bezierCurveTo(
        (.055+sway)*w,(.16+.42*v+bias+.07*fold)*h,
        (x-.17)*w,(y-slope)*h,
        x*w,y*h
      )
      ctx.bezierCurveTo(
        (x+.17)*w,(y+slope)*h,
        (.51+.16*v)*w,(.70-.22*v+.042*sin(phase+v*5))*h,
        w,(.59+.14*v+.045*cos(phase))*h
      )
      ctx.stroke()
    }
    const under = Math.ceil(density*.53)
    for (let i=0;i<under;i++) {
      const v = i/under
      const twist = sin(phase*.88+v*2.8)
      ctx.globalAlpha = strength*(.045+.15*(1-v))
      ctx.beginPath()
      ctx.moveTo(-.1*w,(.51+.23*v-bias)*h)
      ctx.bezierCurveTo(
        .23*w,(.52+.08*v+.07*twist)*h,
        (.22+v*.22)*w,(.13+.44*v+.048*cos(phase))*h,
        .93*w,(.74-.15*v)*h
      )
      ctx.stroke()
    }
    ctx.restore()
  }

  function draw() {
    ctx.clearRect(0,0,width,height)
    drawStars(elapsed)
    silk(-1,elapsed)
    silk(1,elapsed)
  }

  function run(now) {
    frame = 0
    if (!visible || reduced.matches || document.hidden) return
    const dt = now-last
    if (dt>=1000/36) {
      last=now
      elapsed+=Math.min(.06,dt/1000)
      mouseX+=(targetX-mouseX)*.074
      mouseY+=(targetY-mouseY)*.074
      draw()
    }
    frame = requestAnimationFrame(run)
  }
  function resume() {
    if (frame) cancelAnimationFrame(frame)
    if (reduced.matches || document.hidden || !visible) {
      frame=0
      if (reduced.matches) draw()
      return
    }
    last=performance.now()
    frame=requestAnimationFrame(run)
  }
  function resize() {
    width=canvas.clientWidth
    height=canvas.clientHeight
    const ratio = Math.min(window.devicePixelRatio || 1,1.75)
    canvas.width = Math.round(width*ratio)
    canvas.height = Math.round(height*ratio)
    ctx.setTransform(ratio,0,0,ratio,0,0)
    small=width<640
    density=small ? 45 : Math.min(112,Math.max(72,Math.round(width*.067)))
    draw()
  }
  function palette() {
    light=root.dataset.theme==='light'
    ink=light?'50,53,66':'228,230,242'
    if (width) draw()
  }
  palette()
  resize()
  resume()
  new ResizeObserver(resize).observe(canvas)
  new MutationObserver(palette).observe(root,{attributes:true,attributeFilter:['data-theme']})
  new IntersectionObserver(([entry])=>{ visible=entry.isIntersecting;resume() }).observe(canvas)
  document.addEventListener('visibilitychange',resume)
  reduced.addEventListener('change',resume)
  document.addEventListener('pointermove',event => {
    if (reduced.matches || !visible || event.pointerType==='touch') return
    targetX = event.clientX/width*2-1
    targetY = event.clientY/height*2-1
  },{passive:true})
  document.addEventListener('pointerleave',()=>{ targetX=0;targetY=0 })
})()
