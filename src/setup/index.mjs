import { packageTools } from './download.mjs'
import { setupDiffusion, diffusionBytes, diffusionSizes } from './diffusion.mjs'
import { inspectHardware } from './hardware.mjs'
import { withLocalRuntime } from '../models/index.mjs'
import { setupVideo, setupGit, gitBytes } from './programs.mjs'
import { ffmpegBytes } from '../plugins/media/install.mjs'
import { setupVoice, voiceBytes, voiceSizes } from '../plugins/media/voice-setup.mjs'
import { setupWorkbench, browserBytes } from '../plugins/workbench/setup.mjs'
import { prepareEditor, installers } from './editors.mjs'
import { defaults } from '../settings.mjs'
import { languageFor } from '../../public/i18n.mjs'

const media={component:'FFmpeg + FFprobe',bytes:ffmpegBytes}
const browser={component:'Chrome / Edge',bytes:browserBytes}
export const plans = {
  telegram:{},files:{},code:{},navigator:{},quality:{},sound:{},terminal:{component:'Node.js'},
  lucide:{},reactbits:{},awesome:{},motion:{},shadcn:{},radix:{},
  review:{component:'Git',bytes:gitBytes},
  image:{component:'Stable Diffusion · SDXS',bytes:diffusionBytes,sizes:diffusionSizes},
  video:media,animation:media,
  speech:{component:'Windows / Piper / eSpeak NG',bytes:voiceBytes,byLanguage:voiceSizes},
  desktop:{component:'Windows PowerShell'},
  web:browser,layout:browser,
  unity:{component:'Unity Hub',bytes:installers.unity.bytes},roblox:{component:'Roblox Studio',bytes:installers.roblox.bytes}
}

export function setupLanguage(config,locale) {
  return languageFor(config,[typeof locale==='string'?locale:Intl.DateTimeFormat().resolvedOptions().locale])
}

// Older profiles contain enabled plugin IDs but no installation records.
// Only offer downloads for the operation that actually needs a missing runtime.
export function pendingSetup(call,config,components,locale) {
  const {paths}=config
  const tool=call?.tool
  if (tool==='image.generate' && paths.sdEngine!=='webui') {
    const saved=components.image
    if (saved?.backend==='native' && ((!saved.engine && saved.component && paths.imageDevice==='auto') ||
      (saved.quality||'fast')!==paths.imageQuality ||
      (saved.requestedDevice||'auto')!==paths.imageDevice)) return 'image'
    if (paths.sdEngine==='native') return saved?.backend==='native'?null:'image'
    if (!components.image && paths.sdUrl===defaults.paths.sdUrl) return 'image'
  }
  if (tool==='speech.say' && !call.args.engine) {
    if (!components.speech && !paths.piperModel) return 'speech'
    if (components.speech?.language && setupLanguage(config,locale)!==components.speech.language) return 'speech'
  }
  if (!components.video && !components.animation && paths.ffmpeg===defaults.paths.ffmpeg) {
    if (tool?.startsWith('video.')) return 'video'
    if (tool==='animation.render' && /\.mp4$/i.test(call.args.output)) return 'animation'
  }
  return null
}

export async function setupPlugin(id,{home,modelHome=home,config,language,progress,signal,preferDirectML=false}) {
  signal.throwIfAborted()
  const options={home,paths:config.paths,progress,language,signal,...packageTools({home,progress,signal})}
  switch(id) {
    case 'image': return setupDiffusion({...options,preferDirectML,hardware:await inspectHardware(home),
      obtain:packageTools({home:modelHome,progress,signal}).obtain,
      withDevice:work=>withLocalRuntime(signal,work,true)})
    case 'video':
    case 'animation': return setupVideo(options)
    case 'speech': return {...await setupVoice(options),language}
    case 'review': return setupGit(options)
    case 'unity':
    case 'roblox': return prepareEditor(id,await setupWorkbench(id,options),options)
    case 'layout': return setupWorkbench('web',options)
    case 'desktop':
    case 'web': return setupWorkbench(id,options)
    case 'telegram':
    case 'files':
    case 'code':
    case 'navigator':
    case 'lucide':
    case 'reactbits':
    case 'awesome':
    case 'motion':
    case 'shadcn':
    case 'radix':
    case 'quality':
    case 'terminal':
    case 'sound': return {component:plans[id].component || ''}
    default: throw Error('Плагин не найден')
  }
}
