import path from 'node:path'
import os from 'node:os'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { startServer } from './server.mjs'
import { openApp } from './native.mjs'
import { hasStarter, starterConfig } from './starter.mjs'

const launch = !process.argv.includes('--no-open')
const desktop = process.argv.includes('--desktop')
const folder = process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share')
const home = path.resolve(process.env.FREE_CODE_HOME || path.join(folder, 'Free Code'))
const local = fileURLToPath(new URL('../.local', import.meta.url))
const seed = {}
for (const dir of [home, local]) {
  if (!seed.model && await hasStarter(dir)) seed.model = starterConfig(dir)
  const bin = path.join(dir, 'runtime', 'ffmpeg', '9.1', 'bin')
  const ffmpeg = path.join(bin, 'ffmpeg.exe')
  const ffprobe = path.join(bin, 'ffprobe.exe')
  if (!seed.paths && existsSync(ffmpeg) && existsSync(ffprobe)) seed.paths = { ffmpeg, ffprobe }
}

const instance = await startServer({ home, seed, onUpdate:exit })
let closing = false
async function exit() {
  if (closing) return
  closing = true
  await instance.close()
  process.exitCode = 0
}
process.on('SIGINT', exit)
process.on('SIGTERM', exit)
if (!desktop) console.log('Free Code · ' + instance.url + '\nДля остановки нажмите Ctrl+C. Не делитесь ссылкой на сеанс.')
if (launch) {
  try { await openApp(instance.url, home) } catch (error) {
    if (desktop) {
      await exit()
      throw error
    }
    console.error('Откройте ссылку выше в браузере.')
  }
}
if (desktop) {
  const timer = setInterval(() => {
    if (instance.idle() > 90000) {
      clearInterval(timer)
      exit().catch(console.error)
    }
  }, 10000)
  timer.unref()
}
