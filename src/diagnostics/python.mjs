import path from 'node:path'
import { readdir, realpath, stat } from 'node:fs/promises'
import { contains, readSmall } from '../paths.mjs'

const windows=process.platform==='win32'
const aliases=/(?:^|[\\/])WindowsApps(?:[\\/]|$)/i

// Resolve a real interpreter only at execution time. Never launch the Windows
// Store alias, a project-local executable or a relative PATH entry.
export async function pythonExecutable(root,search=process.env.PATH || '') {
  for (const dir of new Set(search.split(path.delimiter))) {
    if (!path.isAbsolute(dir) || contains(root,dir) || (windows && aliases.test(dir))) continue
    for (const name of windows?['python.exe','python3.exe']:['python3','python']) {
      const file=await realpath(path.join(dir,name)).catch(()=>null)
      if (!file || contains(root,file) || (windows && aliases.test(file))) continue
      const info=await stat(file).catch(()=>null)
      if (info?.isFile() && info.size>0) return file
    }
  }
  return null
}

const isTest=name=>/^(?:test_[\p{L}\p{N}_.-]+|[\p{L}\p{N}_.-]+_test|tests?)\.py$/iu.test(name)
const plan=args=>({kind:'test',permissions:['read','shell'],runner:'python',args,label:'python '+args.join(' ')})
const unavailable=label=>({kind:'unavailable',permissions:['read'],label})

// Only examine bounded test sources and declarative configuration. No Python
// imports, project code or shell commands are run while building a plan.
export async function pythonChecks(ctx,files,dirs) {
  const tests=files.filter(isTest)
  const folders=dirs.filter(name=>['test','tests','src'].includes(name))
  const scripts=[],units=[]
  let pytest=files.includes('pytest.ini') || files.includes('conftest.py')
  try {
    for (const folder of folders) {
      ctx.signal.throwIfAborted()
      const entries=await readdir(await ctx.folder(folder),{withFileTypes:true})
      for (const item of entries) {
        if (item.isFile() && item.name==='conftest.py') pytest=true
        if (item.isFile() && isTest(item.name)) tests.push(folder+'/'+item.name)
        if (folder!=='src' && item.isDirectory() && /^[\w-]+$/.test(item.name)) folders.push(folder+'/'+item.name)
        if (folders.length>100) return [unavailable('Слишком много папок с тестами.')]
      }
    }
    if (!tests.length) return []
    if (tests.length>128) return [unavailable('Найдено больше 128 файлов тестов Python.')]
    const read=async name=>(await readSmall(await ctx.input(name),256*1024)).toString('utf8').replace(/^\uFEFF/,'')
    for (const name of ['pyproject.toml','setup.cfg','tox.ini']) {
      if (!pytest && files.includes(name)) pytest=/^\s*\[(?:tool\.)?pytest(?:\.ini_options)?\]/m.test(await read(name))
    }
    for (const file of tests.sort()) {
      ctx.signal.throwIfAborted()
      const code=await read(file)
      const unit=/^(?:from\s+unittest\b|import\s+unittest\b|class\s+\w+\s*\([^)]*TestCase)/m.test(code)
      const fixture=/^(?:(?:from|import)\s+pytest\b|(?:async\s+)?def\s+test\w*\s*\()/m.test(code)
      if (fixture) pytest=true
      else if (unit) units.push(file)
      else if (/^assert\b/m.test(code)) scripts.push(file)
    }
  } catch (error) {
    ctx.signal.throwIfAborted()
    return [unavailable('Не удалось прочитать тесты Python. '+error.message)]
  }
  // An ordinary assert script contains no pytest items. Execute it as a
  // standalone script even in a repository with pytest configuration.
  const checks=scripts.map(file=>plan(['-B','./'+file]))
  if (pytest && tests.length>scripts.length) {
    checks.push(plan(['-B','-m','pytest','-q','--tb=short',...tests.filter(file=>!scripts.includes(file)).map(file=>'./'+file)]))
  } else {
    // Limit discovery to the approved names, including non-package tests/
    // directories. A broad root discovery can miss them or run scripts twice.
    for (const file of units) checks.push(plan(['-B','-m','unittest','discover','-s',path.posix.dirname(file),'-p',path.posix.basename(file),'-v']))
  }
  return checks
}
