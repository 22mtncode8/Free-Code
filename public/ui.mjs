import { t, locale } from './i18n.mjs'
import { icon } from './icons.mjs'

export { icon }
export const $ = (sel, root = document) => root.querySelector(sel)
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
export const button = (action, symbol, label, id = '', cls = '') => `<button type="button" class="${cls}" data-action="${action}" data-id="${esc(id)}">${symbol ? icon(symbol) : ''}${esc(['preview','open-dir'].includes(action) ? label : t(label))}</button>`
export const ib = (action, symbol, label, id = '') => `<button type="button" class="icon" data-action="${action}" title="${esc(t(label))}" aria-label="${esc(t(label))}" data-id="${esc(id)}">${icon(symbol)}</button>`
export const opt = (arr, value) => arr.map(([k,v]) => `<option value="${esc(k)}" ${value===k?'selected':''}>${esc(t(v))}</option>`).join('')
export const field = (name,label,value='',placeholder='',extra='') => `<label class="field">${esc(t(label))}<input name="${name}" placeholder="${esc(t(placeholder))}" value="${esc(value)}" ${extra}></label>`
export const area = (name,label,value='',rows=5,placeholder='') => `<label class="field">${esc(t(label))}<textarea name="${name}" rows="${rows}" placeholder="${esc(t(placeholder))}">${esc(value)}</textarea></label>`
export const pathField = (name,label,value,kind,ph) => `<div class="path">${field(name,label,value,ph)}${ib('pick','folder','Выбрать',kind+':'+name)}</div>`
export const submit = (label='Сохранить') => `<div class="actions">${button('close','','Отмена','','secondary')}<button class="primary" type="submit">${esc(t(label))}</button></div>`
export const hint = text => '<p class="hint">'+esc(t(text))+'</p>'
export const badge = (symbol,cls) => `<span class="badge ${esc(cls)}">${icon(({'clapperboard':'play','audio-lines':'audio','cube':'box'})[symbol]||symbol,21)}</span>`

const secret = location.hash.slice(1)
if (secret) {
  sessionStorage.setItem('key', secret)
  history.replaceState(null, '', location.pathname)
}
const token = sessionStorage.getItem('key')
export async function post(url, data, signal) {
  const res = await fetch(url, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer '+token }, body: JSON.stringify(data) })
  if (!res.ok) throw Error((await res.json()).error || 'Сбой сервера')
  return res
}
export const api = async (op, payload={}, signal) => (await post('/api', {op, ...payload}, signal)).json()
export async function stream(op, payload, onEvent, signal) {
  const res = await post('/stream', {op, ...payload}, signal)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let rest = '', ended = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const parts = (rest+value).split('\n')
      rest = parts.pop()
      for (const line of parts) {
        const event = JSON.parse(line)
        if (event.type === 'failure') throw Error(event.error)
        if (event.type === 'end') ended = true
        onEvent(event)
      }
    }
    if (!ended) throw Error('Соединение с приложением прервано')
  } finally { await reader.cancel().catch(()=>{}) }
}

export const panel = $('#dialog')
export function modal(title, content, cls='', back='') {
  hideMenu()
  panel.className = cls
  panel.innerHTML = `<div class="dialog-title">${back ? ib(back,'back','Назад') : ''}<h2>${esc(t(title))}</h2>${ib('close','close','Закрыть')}</div><div class="body">${content}</div>`
  if (!panel.open) panel.showModal()
  $('input[autofocus], textarea[autofocus]', panel)?.focus()
}
export function close() { panel.close() }
export function hideMenu() { $('#popover').hidden = true }
export function menu(anchor, content) {
  const el = $('#popover')
  el.innerHTML = content
  el.hidden = false
  const r = anchor.getBoundingClientRect()
  const x = Math.max(8,Math.min(innerWidth - el.offsetWidth - 10, r.left))
  const y = r.bottom + el.offsetHeight + 10 < innerHeight ? r.bottom + 5 : r.top - el.offsetHeight - 5
  el.style.left = x+'px'
  el.style.top = Math.max(y,8)+'px'
  $('button',el)?.focus()
}
let timer
const notice = $('#notice')
panel.addEventListener('close', () => { if (panel.contains(notice)) document.body.append(notice) })
export function notify(message) {
  if (panel.open) panel.append(notice)
  else document.body.append(notice)
  notice.textContent = t(message)
  notice.hidden = false
  clearTimeout(timer)
  timer = setTimeout(()=>{notice.hidden=true},5500)
}
export function failure(e) {
  if (e.name !== 'AbortError') notify(e.message === 'Failed to fetch' ? 'Нет связи с Free Code. Перезапустите приложение.' : e.message)
}
export const shortModel = m => {
  const name = m.provider==='llama' && !m.model ? m.gguf.split(/[\\/]/).pop().replace(/\.gguf$/i,'') : m.model
  return name==='qwen2.5-coder-0.5b-instruct-q4_k_m' ? 'Qwen2.5 Coder 0.5B' : name || t('Выбрать модель')
}
export function fmtSize(bytes,binary=false,upper=false) {
  if (bytes==null) return '—'
  const step=binary?1024:1000
  const units=['byte','kilobyte','megabyte','gigabyte']
  let power=0
  while (power<units.length-1 && bytes>=step**(power+1)) power++
  return new Intl.NumberFormat(locale(),{style:'unit',unit:units[power],
    maximumFractionDigits:power===3?1:0,roundingMode:upper?'ceil':'halfExpand'}).format(bytes/step**power)
}

export function codeBlock(text,language='') {
  return '<div class="code"><div>'+esc(language || t('Код'))+ib('copy-code','copy','Скопировать код')+'</div><pre><code>'+esc(text)+'</code></pre></div>'
}
export function previewText(text) {
  const inline = str => esc(str).replace(/\x60([^\n\x60]+)\x60/g, '<code>$1</code>').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  return text.split('\x60\x60\x60').map((part,i) => {
    if (!(i%2)) return '<div class="prose">'+inline(part.trim()).replace(/^#{1,4} (.+)$/gm,'<b class="heading">$1</b>')+'</div>'
    const line = part.indexOf('\n')
    const language = line < 0 ? '' : part.slice(0,line).trim()
    return codeBlock(part.slice(line+1).trimEnd(),language)
  }).join('')
}
