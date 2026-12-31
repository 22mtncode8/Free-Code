import { desktop } from './desktop.mjs'
import { roblox, unity } from './editors.mjs'
import { web } from './web.mjs'

export const plugins = [desktop, web, roblox, unity]
export { shutdownWorkbench } from './browser.mjs'
