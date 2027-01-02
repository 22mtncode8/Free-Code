import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, copyFile, cp, mkdtemp, readdir, rename, rm, writeFile, constants, readlink, symlink } from 'node:fs/promises'
import os from 'node:os'
import path, { posix } from 'node:path'
import { readSmall, splitPath } from './paths.mjs'
import { check } from './validate.mjs'
import { installPinnedReact, pinnedReact } from './setup/pinned-react.mjs'

const exec=promisify(execFile)
const packageName=/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i
const version=/^(?:[a-z][a-z\d_-]*|[v\d.*x~^<>=| +\-]+(?:-[\da-z.-]+)?)$/i
const registry='https://registry.npmjs.org/'

async function optional(ctx,name,limit) {
  try { return JSON.parse((await readSmall(await ctx.input(name),limit)).toString('utf8').replace(/^\uFEFF/,'')) }
  catch (error) {
    if (error.code==='ENOENT') return null
    if (error instanceof SyntaxError) throw Error('Некорректный JSON в '+name)
    throw error
  }
}

function validateSpecs(deps) {
  for (const [name,spec] of Object.entries(deps||{})) {
    check(packageName.test(name) && typeof spec==='string' && version.test(spec.trim()),
      'Автоустановка поддерживает только версии пакетов из публичного npm: '+name)
    splitPath(name)
  }
}

function validateLock(lock) {
  check([2,3].includes(lock.lockfileVersion) && lock.packages?.[''],'Нужен package-lock.json версии 2 или 3.')
  for (const [name,item] of Object.entries(lock.packages)) {
    if (name) {
      splitPath(name)
      check(name.startsWith('node_modules/') && !item.link &&
        typeof item.resolved==='string' && item.resolved.startsWith(registry) &&
        /^sha(?:1|256|384|512)-/.test(item.integrity),'Недопустимый источник в package-lock.json: '+name)
    }
    for (const key of ['dependencies','devDependencies','optionalDependencies','peerDependencies']) validateSpecs(item[key])
  }
}

async function npmCli() {
  const dirs=[path.dirname(process.execPath)]
  if (process.platform==='win32') {
    if (process.env.ProgramFiles) dirs.push(path.join(process.env.ProgramFiles,'nodejs'))
  } else dirs.push('/usr/lib','/usr/local/lib','/usr/share')
  for (const dir of dirs) {
    const file=path.join(dir,dir==='/usr/share'?'nodejs':'node_modules','npm/bin/npm-cli.js')
    if (await access(file).then(()=>true,()=>false)) return file
  }
}

async function install(dir,locked,signal,{lookup=npmCli,request,builtin}={}) {
  const cli=await lookup()
  if (!cli && process.platform==='win32' && pinnedReact(builtin)) {
    return installPinnedReact(dir,signal,request)
  }
  check(cli,'Не найден npm. Для установки пакетов требуется Node.js с npm.')
  // Never run project scripts, use a project .npmrc or pass private npm tokens.
  const env={HOME:dir,USERPROFILE:dir,TEMP:dir,TMP:dir,SystemRoot:process.env.SystemRoot,
    PATH:path.dirname(process.execPath),npm_config_cache:path.join(os.tmpdir(),'free-code-npm-cache')}
  try {
    await exec(process.execPath,[cli,locked?'ci':'install','--ignore-scripts','--bin-links',
      '--no-audit','--no-fund','--no-update-notifier','--prefer-offline','--fetch-retries=1',
      '--registry='+registry,'--userconfig='+path.join(dir,'empty.npmrc'),'--globalconfig='+path.join(dir,'global.npmrc')],
    {cwd:dir,env,signal,windowsHide:true,timeout:180000,maxBuffer:1024*1024})
  } catch (error) {
    signal.throwIfAborted()
    throw Error('npm не смог установить зависимости. '+(error.stderr||error.message).slice(0,600))
  }
}

// A built-in component has a reviewed, bundled lock. Never use a user's
// project, npmrc, existing modules or scripts to build the isolated preview.
export async function withPinnedSiteDependencies(lock,signal,work,{lookup=npmCli,request}={}) {
  validateLock(lock)
  for (const [name,item] of Object.entries(lock.packages)) if (name) {
    check(/^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity) && /^\d+\.\d+\.\d+$/.test(item.version),
      'Для компонента нужны точные версии с SHA-512.')
  }
  const tmp=await mkdtemp(path.join(os.tmpdir(),'fc-design-'))
  try {
    await writeFile(path.join(tmp,'package.json'),JSON.stringify({private:true,dependencies:lock.packages[''].dependencies}),{flag:'wx'})
    await writeFile(path.join(tmp,'package-lock.json'),JSON.stringify(lock),{flag:'wx'})
    await install(tmp,true,signal,{lookup,request,builtin:lock})
    return await work(tmp)
  } finally { await rm(tmp,{recursive:true,force:true,maxRetries:3}) }
}

async function present(ctx,name) {
  try { await ctx.input(name+'/package.json'); return true }
  catch (error) { if (error.code==='ENOENT') return false; throw error }
}

