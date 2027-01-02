import { posix } from 'node:path'
import { readSmall, splitPath } from './paths.mjs'
import { check } from './validate.mjs'

const extensions = ['js','jsx','ts','tsx','mjs','cjs','mts','cts']
const script = /\.(?:jsx?|tsx?|[cm][jt]s)$/i
const html = /\.html?$/i
const excluded = /^(?:\.|node_modules$|bower_components$|third[-_]?party$|dist$|build$|coverage$|backups?$|profiles?$|private$|keys?$)/i
const sensitive = /(?:^|[-_./ ])(?:env|secrets?|credentials?|private[-_]?keys?|service[-_]?account|id_rsa|tokens?|passwords?|api[-_]?keys?|keystore|cookies?|npmrc|vendors?|min|bundle|generated)(?:[._ /-]|$)/i

function allowed(name) {
  return !sensitive.test(name) && !splitPath(name).some(part=>excluded.test(part))
}

function* imports(text) {
  // Skip comments and quoted literals before matching literal module specifiers.
  const pattern = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\[\s\S]|[^`\\])*`|\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)["']([^"'\r\n]+)["']/g
  for (const [,ref] of text.matchAll(pattern)) {
    if (ref && /^(?:\.\.?|@)?\//.test(ref)) yield ref
  }
}

function* styles(text) {
  for (const [,ref] of text.matchAll(/\/\*[\s\S]*?(?:\*\/|$)|@import\s+(?:url\(\s*)?["']?([^\s"') ;]+)/gi)) {
    if (ref) yield ref
  }
}

function* references(name,text) {
  if (script.test(name)) return yield* imports(text)
  if (!html.test(name)) return yield* styles(text)
  if (/(?:^|\/)public\/index\.html$/i.test(name)) yield '../src/index'
  const tags = /<!--[\s\S]*?(?:-->|$)|<(link|script|style)\b([^<>]*)>/gi
  const closing = {script:/<\/script\s*>/gi,style:/<\/style\s*>/gi}
  let match
  while ((match=tags.exec(text))) {
    const tag = match[1]?.toLowerCase()
    if (!tag) continue
    const attr = tag==='link' ? /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
      : /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
    const ref = match[2].match(attr)?.slice(1).find(Boolean)
    if (tag==='link') {
      if (ref && /\.(?:css|[cm]?[jt]sx?)(?:[?#]|$)/i.test(ref)) yield ref
      continue
    }
    if (ref) yield ref
    const end = closing[tag]
    end.lastIndex = tags.lastIndex
    const close = end.exec(text)
    if (!close) break
    const body = text.slice(tags.lastIndex,close.index)
    tags.lastIndex = end.lastIndex
    if (!ref) yield* tag==='style' ? styles(body) : imports(body)
  }
}

function candidates(name,ref,root) {
  const file = ref.split(/[?#]/,1)[0]
  if (!file || file.length>2048 || file.startsWith('//') || /[:\\%]/.test(file)) return []
  let target
  if (file.startsWith('/') || file.startsWith('@/')) {
    const local = posix.normalize(file.slice(file.indexOf('/')+1))
    if (local==='..' || local.startsWith('../') || local.startsWith('/')) return []
    target = posix.join(root,file.startsWith('@/') ? 'src' : '.',local)
  } else target = posix.join(posix.dirname(name),file)
  if (script.test(target) || /\.css$/i.test(target)) return [target]
  if (posix.extname(target)) return []
  return [target,target+'/index'].flatMap(base=>extensions.map(ext=>base+'.'+ext))
}

export async function siteSources(ctx,entry) {
  entry = splitPath(entry).join('/')
  check(allowed(entry) && (html.test(entry) || script.test(entry) || /\.css$/i.test(entry)), 'Укажите исходный файл сайта')
  const root = html.test(entry) ? posix.dirname(entry.replace(/(^|\/)public\/index\.html$/i,'$1index.html'))
    : entry.match(/^((?:.*\/)?)src\//)?.[1] ?? posix.dirname(entry)
  const sources = new Map()
  const tried = new Set()
  let remaining = 1024 * 1024
  const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})

  async function include(name) {
    ctx.signal?.throwIfAborted()
    if (tried.has(name)) return sources.has(name)
    tried.add(name)
    try {
      if (!allowed(name)) return false
      const data = await readSmall(await ctx.input(name),Math.min(remaining,256*1024))
      check(!data.includes(0),'Выберите текстовый файл UTF-8')
      remaining -= data.length
      sources.set(name,decoder.decode(data))
      return true
    } catch (error) {
      if (name===entry) throw error
      return false
    }
  }

  await include(entry)
  // Map iteration visits newly appended dependencies in discovery order.
  for (const [name,text] of sources) {
    for (const ref of references(name,text)) {
      for (const candidate of candidates(name,ref,root)) {
        if (sources.size>=64 || tried.size>=512 || !remaining) return sources
        if (await include(candidate)) break
      }
    }
  }
  return sources
}
