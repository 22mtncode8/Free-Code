import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyDual } from '../src/setup/dual-gpu.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = path.join(root, 'dist')
const archive = 'Free-Code-win-x64.zip'
const appName = 'Free Code'
const [major, minor] = process.versions.node.split('.').map(Number)
if (process.platform !== 'win32' || process.arch !== 'x64' || major < 22 || (major === 22 && minor < 16)) {
  throw Error('Для сборки требуется Windows и Node.js x64 версии 22.16 или новее')
}

const system = process.env.SystemRoot
const compiler = path.join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
const tar = path.join(system, 'System32', 'tar.exe')

async function stat(file) {
  try { return await lstat(file) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

async function directory(dir) {
  if (!await stat(dir)) await mkdir(dir)
  if (!(await lstat(dir)).isDirectory()) throw Error('Ожидается обычная папка: ' + dir)
}

async function nodeLicense() {
  const cache = path.join(dist, 'cache')
  await directory(cache)
  const cached = path.join(cache, 'node-' + process.version + '.LICENSE')
  for (const file of [path.join(path.dirname(process.execPath), 'LICENSE'), cached]) {
    if (!(await stat(file))?.isFile()) continue
    const text = await readFile(file, 'utf8')
    if (validLicense(text)) return text
  }
  const url = 'https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE'
  console.log('Загружаю лицензию Node.js ' + process.version)
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: 'error' })
  if (!response.ok) throw Error('Не удалось получить ' + url + ' (HTTP ' + response.status + ')')
  const text = await response.text()
  if (!validLicense(text)) throw Error('Не удалось проверить содержимое лицензии Node.js')
  await writeFile(cached, text, { flag: 'wx' })
  return text
}

function validLicense(text) {
  return text.length > 10_000 && text.includes('Node.js is licensed') && text.includes('Permission is hereby granted')
}

const formats = {
  src: /\.(?:m?js|ps1|luau|cs)$/i,
  public: /\.(?:m?js|css|html|ico|svg|png|webp|woff2?|webmanifest)$/i,
  docs: /\.(?:md|png|webp|svg)$/i
}

async function collect(folder, current = folder) {
  const entries = await readdir(path.join(root, current), { withFileTypes: true })
  const result = []
  for (const item of entries) {
    if (item.name.startsWith('.') || /^(?:node_modules|coverage|dist|test|tests|secrets?|__tests__)$/i.test(item.name)) continue
    const name = current + '/' + item.name
    if (item.isSymbolicLink()) throw Error('Ссылка в составе приложения: ' + name)
    if (item.isDirectory()) result.push(...await collect(folder, name))
    else if (item.isFile() && (formats[folder].test(item.name) ||
      /^src\/engines\/(?:[a-z_]+\.py|windows-312\.json|sources\.json)$/.test(name))) result.push(name)
  }
  return result
}

