import { compileReactSources } from './design-sources/react.mjs'
import { locks } from './design-sources/resources.mjs'
import { check } from './validate.mjs'
import { artworkScript } from './react-artwork.mjs'

const escape=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('"','&quot;').replaceAll("'",'&#39;')
const invalidImport='Разрешены только начальные статические импорты из react и react-dom/client.'

// Deliberately narrow input grammar. Consume the import prologue rather
// than trying to strip strings or evaluate expressions in untrusted JSX.
function checkEntry(source) {
  check(typeof source==='string' && source.trim() && source.isWellFormed() &&
    !source.includes('\0') && Buffer.byteLength(source)<=131072,'Нужен непустой JSX до 128 КиБ.')
  const header=/^import\s+((?:[\w$]+\s*,\s*)?(?:\{[\w$,\s]*\}|\*\s+as\s+[\w$]+)|[\w$]+)\s+from\s+(['"])(react|react-dom\/client)\2\s*;?/
  let rest=source.trimStart(),client=false
  for (let i=0;i<8;i++) {
    const match=header.exec(rest)
    if (!match) break
    if (match[3]==='react-dom/client') client=true
    rest=rest.slice(match[0].length).trimStart()
  }
  // The bundler can also resolve JSX pragma imports, source maps and assets.
  check(client && !/\b(?:require|import|export)\b|\\u(?:\{|[a-f\d]{4})|@jsx|sourceMappingURL\s*=/i.test(rest),invalidImport)
  check(/\bcreateRoot\s*\(/.test(rest) && /\.render\s*\(/.test(rest) &&
    /\bdocument\s*\.\s*(?:getElementById\s*\(\s*(['"])root\1|querySelector\s*\(\s*(['"])#root\2)\s*\)/.test(rest),
    'Подключите createRoot к элементу #root и вызовите render.')
  const resources=rest.replace(/\sxmlns(?::xlink)?=["']http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink)["']/g,'')
    .replace(/\burl\(\s*['"]?(?:#|data:)/gi,'')
  check(!/\b(?:https?|file|wss?):|(?:["'(\x60]\s*\/\/)|\b(?:fetch|WebSocket|EventSource|XMLHttpRequest|sendBeacon|importScripts)\s*\(|<\s*(?:script|iframe|object|embed|link|base)\b|@import\b|\burl\(|\s(?:src|srcSet|poster|href)\s*=\s*(?!\s|['"](?:#|data:))/iu.test(resources),
    'Сделайте страницу автономной. Уберите внешние ресурсы и сетевые обращения.')
  return {imports:source.slice(0,source.length-rest.length),body:rest}
}

export function assertReactEntry(source) {
  try { return checkEntry(source) }
  catch(error) { throw Object.assign(error,{code:'REACT_SOURCE'}) }
}

// esbuild's automatic JSX runtime does not define the React namespace.
// Only fix an absent React hook import for a freshly generated entry,
// before showing the exact source to the user. Never modify a project file.
export function prepareGeneratedReact(source) {
  const {imports,body}=assertReactEntry(source)
  if (/\bReact\b/.test(imports) || /\b(?:const|let|var|function|class)\s+React\b|\bReact\s*=(?!=)/.test(body) ||
      !/(?:^|[=(:,;>{\[])\s*React\.use[A-Z]\w*\s*\(/m.test(body)) return source
  const corrected='import * as React from "react";\n'+source
  assertReactEntry(corrected)
  return corrected
}

export async function reactBundle({source,lang='ru',title='React',signal,assertSiteAccess}) {
  signal.throwIfAborted()
  assertReactEntry(source)
  check(typeof lang==='string' && lang.length<=32 && typeof title==='string' && title.length<=200 &&
    !/[\u0000-\u001f]/.test(lang+title),'Проверьте язык и название страницы.')
  const html='<!doctype html><html lang="'+escape(lang)+'"><head><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escape(title)+'</title>'+
    // Keep borders and padding inside a declared width, including 100% inputs.
    // These zero-specificity defaults leave the generated design in control.
    '<style>:where(*,*::before,*::after){box-sizing:border-box}:where(body){margin:0}'+
    ':where(input,textarea,select,button){max-width:100%}</style>'+
    '</head><body><div id="root"></div>'+artworkScript(source)+
    '<script type="module" src="./main.jsx"></script></body></html>'
  assertSiteAccess()
  let result
  try {
    result=await compileReactSources(new Map([['main.jsx',source],['index.html',html]]),locks.react,{signal,assertSiteAccess,compactBundle:true})
  } catch (error) {
    signal.throwIfAborted()
    assertSiteAccess()
    if (error.blocked) throw error
    if (/Access is denied|EACCES|EPERM/i.test(error.message))
      throw Error('Сборка React не получила доступ к временной папке. Проверьте права на запуск сборщика.')
    if (/npm|esbuild|зависимости компонента/i.test(error.message) && !/Сборка React не удалась/.test(error.message))
      throw Error('Не удалось подготовить React. Проверьте npm, esbuild и подключение к сети.')
    const position=/\bmain\.jsx:(\d{1,6}):(\d{1,6}):/.exec(error.message)
    const at=position?' Строка '+position[1]+', столбец '+(+position[2]+1)+'.':''
    const failure=Error('Не удалось собрать React. Проверьте синтаксис JSX и импорты.'+at)
    if(position)failure.code='REACT_SOURCE'
    throw failure
  }
  signal.throwIfAborted()
  assertSiteAccess()
  const {files,notices}=result
  const preview=files.get('preview.html')
  const credit='<template id="fc-design-notices">THIRD_PARTY_NOTICES\n'+escape(notices)+'</template>'
  files.set('preview.html',preview.replace(/<\/body><\/html>$/,()=>credit+'</body></html>'))
  files.set('THIRD_PARTY_NOTICES',notices+'\n')
  return files
}
