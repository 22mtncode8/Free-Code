import { languages } from './languages.mjs'
import { queueStrings } from './queue-strings.mjs'
import { forgeStrings } from './forge-strings.mjs'
import { catalogLanguages } from './catalog-languages.mjs'
import { strings } from './strings.mjs'
import { projectStrings } from './project-strings.mjs'
import { pluginStrings } from './plugin-strings.mjs'
import { preferenceStrings } from './preference-strings.mjs'
import { setupStrings } from './setup-strings.mjs'
import { modelStrings } from './model-strings.mjs'
import { modelDiagnostic, modelFeatureStrings } from './model-feature-strings.mjs'
import { videoStrings } from './video-strings.mjs'
import { apiStrings } from './api-strings.mjs'
import { hubStrings } from './hub-strings.mjs'
import { updateStrings } from './update-strings.mjs'
import { studioStrings } from './studio-strings.mjs'
import { visitorStrings } from './visitor-strings.mjs'

const locales = languages.filter(([code])=>code!=='auto' && code!=='custom')
export const interfaceStrings = [...forgeStrings,...queueStrings,...pluginStrings,...projectStrings,...preferenceStrings,...setupStrings,...modelStrings,...videoStrings,...apiStrings,...hubStrings,...visitorStrings,...studioStrings,...updateStrings,...strings]
interfaceStrings.unshift(...modelFeatureStrings(locales))
const dictionary = new Map(interfaceStrings.map(row=>[row[0], row]))
let index = 0

export function languageFor(config, system = globalThis.navigator?.languages || []) {
  let language = config.responseLanguage
  const supported = code=>locales.some(([id])=>id===code)
  if (language==='auto') return system.map(locale=>locale.toLowerCase().split('-')[0]).find(supported)||'ru'
  if (language==='custom') {
    const name = config.customLanguage?.trim().toLowerCase()
    const russian = new Intl.DisplayNames(['ru'],{type:'language'})
    language = locales.find(([id,label,en])=>[id,label,en,russian.of(id)].some(s=>s.toLowerCase()===name))?.[0]
    if (!language) return languageFor({responseLanguage:'auto'},system)
  }
  return supported(language) ? language : 'ru'
}

export function locale() { return locales[index][0] }
export function t(source) {
  if (!index || !source) return source
  const row = dictionary.get(source)
  if (!row && typeof source==='string') {
    const drawing=/^(Рисую иллюстрацию для сайта) · фигур (\d+)$/.exec(source)
    if (drawing) return t(drawing[1])+' · '+t('фигур {n}').replace('{n}',drawing[2])
    return modelDiagnostic(source,t) || source
  }
  return row?.[index] || row?.[1] || source
}
export function catalogText(id,fallback) {
  return catalogLanguages[locale()]?.[id] || t(fallback)
}

const bindings = []
// Capture labels once, before the first render. Never translate arbitrary chat
// messages, file contents, project names, model output or text typed into a form.
export function bindShell(root) {
  const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
  for (let node=walker.nextNode();node;node=walker.nextNode()) {
    const original = node.textContent, label=original.trim()
    if (dictionary.has(label)) bindings.push(()=>{node.textContent=original.replace(label,()=>t(label))})
  }
  for(const el of root.querySelectorAll('[title],[aria-label],[placeholder]')) {
    for(const attr of ['title','aria-label','placeholder']) {
      const label=el.getAttribute(attr)
      if (label && dictionary.has(label)) bindings.push(()=>el.setAttribute(attr,t(label)))
    }
  }
}

export function setLanguage(config,system) {
  const id = languageFor(config,system)
  const changed = locale()!==id
  index = locales.findIndex(row=>row[0]===id)
  if (globalThis.document) {
    document.documentElement.lang=id
    document.documentElement.dir=id==='ar'?'rtl':'ltr'
    for (const apply of bindings) apply()
  }
  return changed
}