// npm ci may remove node_modules. Only ever run it on a fresh isolated copy.
export async function ensureSiteDependencies(ctx,base,sources,authorize,progress,run=install) {
  let dir=base
  let manifest
  while (!(manifest=await optional(ctx,posix.join(dir,'package.json'),1024*1024)) && dir!=='.') dir=posix.dirname(dir)
  const dependencies={...manifest?.dependencies}
  const devDependencies={...manifest?.devDependencies}
  const react=[...sources].some(([name,text])=>/\.[jt]sx?$/i.test(name) && /['"]react(?:-dom)?(?:\/[^'"]*)?['"]/.test(text))
  const modules=posix.join(dir,'node_modules')
  const inferred={}
  if (react) for (const name of ['react','react-dom']) {
    if (!Object.hasOwn(dependencies,name) && !Object.hasOwn(devDependencies,name) && !await present(ctx,modules+'/'+name)) {
      inferred[name]=dependencies.react || devDependencies.react || dependencies['react-dom'] || devDependencies['react-dom'] || '^19'
    }
  }
  const required=Object.keys({...dependencies,...devDependencies,...inferred})
  if (!required.length) return
  const missing=[]
  for (const name of required) {
    check(packageName.test(name),'Некорректное имя пакета npm.')
    if (!await present(ctx,modules+'/'+name)) missing.push(name)
  }
  const lock=await optional(ctx,posix.join(dir,'package-lock.json'),16*1024**2)
  if (!missing.length && ctx.serverScript) {
    const command=manifest?.scripts?.[ctx.serverScript]?.trim().split(/\s/)[0]
    if (command && /^[a-z\d_-]+$/i.test(command) && required.includes(command)) {
      try { await ctx.input(modules+'/.bin/'+command+(process.platform==='win32'?'.cmd':'')) }
      catch (error) {
        if (error.code==='ENOENT') missing.push(command)
        else if (process.platform==='win32') throw error
      }
    }
  }
  if (!missing.length && lock?.packages) {
    for (const [key,item] of Object.entries(lock.packages)) {
      if (!key.startsWith('node_modules/') || item.optional || item.peer || item.link || item.os || item.cpu) continue
      if (!await present(ctx,posix.join(dir,key))) { missing.push(key); break }
    }
  }
  if (!missing.length) return
  authorize()
  validateSpecs(dependencies)
  validateSpecs(devDependencies)
  validateSpecs(inferred)
  if (lock) validateLock(lock)
  progress('Устанавливаю пакеты npm: '+missing.slice(0,6).join(', '))
  const tmp=await mkdtemp(path.join(os.tmpdir(),'fc-deps-'))
  try {
    await writeFile(path.join(tmp,'package.json'),JSON.stringify({private:true,dependencies:{...dependencies,...inferred},devDependencies}))
    const locked=!!lock && !Object.keys(inferred).length
    if (locked) await writeFile(path.join(tmp,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:lock.packages}))
    await run(tmp,locked,ctx.signal)
    authorize()
    const source=path.join(tmp,'node_modules')
    async function publish(folder,relative) {
      for (const item of await readdir(folder,{withFileTypes:true})) {
        if (item.name.startsWith('.')) continue
        check(item.isDirectory(),'Неожиданный файл в node_modules.')
        const from=path.join(folder,item.name)
        const to=relative+'/'+item.name
        if (item.name.startsWith('@')) { await publish(from,to); continue }
        check(packageName.test(item.name),'Недопустимое имя пакета.')
        if (await present(ctx,to)) {
          const nested=path.join(from,'node_modules')
          if (await access(nested).then(()=>true,()=>false)) await publish(nested,to+'/node_modules')
          continue
        }
        authorize()
        const parent=await ctx.folder(relative,true)
        const target=path.join(parent,item.name)
        const existing=await ctx.folder(to).catch(error=>{
          if (error.code!=='ENOENT') throw error
        })
        if (existing) {
          check(!(await readdir(existing)).length,'Не буду перезаписывать неполный пакет '+to)
          for (const child of await readdir(from)) {
            await cp(path.join(from,child),path.join(existing,child),{recursive:true,force:false,errorOnExist:true})
          }
        } else {
          const stage=await mkdtemp(path.join(parent,'.fc-install-'))
          try {
            await cp(from,path.join(stage,'package'),{recursive:true,force:false,errorOnExist:true})
            authorize()
            check(await ctx.folder(relative)===parent,'Папка проекта изменилась.')
            await rename(path.join(stage,'package'),target)
          } finally { await rm(stage,{recursive:true,force:true}) }
        }
      }
    }
    await publish(source,modules)
    const bin=path.join(source,'.bin')
    if (await access(bin).then(()=>true,()=>false)) {
      authorize()
      const target=await ctx.folder(modules+'/.bin',true)
      for (const item of await readdir(bin,{withFileTypes:true})) {
        if (!/^[\w.-]+$/.test(item.name)) continue
        const from=path.join(bin,item.name),to=path.join(target,item.name)
        try {
          if (item.isFile()) await copyFile(from,to,constants.COPYFILE_EXCL)
          else if (item.isSymbolicLink() && process.platform!=='win32') {
            const link=await readlink(from)
            if (/^\.\.\/[\w@./-]+$/.test(link) && !link.slice(3).includes('..')) await symlink(link,to)
          }
        } catch (error) { if (error.code!=='EEXIST') throw error }
      }
    }
    for (const name of required) check(await present(ctx,modules+'/'+name),'Не удалось установить '+name)
    progress('Зависимости проекта готовы')
  } finally { await rm(tmp,{recursive:true,force:true}) }
}
