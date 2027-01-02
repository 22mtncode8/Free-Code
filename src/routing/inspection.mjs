import { exact, named, projectPath } from './phrases.mjs'

// These shortcuts take exactly one argument. Broader requests still go to
// the agent. Availability and permissions are checked again at execution.
const symbol=/^(?:найди (?:символ|определение|объявление|использования)|find (?:symbol|definition of|references to)) ([\p{L}_$][\p{L}\d_$]{0,99})$/iu
const routes=[
  ['navigator.outline',exact('(?:покажи (?:структуру|символы|объявления) (?:файла |в )?|show (?:file )?outline (?:of )?)'+named),/\.[a-z\d]{1,10}$/i],
  ['quality.check',exact('(?:проверь (?:код|синтаксис) (?:файла |в )?|check (?:code|syntax) (?:of )?)'+named),/\.(?:html?|[cm]?js|json)$/i],
  ['layout.check',exact('(?:проверь (?:в[её]рстку|адаптивность) (?:сайта |страницы |файла )?|check (?:responsive )?layout (?:of )?)'+named),/\.html$/i]
]

export function inspectionRequest(text) {
  const task=text.trim().replace(/[.!]$/,'')
  const id=symbol.exec(task)
  if (id) return {tool:'navigator.find',args:{query:id[1]}}
  for (const [tool,pattern,extension] of routes) {
    const match=pattern.exec(task)
    const path=match && projectPath(match[1])
    if (path && extension.test(path)) return {tool,args:{path}}
  }
  return null
}
