import { htmlTags } from '../plugins/quality.mjs'

// Test small numerical corrections before requesting a new CSS generation.
// Edit tokens in the author's own stylesheet, or constrain a single unsized
// photo if Chrome reports that exact image extending past the viewport.
const ignore=/\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|url\([^)]*\)/gi
const solid=/^#[\da-f]{6}$/i
export const fixedHeight=/без (?:вертикальн\p{L}* )?(?:прокрутки|скролла)|один экран|фиксированн\p{L}* высот|\b(?:100[dsl]?vh|fixed[- ]height|(?:one|single)[- ]screen|(?:no|without)[- ](?:vertical )?scroll(?:ing)?)\b/iu

function tones(widths) {
  const backgrounds=new Map()
  for (const row of widths) {
    if (!row.lowContrast || !Array.isArray(row.contrastPairs)) continue
    for (const pair of row.contrastPairs.slice(0,5)) {
      if (!solid.test(pair?.foreground) || !solid.test(pair?.background)) continue
      const fg=pair.foreground.toLowerCase(),bg=pair.background.toLowerCase()
      if (fg==='#ffffff' || fg==='#000000') continue
      const other=backgrounds.get(fg)
      backgrounds.set(fg,other===undefined || other===bg?bg:null)
    }
  }
  return backgrounds
}

// Mix one part black or white into two parts of the existing color.
// Only try a single, nearly white or black backdrop. Chrome verifies the
// result on every measured width, including other uses of the same swatch.
function mix(color,background) {
  if (!background) return
  const surface=Buffer.from(background.slice(1),'hex')
  const min=Math.min(...surface),max=Math.max(...surface)
  if (max-min>20 || min<224 && max>31) return
  const target=min>=224?0:255
  const channels=Buffer.from(color.slice(1),'hex')
  return '#'+channels.map(n=>Math.round((2*n+target)/3)).toString('hex')
}

function loosePhoto(content,over,task) {
  if (!over.length || fixedHeight.test(task) ||
      /\d+\s*(?:px|пиксел|vw|vh|%)|не меняй (?:размер|ширин)|фиксированн|без медиа|\b(?:fixed width|no media|without media|do not resize|keep the size)\b/iu.test(task)) return false
  if (!over.every(row=>row.width<512 && row.visibleImages===1 && row.overflowHints?.length===1 &&
      row.overflowHints[0]?.tag==='img' && row.overflowHints[0].width===512)) return false
  let photo
  for (const {name,attributes,closing} of htmlTags(content)) {
    if (closing || name!=='img') continue
    if (photo || !attributes?.src?.startsWith('data:image/jpeg;base64,') ||
        ['srcset','width','height','style'].some(key=>key in attributes)) return false
    photo=true
  }
  return photo
}

export function measuredStyleCandidate(content,styles,widths,task,contrast) {
  const changes=[],grids=[]
  const over=widths.filter(w=>w.overflow>0)
  if (loosePhoto(content,over,task)) {
    const last=styles.at(-1),end=last.index+last[0].lastIndexOf('<')
    // Lowest specificity so the author's explicit sizing still wins.
    changes.push([end,end,'\n@media (max-width:544px){:where(img){max-width:min(100%,calc(100vw - 2rem));height:auto}}'])
  }
  const grid=over.length>=2 && over.every(row=>row.overflow===over[0].overflow) && !/\d\s*%/.test(task)
  const vertical=widths.some(w=>w.topClip || w.textOverlap) && !fixedHeight.test(task)
  const colors=contrast?tones(widths):new Map()
  if (!changes.length && !grid && !vertical && !colors.size) return
  let hasGap=false
  for (const style of styles) {
    const start=style.index+style[0].indexOf('>')+1
    const raw=style[1]
    if (content.slice(start,start+raw.length)!==raw) continue
    const css=raw.replace(ignore,value=>' '.repeat(value.length))
    if (colors.size) {
      // Only a literal foreground declaration. A shadow, background,
      // border, string or embedded illustration may use the very same hex.
      for (const match of css.matchAll(/[;{]\s*color\s*:\s*(#[\da-f]{6})(?=\s*(?:!important\s*)?[;}])/gid)) {
        const value=mix(match[1],colors.get(match[1].toLowerCase()))
        if (value) changes.push([start+match.indices[1][0],start+match.indices[1][1],value])
      }
    }
    if (grid) {
      if (/(?:[;{])\s*(?:column-)?gap\s*:\s*[\d.]*[1-9]/i.test(css)) hasGap=true
      for (const match of css.matchAll(/[;{]\s*grid-template-columns\s*:\s*((?:\d+(?:\.\d+)?%\s+){1,6}\d+(?:\.\d+)?%)(?=\s*[;}])/gid)) {
        const [from,to]=match.indices[1]
        const values=match[1].split(/\s+/).map(parseFloat)
        if (values.every(n=>n>0) && Math.abs(values.reduce((a,b)=>a+b,0)-100)<.001 &&
            raw.slice(from,to)===match[1]) grids.push([start+from,start+to,match[1].replaceAll('%','fr')])
      }
    }
    for (const rule of css.matchAll(/(?:^|})\s*(body|:root)\s*\{([^{}]*)\}/gid)) {
      const decl=rule[2],base=start+rule.indices[2][0]
      if (rule[1].toLowerCase()==='body') {
        if (!vertical || !/(?:^|;)\s*display\s*:\s*flex\s*(?:;|$)/i.test(decl) ||
            !/(?:^|;)\s*flex-direction\s*:\s*column\s*(?:;|$)/i.test(decl) ||
            !/(?:^|;)\s*justify-content\s*:\s*center\s*(?:;|$)/i.test(decl) ||
            /(?:^|;)\s*(?:min|max)-height\s*:/i.test(decl)) continue
        const height=/(?:^|;)\s*(height)\s*:\s*100[ds]?vh\s*(?:;|$)/id.exec(decl)
        if (height) changes.push([base+height.indices[1][0],base+height.indices[1][1],'min-height'])
      } else if (colors.size) {
        for (const match of decl.matchAll(/(?:^|;)\s*--[\w-]+\s*:\s*(#[\da-f]{6})(?=\s*(?:;|$))/gid)) {
          const value=mix(match[1],colors.get(match[1].toLowerCase()))
          if (value) changes.push([base+match.indices[1][0],base+match.indices[1][1],value])
        }
      }
    }
  }
  if (hasGap && grids.length===1) changes.push(grids[0])
  if (!changes.length || changes.length>8) return
  for (const [from,to,value] of changes.sort((a,b)=>b[0]-a[0]))
    content=content.slice(0,from)+value+content.slice(to)
  return content
}
