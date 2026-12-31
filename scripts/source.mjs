import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { lstat, mkdtemp, readdir, rename, rm } from 'node:fs/promises'

// The public archive includes the application, the site template and their tests.
// Never walk the parent folder, user profile, .local, .omx or dist.
const roots = ['.github', 'docs', 'public', 'scripts', 'site', 'src', 'test', 'windows']
const base = ['.gitignore', '.gitattributes', 'README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'DESIGN.md',
  'package.json', 'support.json', 'Free Code.cmd']
const allowed = /\.(mjs|js|ps1|md|cs|css|html|ico|svg|png|webp|woff2|ttf|txt|yml|yml\.example)$/

async function entries(dir, root) {
  const parent = path.join(root,dir)
  if (!(await lstat(parent)).isDirectory()) throw Error('Неверная папка исходников: '+dir)
  const list = []
  for (const f of await readdir(parent,{withFileTypes:true})) {
    if (f.name.startsWith('.') || f.name === 'node_modules') continue
    const name = dir+'/'+f.name
    if (f.isDirectory()) list.push(...await entries(name,root))
    else if (f.isFile() && (allowed.test(f.name) ||
      /^windows\/dual\/(?:accelerator\.c|compute\.h|quant\.cl|IntegrationTest\.c|FreeCode-D700-b13837\.dll)$/.test(name))) list.push(name)
  }
  return list
}

export async function makeSource(root) {
  const files = [...base]
  if ((await lstat(path.join(root,'LICENSE')).catch(()=>null))?.isFile()) files.push('LICENSE')
  for (const dir of roots) files.push(...await entries(dir,root))
  return makeArchive(root,path.join(root,'dist'),'Free-Code-source.zip',files)
}

// Archive only the files chosen by the build. Old files in dist/site stay private.
export async function makeArchive(cwd,dist,name,files) {
  const temp = await mkdtemp(path.join(dist,'archive-'))
  try {
    for (const file of files) if (!(await lstat(path.join(cwd,file))).isFile()) throw Error('Ожидается файл: '+file)
    const out = path.join(temp,name)
    const opts = {cwd,windowsHide:true,timeout:120000}
    if (process.platform === 'win32') {
      const tar = path.join(process.env.SystemRoot,'System32','tar.exe')
      execFileSync(tar,['-acf',out,'--',...files.sort()],opts)
      const list = execFileSync(tar,['-tf',out],{...opts,encoding:'utf8'}).trim().split(/\r?\n/)
      if (list.length !== files.length || files.some(f=>!list.includes(f))) throw Error('Неверный состав архива '+name)
    } else execFileSync('zip',['-q',out,'--',...files.sort()],opts)
    await rename(out,path.join(dist,name))
    return name
  } finally { await rm(temp,{recursive:true,force:true,maxRetries:3}) }
}