async function build(temp) {
  const app = path.join(temp, appName)
  const files = ['package.json', 'support.json', 'README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'Free Code.cmd']
  const license=await readFile(path.join(root,'LICENSE'),'utf8')
  const notice=await readFile(path.join(root,'windows/dual/NOTICE.txt'),'utf8')
  if (!license.startsWith('MIT License') || !notice.includes('MIT License') || !notice.includes('Apache-2.0')) {
    throw Error('Проверьте лицензии Free Code и ускорителя OpenCL перед выпуском')
  }
  files.push('LICENSE')
  for (const name of ['windows/dual/accelerator.c','windows/dual/compute.h','windows/dual/quant.cl','scripts/build-dual.mjs']) {
    const source=await stat(path.join(root,name))
    if (!source?.isFile() || !source.size) throw Error('Нет исходников ускорителя: '+name)
  }
  const accelerator=await verifyDual()
  files.push(path.relative(root,accelerator).replaceAll('\\','/'),'windows/dual/NOTICE.txt')
  for (const folder of Object.keys(formats)) {
    if (!(await lstat(path.join(root, folder))).isDirectory()) throw Error('Неверная папка ' + folder)
    files.push(...await collect(folder))
  }
  for (const name of ['src/start.mjs', 'src/server.mjs', 'public/index.html', 'public/app.mjs', 'public/style.css',
    'src/completion-policy.mjs','src/models/cloud-chain.mjs','public/cloud-mode.mjs','public/cloud-catalog.mjs',
    'src/studio/python-window.mjs','src/diagnostics/animation-output.mjs','src/diagnostics/jsx-design.mjs',
    'src/window-task.mjs','src/screen-capture.mjs','src/react-artwork.mjs','src/python-repair.mjs','src/diagnostics/python-draft.mjs','src/react-project.mjs','src/react-bundle.mjs','src/setup/pinned-react.mjs',
    'public/agent-output.mjs','public/continuous-ui.mjs',
    'src/engines/windows-312.json','src/engines/sources.json','src/engines/bootstrap.py','src/engines/tensors.py',
    'src/engines/disk_moe.py','src/engines/transformers_worker.py','src/engines/media_worker.py',
    'public/model-lab.mjs','public/visitor.mjs','public/studio.mjs','public/design-sources-index.mjs',
    'public/models.css','public/model-setup.mjs','public/app.ico','src/models/DirectMLChat.cs',
    'src/plugins/workbench/Desktop.cs','src/plugins/workbench/windows.ps1','src/setup/adapters.ps1']) {
    if (!files.includes(name)) throw Error('Нет обязательного файла ' + name)
  }
  for (const name of files) {
    const from = path.join(root, name)
    const to = path.join(app, name)
    if (!(await lstat(from)).isFile()) throw Error('Необычный тип файла: ' + name)
    await mkdir(path.dirname(to), { recursive: true })
    await copyFile(from, to)
  }
  await writeFile(path.join(app, 'NODE-LICENSE.txt'), await nodeLicense())
  await copyFile(process.execPath, path.join(app, 'node.exe'))
  const options = { cwd: temp, windowsHide: true, encoding: 'utf8', timeout: 180_000 }
  const {version}=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'))
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Для EXE нужна версия в формате 1.2.3')
  await writeFile(path.join(temp,'Version.cs'),'[assembly: System.Reflection.AssemblyVersion("'+version+'.0")]')
  function compile(name,source,extra=[]) {
    execFileSync(compiler,['/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
      '/reference:System.Windows.Forms.dll','/win32icon:Free Code/public/app.ico','/out:'+name,
      ...extra,'Version.cs',path.join(root,'windows',source)],{...options,stdio:'inherit'})
  }
  compile('Free Code/Free Code.exe','Launcher.cs')
  execFileSync(tar, ['-acf', archive, appName], options)
  const entries = execFileSync(tar, ['-tf', archive], options).trim().split(/\r?\n/).filter(f => !f.endsWith('/'))
  const expected = [...files, 'NODE-LICENSE.txt', 'node.exe', 'Free Code.exe'].map(f => appName + '/' + f)
  if (entries.length !== expected.length || expected.some(name => !entries.includes(name))) {
    throw Error('Содержимое ZIP отличается от перечня файлов приложения')
  }
  const zip = path.join(temp, archive)
  const hash = createHash('sha256')
  for await (const data of createReadStream(zip)) hash.update(data)
  const digest = hash.digest('hex')
  const setup='Free-Code-Setup-x64.exe'
  const dependencies=['/reference:System.Drawing.dll','/reference:System.IO.Compression.dll','/reference:Microsoft.CSharp.dll']
  await writeFile(path.join(temp,'Release.cs'),
    'internal static class Release { public const string PayloadHash="'+digest.toUpperCase()+'"; }')
  compile('Uninstall.exe','Setup.cs',[...dependencies,'/define:UNINSTALL'])
  compile(setup,'Setup.cs',[...dependencies,'/resource:'+archive+',app.zip','/resource:Uninstall.exe,Uninstall.exe','Release.cs'])
  const exe=path.join(temp,setup)
  const setupHash=createHash('sha256')
  for await (const data of createReadStream(exe)) setupHash.update(data)
  await rename(exe,path.join(dist,setup))
  console.log('Готово: dist/'+setup+' (v'+version+')\nSHA-256 '+setupHash.digest('hex'))
  await rename(zip, path.join(dist, archive))
  console.log('Готово: dist/' + archive + ' (' + entries.length + ' файлов)\nSHA-256 ' + digest)
}

await directory(dist)
const temp = await mkdtemp(path.join(dist, 'build-'))
try { await build(temp) }
finally { await rm(temp, { recursive: true, force: true, maxRetries: 3 }) }
