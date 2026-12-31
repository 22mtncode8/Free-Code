// The same policy gates the picker, tool discovery and execution. Keep the
// installed set intact when a user temporarily selects a smaller model.
export const basicPlugins = ['terminal','code','files','desktop','web']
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

export function capability(profile) {
  if (profile?.provider==='remote') return profile.capability || 'medium'
  if (profile?.provider==='directml') return 'basic'
  const file=profile?.provider==='llama' && profile.gguf ? profile.gguf.split(/[\\/]/).pop() : ''
  const name=profile?.model || profile?.name
  const count=profile?.parameterCount || parameterCount(file) || parameterCount(name)
  if (count) return count<7e9?'basic':count>=30e9?'top':'medium'
  if (/deepseek[- ]?v4|qwen4|coder[- ]next/i.test(file+' '+(name||''))) return 'top'
  return profile?.capability || 'medium'
}

export function pluginAllowed(profile,id) {
  return capability(profile)!=='basic' || basicPlugins.includes(id)
}

export function continuousAllowed({model,routing}) {
  if (!(model?.model || model?.gguf)) return false
  return [model,...(routing?.enabled?[routing.analysis,routing.code,routing.vision]:[])]
    .filter(Boolean).every(profile=>capability(profile)!=='basic')
}
