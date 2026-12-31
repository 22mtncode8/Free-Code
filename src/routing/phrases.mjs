import { splitPath } from '../paths.mjs'

export const quoted = /("[^"\n]*"|«[^»\n]*»|'[^'\n]*'|“[^”\n]*”)/.source
export const named = /("[^"\n]+"|«[^»\n]+»|'[^'\n]+'|“[^”\n]+”|[^\s"'«»“”:,;!?]+)/.source
export const exact = pattern => new RegExp('^'+pattern+'$','iu')

export function unquote(text) {
  return /^("[\s\S]*"|«[\s\S]*»|'[\s\S]*'|“[\s\S]*”)$/u.test(text) ? text.slice(1,-1) : text
}

export function projectPath(token) {
  const path = unquote(token)
  try {
    splitPath(path)
    return path
  } catch { return null }
}
