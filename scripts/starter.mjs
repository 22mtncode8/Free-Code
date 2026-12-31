import path from 'node:path'
import { installStarter } from '../src/starter.mjs'
const folder = path.resolve(process.env.FREE_CODE_HOME || '.local')
const config = await installStarter(folder, console.log, AbortSignal.timeout(1800000))
console.log(config)
