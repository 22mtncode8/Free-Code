import path from 'node:path'
import { lstat, stat } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { provisionFFmpeg } from '../plugins/media/install.mjs'
import { checksum } from './download.mjs'

const run=promisify(execFile)
const windows=process.platform==='win32'
const gitArchive={
  name: 'MinGit',
  url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip',
  file: 'MinGit-2.56.1.2-64-bit.zip',
  bytes: 52686313,
  sha: 'e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28'
}
const gitFolder='mingit-2.56.1.2'
const gitFile=path.join('ucrt64','bin','git.exe')
export const gitBytes=gitArchive.bytes

async function probe(program,kind,signal) {
  try {
    if (!(await stat(program)).isFile()) return false
    const flag=kind==='git'?'--version':'-version'
    const {stdout}=await run(program,[flag],{signal,windowsHide:true,timeout:12000,maxBuffer:160000,cwd:path.dirname(program)})
    return stdout.toLowerCase().startsWith(kind+' version ')
  } catch { signal.throwIfAborted();return false }
}

async function locate(kind,configured,signal) {
  const name=kind+(windows?'.exe':'')
  const dirs=(process.env.PATH||'').split(path.delimiter).map(dir=>dir.replace(/^"|"$/g,''))
    .filter(dir=>path.isAbsolute(dir) && path.resolve(dir)!==process.cwd() && (!windows || /^[a-z]:[\\/]/i.test(dir)))
  if (windows && kind==='git') {
    for (const root of [process.env.ProgramFiles,process.env.LOCALAPPDATA]) {
      if (root) dirs.push(path.join(root,'Git','cmd'),path.join(root,'Programs','Git','cmd'))
    }
  }
  const candidates=dirs.map(dir=>path.join(dir,name))
  if (configured && path.isAbsolute(configured)) candidates.unshift(configured)
  for(const candidate of new Set(candidates)) {
    signal.throwIfAborted()
    if (await probe(candidate,kind,signal)) return candidate
  }
}

async function checkGit(root,signal) {
  const target=path.join(root,gitFile)
  const info=await lstat(target)
  if (!info.isFile() || info.nlink!==1 || info.size!==5374808 ||
    await checksum(target,signal)!=='e7a4965b06aa75ac8f1ed6799e19567c30a268e4f12412e748d162c04414d0f0') {
    throw Error('Не совпадает контрольная сумма · MinGit')
  }
}

export async function setupGit({home,paths,signal,progress,unpack}) {
  progress({phase:'checking',component:'Git'})
  const managed=path.join(home,'runtime',gitFolder,gitFile)
  const git=await locate('git',paths.git===managed?'':paths.git,signal)
  if (git) return {component:'Git',paths:{git}}
  if (!windows || process.arch!=='x64') throw Error('Автоустановка доступна для Windows x64')
  const root=await unpack({archive:gitArchive,folder:gitFolder,component:'MinGit',bytes:180000000,check:dir=>checkGit(dir,signal)})
  const program=path.join(root,gitFile)
  progress({phase:'test',component:'MinGit'})
  if (!await probe(program,'git',signal)) throw Error('Не удалось запустить MinGit')
  return {component:'MinGit',paths:{git:program}}
}

export async function setupVideo(options) {
  const {home,paths,signal,progress}=options
  const component='FFmpeg + FFprobe'
  progress({phase:'checking',component})
  const managed=path.join(home,'runtime','ffmpeg')+path.sep
  if (!paths.ffmpeg.startsWith(managed) && !paths.ffprobe.startsWith(managed)) {
    const [ffmpeg,ffprobe]=await Promise.all(['ffmpeg','ffprobe'].map(name=>locate(name,paths[name],signal)))
    if (ffmpeg && ffprobe) return {component,paths:{ffmpeg,ffprobe}}
  }
  return {component,paths:await provisionFFmpeg(options)}
}
