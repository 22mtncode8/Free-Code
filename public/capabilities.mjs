// The same policy gates the picker, tool discovery and execution. Keep the
// installed set intact when a user temporarily selects a smaller model.
const commands=Object.freeze({
  telegram:'guide',terminal:'run openPython',code:'edit',files:'list read search create mkdir move trash',
  navigator:'find outline',quality:'check',layout:'check',
  desktop:'openFolder moveFolder windows screenshot focus move click drag scroll type key launch',
  web:'fetch open read click type close'
})
export const basicPlugins=Object.freeze(Object.keys(commands))
export const extendedPlugins=Object.freeze(['review','lucide','reactbits','awesome','motion','shadcn','radix',
  'video','animation','speech','sound','image','roblox','unity'])
export const accessTable=Object.freeze({
  basic:Object.freeze({plugins:basicPlugins,continuous:false,custom:false}),
  medium:Object.freeze({plugins:Object.freeze([...basicPlugins,...extendedPlugins]),continuous:true,custom:true}),
  top:Object.freeze({plugins:Object.freeze([...basicPlugins,...extendedPlugins]),continuous:true,custom:true})
})
const basicCommands=new Set(basicPlugins.flatMap(id=>commands[id].split(' ').map(tool=>id+'.'+tool)))
export const limitedNotice='Для этого плагина выберите среднюю или топовую модель'
export const tierNames={basic:'Лёгкие',medium:'Средние',top:'Топовые'}

// Ollama uses e.g. "494.03M". LM Studio can report "26B-A4B" for MoE.
export function parameterCount(label) {
  if (typeof label!=='string') return
  const match=/(?:^|[^\d.])(\d+(?:\.\d+)?)\s*([mbt])(?:$|[^a-z])/i.exec(label)
  if (!match) return
  const n=Math.round(Number(match[1])*({m:1e6,b:1e9,t:1e12})[match[2].toLowerCase()])
  if (Number.isSafeInteger(n) && n>0) return n
}

export function profileParameters(profile) {
  const file=profile?.provider==='llama' && profile.gguf ? profile.gguf.split(/[\\/]/).pop() : ''
  return profile?.parameterCount || parameterCount(file) || parameterCount(profile?.model || profile?.name)
}

export function capability(profile) {
  // A manually entered alias is never evidence. The server supplies this
  // marker independently of the name in the picker, request or tool JSON.
  if (profile?.accessSource==='unknown' || profile?.kind==='media') return 'basic'
  if (profile?.provider==='remote') return Object.hasOwn(accessTable,profile.capability)?profile.capability:'medium'
  if (profile?.provider==='directml') return 'basic'
  const file=profile?.provider==='llama' && profile.gguf ? profile.gguf.split(/[\\/]/).pop() : ''
  const name=profile?.model || profile?.name
  const count=profileParameters(profile)
  if (count) return count<7e9?'basic':count>=30e9?'top':'medium'
  if (/deepseek[- ]?v4|qwen4|coder[- ]next/i.test(file+' '+(name||''))) return 'top'
  return 'medium'
}

export function pluginAllowed(profile,id) {
  if(profile?.kind==='media') return false
  const access=accessTable[capability(profile)]
  return access.plugins.includes(id) || access.custom && typeof id==='string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)
}

export function toolAllowed(profile,id,name) {
  return pluginAllowed(profile,id) && typeof name==='string' && name.startsWith(id+'.') &&
    (capability(profile)!=='basic' || basicCommands.has(name))
}

function participants({model,routing}) {
  return (routing?.enabled?[model,routing.analysis,routing.code,routing.vision]:[model]).filter(Boolean)
}

// Bind a submission to the external recipients visible in the sending tab.
// No credentials, paths or prompts. Changing a free fallback plan changes its ID.
export function remoteRecipients({model,routing},pinned=false) {
  if (pinned) return ''
  const roles=routing?.enabled?[model,routing.analysis,routing.code,routing.vision]:[model]
  const targets=roles.map(p=>p?.provider==='remote'?[p.profileId,p.cloudId||'',p.model,!!p.vision,...(p.cloudService?[p.cloudService]:[])]:null)
  return targets.some(Boolean)?JSON.stringify(targets):''
}
export const cloudInUse=config=>participants(config).some(profile=>profile.provider==='remote')
export const localOnlyNotice='Непрерывный режим доступен только локальным моделям.'

export function continuousAllowed(config) {
  const {model}=config
  if (!(model?.model || model?.gguf)) return false
  return participants(config).every(profile=>profile.provider!=='remote' && accessTable[capability(profile)].continuous)
}
