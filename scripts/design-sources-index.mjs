// Maintenance only. See docs/design-sources.md for the input layout.
// Read pinned objects as data. Never load a package, JSX, SVG script or Markdown as code.
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const root=path.resolve(process.argv[2] || '.local/fc-design-research')
const pinned={
  lucide:['lucide','lucide-icons/lucide','3a60c05e8923a2a8467d197a3d1d8ab0adc75ae1','LICENSE'],
  reactbits:['react-bits','DavidHDev/react-bits','4c1952cc331503abf366deb89df63eaca81f74d3','LICENSE.md'],
  awesome:['awesome-design-md','VoltAgent/awesome-design-md','990a5dcc995de6690a4af28ad65c2cad0b2eb475','LICENSE'],
  shadcn:['ui','shadcn-ui/ui','9e3d25c63d68a5ea920675164d574a1a7b495029','LICENSE.md'],
  motion:['motion','motiondivision/motion','50300ac431f071ce3cc063a16f4712bcbac0e99f','LICENSE.md'],
  radix:['primitives','radix-ui/primitives','c86dc05ec93f24ef1a1475d551124abd7335365a','LICENSE']
}
const repos={},licenses={},trees={}
const hash=(v,algorithm='sha256')=>createHash(algorithm).update(v).digest('hex')
const read=(id,file)=>{
  const data=readFileSync(path.join(root,pinned[id][0]+'-files',file))
  assert.equal(hash(Buffer.concat([Buffer.from('blob '+data.length+'\0'),data]),'sha1'),trees[id].get(file),file)
  return data.toString('utf8')
}
for (const [id,[name,repo,rev,licenseFile]] of Object.entries(pinned)) {
  const tree=execFileSync('git',['--git-dir='+path.join(root,name+'-head'),'ls-tree','-r',rev],{encoding:'utf8',maxBuffer:24*1024**2})
  trees[id]=new Map(tree.trim().split('\n').map(line=>{const [m,file]=line.split('\t');return [file,m.split(' ')[2]]}))
  repos[id]={repo,rev,licenseFile}
  licenses[id]=read(id,licenseFile)
}
const icons={}
for (const file of trees.lucide.keys()) {
  const key=file.match(/^icons\/([a-z0-9-]+)\.svg$/)?.[1]
  if (!key) continue
  const info=JSON.parse(read('lucide','icons/'+key+'.json'))
  const svg=read('lucide',file).replace(/^[\s\S]*?<svg[^>]*>/,'').replace(/<\/svg>\s*$/,'').replace(/\s+/g,' ').trim()
  // Fixed wrapper at runtime. Keep only the geometry subset used in this revision.
  const residue=svg.replace(/<(?:path|line|circle|rect|ellipse|polyline)(?: (?:d|x[12]?|y[12]?|width|height|rx|ry|cx|cy|r|points|fill)="(?:currentColor|none|[MmLlVvHhCcQqSsTtAaZz0-9. ,+-]+)")+ ?\/>/g,'').trim()
  assert.equal(residue,'',file+' '+residue)
  const tags=[...info.tags,...info.categories].filter(t=>/^[a-zA-Z0-9 /+-]{1,48}$/.test(t))
  icons[key]=[svg,[...new Set(tags)].join(' ')]
}
const reviewed=new Set('BlurText RotatingText GlitchText ShinyText GradientText ClickSpark Magnet StarBorder FuzzyText EchoText DecryptedText TrueFocus SplitFlapText TextCursor PixelCard BorderGlow SpecularButton GlareHover DotGrid LatticeLoader Aurora'.split(' '))
const bits=[]
for (const file of trees.reactbits.keys()) {
  const name=file.match(/^public\/r\/([a-zA-Z0-9]+)-JS-CSS\.json$/)?.[1]
  if (!name) continue
  const type=[...trees.reactbits.keys()].find(key=>key.startsWith('src/content/') && key.endsWith('/'+name+'.jsx'))?.split('/')[2]
  assert.ok(['Animations','Backgrounds','Components','Micro','TextAnimations'].includes(type),name)
  if (!reviewed.has(name)) {bits.push([name,type]);continue}
  const text=read('reactbits',file),data=JSON.parse(text)
  assert.ok(data.dependencies.every(d=>d==='motion@^12.23.12'))
  for (const f of data.files) {
    assert.ok([name+'.css',name+'.jsx',name+'/'+name+'.jsx'].includes(f.path))
    assert.doesNotMatch(f.content,/(?:https?:|@import|\burl\s*\(|\/assets|\.glb|\.mp3|\.png|\.jpg|innerHTML|dangerouslySetInnerHTML|fetch\(|localStorage|document\.cookie|location\.)/i)
  }
  bits.push([name,type,hash(text),data.dependencies.length?'motion':'react',data.files.map(f=>f.path)])
}
assert.equal(bits.filter(r=>r[2]).length,reviewed.size)
const references=[]
for (const file of trees.awesome.keys()) {
  const key=file.match(/^design-md\/([a-z0-9.-]+)\/DESIGN\.md$/)?.[1]
  if (!key) continue
  const text=read('awesome',file)
  const colors=[...new Set([...text.matchAll(/#([0-9a-f]{6})\b/ig)].map(m=>m[1].toLowerCase()))]
  const bright=c=>Math.max(...c.match(/../g).map(n=>parseInt(n,16)))
  const contrast=c=>bright(c)-Math.min(...c.match(/../g).map(n=>parseInt(n,16)))
  const palette=[colors.find(c=>contrast(c)>60),colors.find(c=>bright(c)<90),colors.find(c=>bright(c)>230&&contrast(c)<24),...colors]
  const sizes=[...text.matchAll(/(?:fontSize:|font-size:|heading[^.\n]{0,40})\s*(\d{2})px/ig)].map(m=>+m[1]).filter(x=>x>=12&&x<=96)
  const columns=text.match(/\b(12|10|8|6|4|3|2)[- ]columns?\b/i)?.[1]
  const style=/full[- ]bleed|cinematic|photography[- ]first/i.test(text)?'hero':/dashboard|data table|data[- ]dense/i.test(text)?'data':/editorial|serif typography/i.test(text)?'editorial':'grid'
  references.push([key,[...new Set(palette.filter(Boolean))].slice(0,4),sizes.length?Math.max(...sizes):0,Number(columns)||0,style])
}
const shadcn={}
for (const key of ['card','input','textarea','table','skeleton']) {
  const source=read('shadcn','apps/v4/registry/new-york-v4/ui/'+key+'.tsx')
  assert.doesNotMatch(source,/https?:|url\s*\(|@import|<img|<svg/)
  shadcn[key]=source.replace('import { cn } from "cn"','const cn = (...args: unknown[]) => args.filter(Boolean).join(" ")')
}
const locks={}
for (const name of ['react','motion','radix']) {
  const lock=JSON.parse(readFileSync(path.join(root,name+'-lock','package-lock.json'),'utf8'))
  for (const [key,item] of Object.entries(lock.packages)) if (key) {
    assert.match(item.resolved,/^https:\/\/registry\.npmjs\.org\//)
    assert.match(item.integrity,/^sha512-/)
    assert.ok(['MIT','0BSD'].includes(item.license))
  }
  locks[name]=lock
}
mkdirSync('src/design-sources',{recursive:true})
function emit(file,parts) {
  const text='// Generated with scripts/design-sources-index.mjs. See design-sources-licenses.mjs for notices.\n'+
    Object.entries(parts).map(([k,v])=>'export const '+k+'='+JSON.stringify(v)+'\n').join('')
  writeFileSync(file,text)
  console.log(file,Buffer.byteLength(text))
}
emit('public/design-sources-licenses.mjs',{repos,licenses})
emit('public/design-sources-index.mjs',{icons,bits,references})
emit('src/design-sources/resources.mjs',{shadcn,locks})
console.log({icons:Object.keys(icons).length,bits:bits.length,reviewed:reviewed.size,references:references.length})
