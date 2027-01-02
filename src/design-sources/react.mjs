import path from 'node:path'
import { createHash } from 'node:crypto'
import { realpath, readdir } from 'node:fs/promises'
import { paths, readSmall } from '../paths.mjs'
import { check } from '../validate.mjs'
import { buildSite } from '../site-build.mjs'
import { withPinnedSiteDependencies } from '../site-dependencies.mjs'
import { sources } from '../../public/design-sources-lib.mjs'
import { licenses } from '../../public/design-sources-licenses.mjs'
import { locks, shadcn } from './resources.mjs'

const radix={
  tabs:'<UI.Root defaultValue="one"><UI.List aria-label="Sections"><UI.Trigger value="one">Overview</UI.Trigger><UI.Trigger value="two">Details</UI.Trigger></UI.List><UI.Content value="one">First panel</UI.Content><UI.Content value="two">Second panel</UI.Content></UI.Root>',
  dialog:'<UI.Root><UI.Trigger>Open dialog</UI.Trigger><UI.Portal><UI.Overlay className="veil"/><UI.Content className="modal"><UI.Title>Details</UI.Title><UI.Description>Press Escape to close.</UI.Description><UI.Close>Close</UI.Close></UI.Content></UI.Portal></UI.Root>',
  'dropdown-menu':'<UI.Root><UI.Trigger>Options</UI.Trigger><UI.Portal><UI.Content sideOffset={8}><UI.Item onSelect={()=>setValue("List")}>List</UI.Item><UI.Item onSelect={()=>setValue("Grid")}>Grid</UI.Item></UI.Content></UI.Portal><output>{value}</output></UI.Root>'
}
const component={
  input:'<UI.Input aria-label="Name" placeholder="Name"/>',
  textarea:'<UI.Textarea aria-label="Message" placeholder="Message"/>',
  card:'<UI.Card><UI.CardHeader><UI.CardTitle>Studio</UI.CardTitle></UI.CardHeader><UI.CardContent>Made to measure</UI.CardContent></UI.Card>',
  table:'<UI.Table><caption>Availability</caption><UI.TableHeader><UI.TableRow><UI.TableHead>Day</UI.TableHead><UI.TableHead>Hours</UI.TableHead></UI.TableRow></UI.TableHeader><UI.TableBody><UI.TableRow><UI.TableCell>Monday</UI.TableCell><UI.TableCell>10–18</UI.TableCell></UI.TableRow></UI.TableBody></UI.Table>',
  skeleton:'<UI.Skeleton role="status" aria-label="Loading"/>'
}
const motion={
  transition:'<motion.section initial={quiet?false:{opacity:0,y:24}} animate={{opacity:1,y:0}} transition={{duration:.55}}>Welcome</motion.section>',
  gesture:'<motion.button whileHover={quiet?{}:{scale:1.07}} whileTap={quiet?{}:{scale:.96}} onClick={()=>setValue("Selected")}>{value||"Select"}</motion.button>',
  state:'<motion.button aria-pressed={!!value} onClick={()=>setValue(value?"":"On")} animate={{backgroundColor:value?"#2563eb":"#303244"}} transition={{duration:quiet?0:.22}}>{value||"Off"}</motion.button>'
}
const demos={
  BlurText:'<Effect text="Hello World"/>',RotatingText:'<Effect texts={["Explore","Discover","Create"]}/>',
  ShinyText:'<Effect text="Hello World"/>',EchoText:'<Effect text="Echo"/>',DecryptedText:'<Effect text="Hello World"/>',
  TrueFocus:'<Effect sentence="Hello World"/>',SplitFlapText:'<Effect words={["HELLO","WORLD"]}/>',
  ClickSpark:'<Effect><button>Click</button></Effect>',Magnet:'<Effect><button>Move closer</button></Effect>',
  TextCursor:'<Effect text="Hello"/>',LatticeLoader:'<Effect/>',Aurora:'<Effect/>',DotGrid:'<Effect/>'
}
const css='*{box-sizing:border-box}body{margin:0;background:#101117;color:#f7f7ff;font:500 18px/1.5 system-ui}#root{min-height:100svh;display:grid;place-items:center;padding:1rem}main{max-width:100%;text-align:center}.effect{position:relative;width:min(100%,48rem);height:60svh;display:grid;place-items:center;font-size:clamp(20px,5vw,52px)}button,input,textarea,[role=menuitem],[data-slot=card]{padding:.9rem 1.2rem;background:#232536;border:1px solid #444865;border-radius:12px;color:inherit;font:inherit}button,[role=menuitem]{cursor:pointer}button:focus-visible,[data-highlighted],input:focus,textarea:focus{outline:3px solid #aebeff}button[data-state=active]{background:#3548c0}[role=tabpanel],output{display:block;padding:1rem}.veil{position:fixed;inset:0;background:#000b}.modal{position:fixed;inset:50% auto auto 50%;transform:translate(-50%,-50%);background:#191b29;padding:1rem 2rem;border-radius:16px}[data-slot=card-title]{font-size:2rem}[data-slot=skeleton]{width:14rem;height:3rem;border-radius:1rem;background:#34384c}th,td{padding:1rem;border-bottom:1px solid #444865}@media(prefers-reduced-motion:reduce){*,*::after,*::before{transition-duration:0s!important;animation:none!important}}'

