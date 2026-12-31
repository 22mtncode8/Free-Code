import { lstat, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { checksum, packageTools } from '../../setup/download.mjs'
import { execute } from './common.mjs'

// Checked against www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256
const version = '9.1'
const folder = 'ffmpeg-' + version + '-essentials_build'
const archive = {
  name: 'FFmpeg + FFprobe',
  file: folder + '.zip',
  url: 'https://github.com/GyanD/codexffmpeg/releases/download/' + version + '/' + folder + '.zip',
  bytes: 119467219,
  sha: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd'
}
export const ffmpegBytes = archive.bytes
const binaries = {
  ffmpeg: 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07',
  ffprobe: 'df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08'
}

function paths(root) {
  return { ffmpeg: join(root, 'bin', 'ffmpeg.exe'), ffprobe: join(root, 'bin', 'ffprobe.exe') }
}

async function verify(root, signal) {
  const bin = join(root, 'bin')
  if (!(await lstat(bin)).isDirectory() || (await readdir(bin)).some(name => !['ffmpeg.exe', 'ffprobe.exe'].includes(name))) {
    throw Error('Проверьте папку FFmpeg.')
  }
  for (const [name, file] of Object.entries(paths(root))) {
    const info = await lstat(file)
    if (!info.isFile() || info.nlink !== 1 || info.size > 200_000_000 || await checksum(file, signal) !== binaries[name]) {
      throw Error('Не совпадает контрольная сумма · SHA-256 ' + name)
    }
  }
}

export async function provisionFFmpeg({ signal, progress, unpack }, repair = true) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Автоустановка доступна для Windows x64')
  const root = await unpack({
    archive, group: 'ffmpeg', folder: version, stripRoot: true, repair,
    entries: ['bin/ffmpeg.exe', 'bin/ffprobe.exe', 'LICENSE'].map(name => folder + '/' + name),
    bytes: 222000000, component: archive.name, check: dir => verify(dir, signal)
  })
  progress({ phase: 'test', component: archive.name })
  for (const binary of Object.values(paths(root))) {
    const result = await execute({ signal }, binary, ['-version'], { timeout: 15_000, cwd: join(root, 'bin') })
    if (!result.includes('version ' + version)) throw Error('Не удалось проверить версию FFmpeg.')
  }
  return paths(root)
}

// The standalone settings action reports text. The plugin catalog consumes
// structured progress directly and can repair a damaged managed installation.
export async function installFFmpeg(home, progress = () => {}, signal = new AbortController().signal) {
  signal.throwIfAborted()
  await mkdir(home, { recursive: true })
  const report = event => {
    if (event.phase === 'download') progress('Загрузка FFmpeg ' + event.percent + '%')
    else if (event.phase === 'extract') progress('Распаковка FFmpeg и FFprobe')
    else progress('Проверка FFmpeg и FFprobe')
  }
  const tools = packageTools({ home, progress: report, signal })
  return provisionFFmpeg({ ...tools, signal, progress: report }, false)
}
