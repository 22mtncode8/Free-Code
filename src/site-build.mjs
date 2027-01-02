import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path, { posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { check } from './validate.mjs'
import { contains, readSmall } from './paths.mjs'
import { siteSources } from './site-sources.mjs'

const exec=promisify(execFile)
export const runtime=fileURLToPath(new URL('../.local/runtime/esbuild-0.28.2.exe',import.meta.url))
export const digest='c7bee37877d0aa6a046e52783fa0a2cf1a9ce5579d68bb3083bda99d4bff18ef'
const js=/\.(?:[cm]?[jt]sx?)$/i
const asset=/\.(?:svg|png|jpe?g|gif|webp|woff2?|ttf|avif|ico)$/i
const tag=/<script\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>\s*<\/script\s*>/gi

// Only compile a snapshot of the editor's approved inputs. Never run npm
// scripts, dev servers, build plugins or an executable found in the project.
export async function buildSite(ctx,entry,snapshot) {
  let sources=snapshot
  if (!sources) {
    try { sources=await siteSources(ctx,entry) }
    catch (error) {
      ctx.signal?.throwIfAborted()
      // Static previews can include compiled or large HTML outside edit limits.
      if (/\.html$/i.test(entry)) return null
      throw error
    }
  }
  const html=js.test(entry)?'<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div></body></html>':sources.get(entry)
  const scripts=[...sources.keys()].filter(name=>js.test(name))
  const base=posix.dirname(entry.replace(/(?:public\/index\.html|src\/(?:main|index)\.[jt]sx?)$/i,'index.html'))
  const compile=scripts.some(name=>/\.(?:jsx|tsx|ts|mts)$/i.test(name) ||
    /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)['"](?:@?[a-z\d_-]+)(?:\/[^'"]*)?['"]/i.test(sources.get(name)))
  if (compile || ctx.startProject) await ctx.prepareSite?.(base,sources)
  if (!compile) return null
  const tags=[...html.matchAll(tag)]
  const sourceFor=ref=>posix.join(base,ref.split(/[?#]/)[0])
  const main=tags.map(m=>sourceFor(m[1])).find(name=>scripts.includes(name) &&
    (/\.(?:jsx|tsx|ts)$/i.test(name) || /(?:react|\bimport\b)/i.test(sources.get(name)))) ||
    scripts.find(name=>/(?:^|\/)src\/(?:index|main)\.[jt]sx?$/i.test(name)) || scripts[0]
  let binary=await readFile(runtime).catch(()=>null)
  if (!binary && ctx.authorizeInstall) {
    ctx.authorizeInstall()
    await exec(process.execPath,[fileURLToPath(new URL('./setup/site-build.mjs',import.meta.url))],
      {windowsHide:true,timeout:95000,signal:ctx.signal,env:{SystemRoot:process.env.SystemRoot}})
    binary=await readFile(runtime)
  }
  check(binary && createHash('sha256').update(binary).digest('hex')===digest,
    'Для сборки JSX установите esbuild командой node src/setup/site-build.mjs в папке Free Code.')
  const tmp=await mkdtemp(path.join(os.tmpdir(),'fc-web-'))
  try {
    const root=await realpath(tmp)
    const staged=path.join(root,'input')
    const put=async (name,data)=>{
      const file=path.resolve(staged,name)
      check(contains(staged,file),'Недопустимый путь ресурса')
      await mkdir(path.dirname(file),{recursive:true})
      await writeFile(file,data,{flag:'wx'})
    }
    const assets=new Set()
    for (const [name,text] of sources) {
      await put(name,text)
      for (const [,ref] of text.matchAll(/(?:from\s*|import\s*|url\(\s*)["']?(\.\.?\/[^"'()\s?#]+)/g)) {
        if (asset.test(ref)) assets.add(posix.join(posix.dirname(name),ref))
      }
    }
    check(assets.size<=100,'Слишком много ресурсов для предпросмотра.')
    for (const name of assets) await put(name,await readSmall(await ctx.input(name),8*1024**2))
    const modules=[...new Set([path.resolve(ctx.root,base,'node_modules'),path.join(ctx.root,'node_modules')])]
    const args=['./input/'+main,'--bundle','--platform=browser','--format=esm','--jsx=automatic',
      '--loader:.js=jsx','--tsconfig-raw={}','--alias:@=./input/'+posix.join(base,'src'),
      '--define:process.env.NODE_ENV="production"','--define:import.meta.env={"DEV":false,"PROD":true,"BASE_URL":"/"}',
      '--log-level=error','--log-limit=3','--metafile=meta.json','--outfile=out/app.js',
      ...['svg','png','jpg','jpeg','gif','webp','woff','woff2','ttf','avif','ico'].map(ext=>'--loader:.'+ext+'=dataurl')]
    if(ctx.compactBundle)args.push('--minify','--legal-comments=inline')
    try {
      await exec(runtime,args,{cwd:root,windowsHide:true,timeout:30000,signal:ctx.signal,
        env:{SystemRoot:process.env.SystemRoot,NODE_PATH:modules.join(path.delimiter)}})
    } catch (error) {
      ctx.signal?.throwIfAborted()
      throw Error('Сборка React не удалась. Проверьте импорты и зависимости проекта. '+(error.stderr||error.message).slice(0,800))
    }
    const meta=JSON.parse(await readFile(path.join(root,'meta.json'),'utf8'))
    const inputs=[]
    for (const name of Object.keys(meta.inputs)) {
      if (name==='<define:import.meta.env>') continue
      const file=await realpath(path.resolve(root,name))
      check(contains(staged,file) || (contains(ctx.root,file) && modules.some(dir=>contains(dir,file))),
        'Сборка обратилась к файлу за пределами исходников и зависимостей проекта.')
      if (ctx.onBuildInputs) inputs.push(path.relative(contains(staged,file)?staged:ctx.root,file).split(path.sep).join('/'))
    }
    ctx.onBuildInputs?.(inputs)
    const output=new Map()
    output.set('__fc_app.js',await readSmall(path.join(root,'out/app.js'),16*1024**2))
    const css=meta.outputs['out/app.js']?.cssBundle
    if (css) output.set('__fc_app.css',await readSmall(path.join(root,'out/app.css'),8*1024**2))
    const head=css?'<link rel="stylesheet" href="./__fc_app.css">':''
    const body='<script type="module" src="./__fc_app.js"></script>'
    const page=html.replace(tag,(all,ref)=>sourceFor(ref)===main?'':all).replaceAll('%PUBLIC_URL%','.')
    output.set('/',Buffer.from((page.includes('</head>')?page.replace('</head>',head+'</head>'):head+page)
      .replace(/<\/body>|$/i,match=>body+match)))
    return output
  } finally { await rm(tmp,{recursive:true,force:true}) }
}