export async function fetchBit(item,signal) {
  check(item.digest && item.files?.length,'Для компонента доступна только официальная ссылка.')
  const {repo,rev}=sources.reactbits
  const response=await fetch('https://raw.githubusercontent.com/'+repo+'/'+rev+'/'+item.file,{
    redirect:'error',credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])
  })
  check(response.ok && response.body,'GitHub не вернул компонент React Bits.')
  const chunks=[]
  let total=0
  for await (const chunk of response.body) {
    total+=chunk.length
    check(total<=512*1024,'Компонент React Bits слишком велик.')
    chunks.push(chunk)
  }
  const bytes=Buffer.concat(chunks)
  check(createHash('sha256').update(bytes).digest('hex')===item.digest,'Контрольная сумма React Bits не совпала.')
  const data=JSON.parse(bytes.toString('utf8'))
  check(data.files.length===item.files.length,'Изменился состав компонента.')
  return data.files.map(({path:file,content},index)=>{
    check(file===item.files[index] && typeof content==='string','Некорректный файл React Bits.')
    return [path.posix.basename(file),content]
  })
}

export async function reactFiles(id,item,signal) {
  const sources=new Map()
  const key=item.name
  let imports,body,hook=''
  if (id==='radix') {
    imports='import * as UI from "@radix-ui/react-'+key+'"'
    body=radix[key]
  } else if (id==='motion') {
    imports='import { motion, useReducedMotion } from "motion/react"'
    hook='const quiet=useReducedMotion()'
    body=motion[key]
  } else if (id==='shadcn') {
    sources.set(key+'.tsx',shadcn[key])
    imports='import * as UI from "./'+key+'.tsx"'
    body=component[key]
  } else {
    check(id==='reactbits','Неверный источник.')
    for (const [file,code] of await fetchBit(item,signal)) sources.set(file,code)
    imports='import Effect from "./'+key+'.jsx"'
    hook='const [quiet,setQuiet]=React.useState(()=>matchMedia("(prefers-reduced-motion: reduce)").matches)\n'+
      '  React.useEffect(()=>{const q=matchMedia("(prefers-reduced-motion: reduce)"); const change=()=>setQuiet(q.matches); q.addEventListener("change",change);return ()=>q.removeEventListener("change",change)},[])'
    body='{quiet?<strong>'+key+'</strong>:'+ (demos[key]||'<Effect>Hello World</Effect>')+'}'
  }
  sources.set('demo.css',css)
  sources.set('main.jsx',[
    'import React from "react"','import { createRoot } from "react-dom/client"','import "./demo.css"',imports,
    'function Demo(){','  const [value,setValue]=React.useState("")','  '+hook,
    '  return <main'+(id==='reactbits'?' className="effect"':'')+'>'+body+'</main>','}',
    'createRoot(document.getElementById("root")).render(<Demo/>)',''
  ].join('\n'))
  sources.set('index.html','<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+key+'</title></head><body><div id="root"></div><script type="module" src="./main.jsx"></script></body></html>')
  return sources
}

async function dependencyNotices(ctx,lock) {
  const notices=[]
  for (const [name,entry] of Object.entries(lock.packages)) {
    if (!name) continue
    const dir=await ctx.folder(name)
    const docs=(await readdir(dir)).filter(n=>/^(?:license|licence|notice|copyright)(?:\.[\w.-]+)?$/i.test(n))
    const meta=JSON.parse(await readSmall(await ctx.input(name+'/package.json'),512*1024))
    check(meta.version===entry.version && meta.license===entry.license,'У пакета изменилась лицензия или версия: '+name)
    const author=typeof meta.author==='string'?meta.author:meta.author?.name
    const repo=typeof meta.repository==='string'?meta.repository:meta.repository?.url
    notices.push([meta.name+'@'+entry.version,entry.license,author,repo,entry.resolved,entry.integrity].filter(Boolean).join('\n'))
    if (!docs.length) {
      // Some Radix packages only declare MIT and point to the monorepo.
      check(meta.name.startsWith('@radix-ui/') && meta.license==='MIT' && repo==='git+https://github.com/radix-ui/primitives.git',
        'В npm-пакете нет уведомления об авторстве: '+name)
      notices.push('radix-ui/primitives LICENSE\n'+licenses.radix)
    }
    for (const doc of docs) {
      const file=name+'/'+doc
      notices.push(file+'\n'+(await readSmall(await ctx.input(file),128*1024)).toString('utf8'))
    }
  }
  return notices.join('\n')
}

export async function compileReact(id,item,ctx) {
  const sources=await reactFiles(id,item,ctx.signal)
  return compileReactSources(sources,locks[item.group],ctx)
}

// Callers provide only approved, in-memory sources and a built-in lock.
export async function compileReactSources(sources,lock,{signal,assertSiteAccess,compactBundle=false}) {
  const files=new Map(sources)
  files.set('package.json',JSON.stringify({name:lock.name,private:true,dependencies:lock.packages[''].dependencies},null,2))
  files.set('package-lock.json',JSON.stringify(lock,null,2))
  assertSiteAccess()
  return withPinnedSiteDependencies(lock,signal,async temp=>{
    const root=await realpath(temp)
    const local={...paths(root),root,signal,compactBundle,authorizeInstall:assertSiteAccess}
    let notices=await dependencyNotices(local,lock)
    local.onBuildInputs=files=>{notices+='\n\nBuild inputs\n'+files.join('\n')+'\n'}
    assertSiteAccess()
    const output=await buildSite(local,'index.html',sources)
    check(output?.get('__fc_app.js')?.length,'Сборка React не создала файл приложения.')
    // A real, portable build. No project .npmrc, scripts, existing modules or network in the demo.
    const js=output.get('__fc_app.js').toString('utf8').replace(/<\/script/gi,'<\\/script')
    const css=(output.get('__fc_app.css')||'').toString().replace(/<\/style/gi,'<\\/style')
    const csp='default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:; base-uri \'none\'; form-action \'none\''
    files.set('preview.html',sources.get('index.html').replace('<head>','<head><meta http-equiv="Content-Security-Policy" content="'+csp+'">')
      .replace('</head>',()=>'<style>'+css+'</style></head>')
      .replace('<script type="module" src="./main.jsx"></script>',()=>'<script type="module">'+js+'</script>'))
    return {files,notices}
  })
}
