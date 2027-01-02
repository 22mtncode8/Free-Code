import { illustration } from './art.mjs'
import { styles } from './styles.mjs'

const html=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const words={
  ru:{all:'Все',menu:'Меню',studio:'Услуги',portfolio:'Проекты',view:'Смотреть',pick:'Мой выбор',total:'Итого',top:'Наверх',
    empty:'Здесь появятся выбранные блюда. Нажмите «+» рядом с блюдом в меню.',local:'Выбор хранится на этой странице. Заказ в ресторан не отправляется.',close:'Закрыть',add:'Добавить',remove:'Убрать'},
  en:{all:'All',menu:'Menu',studio:'Services',portfolio:'Projects',view:'View',pick:'My selection',total:'Total',top:'Back to top',
    empty:'Pick a dish from the menu with the + button.',local:'This list stays on the page. It does not send an order.',close:'Close',add:'Add',remove:'Remove'}
}
const mark='<svg aria-hidden="true" width="36" height="36" viewBox="-20 -20 40 40" fill="currentColor">'+
  Array.from({length:10},(_,i)=>'<ellipse cy="-11" ry="8" rx="3.3" transform="rotate('+36*i+')"/>').join('')+'<circle r="4"/></svg>'
const down='<svg aria-hidden="true" width="19" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M10 1v17m-7-7 7 7 7-7"/></svg>'

// Only this fixed handler is included in the exported document. Generated
// copy appears exclusively as escaped markup, never as JavaScript or HTML.
function controls(all) {
  const filters=all('[data-filter]'), cards=all('.entry')
  for (const button of filters) button.addEventListener('click',()=>{
    for (const item of filters) item.setAttribute('aria-pressed',String(item===button))
    for (const card of cards) card.hidden=button.dataset.filter!=='all' && card.dataset.group!==button.dataset.filter
  })
}

function selection(all) {
  const cards=all('.entry')
  const panel=document.querySelector('dialog')
  const quantities=cards.map(()=>0)
  const lang=document.documentElement.lang
  const money=n=>new Intl.NumberFormat(lang,{style:'currency',currency:lang==='ru'?'RUB':'USD',maximumFractionDigits:0}).format(n)
  // Keep the editable name and unit price in one place, in the menu itself.
  const total=document.querySelector('#total')
  const prices=cards.map((card,i)=>{
    const name=card.querySelector('h3').textContent
    const amount=card.querySelector('.price').textContent.replace(/[₽$\s]/g,'')
    const price=Number(lang==='ru'?amount.replace(',','.'):amount.replaceAll(',',''))
    const picker=card.querySelector('.pick')
    for (const button of picker.querySelectorAll('button')) button.setAttribute('aria-label',button.getAttribute('aria-label')+' '+name)
    const line=document.createElement('div')
    line.className='line'
    line.id='choice-'+i
    const title=document.createElement('strong')
    title.textContent=name
    const row=document.createElement('div')
    row.className='row'
    const subtotal=document.createElement('span')
    subtotal.className='price'
    row.append(title,subtotal)
    line.append(row,picker.cloneNode(true))
    total.before(line)
    return price
  })
  function refresh() {
    const count=quantities.reduce((a,b)=>a+b,0)
    document.body.classList.toggle('has-items',count>0)
    document.querySelector('#count').textContent=count
    document.querySelector('#empty').hidden=count>0
    total.hidden=!count
    total.querySelector('output').textContent=money(prices.reduce((sum,price,i)=>sum+price*quantities[i],0))
    quantities.forEach((value,i)=>{
      const row=document.querySelector('#choice-'+i)
      row.hidden=!value
      row.querySelector('.price').textContent=money(prices[i]*value)
      for (const box of all('[data-item="'+i+'"]')) {
        box.querySelector('span').textContent=value
        box.querySelector('[data-step="-1"]').disabled=value===0
        box.querySelector('[data-step="1"]').disabled=value>=99
      }
    })
  }
  for (const button of all('[data-step]')) button.addEventListener('click',()=>{
    const index=Number(button.parentElement.dataset.item)
    quantities[index]=Math.min(99,Math.max(0,quantities[index]+Number(button.dataset.step)))
    refresh()
    if (panel.open && !quantities[index]) panel.querySelector('.close').focus()
  })
  document.querySelector('#show').addEventListener('click',()=>panel.showModal())
  panel.querySelector('.close').addEventListener('click',()=>panel.close())
  refresh()
}

export function renderLanding(data,{kind,lang,motif}) {
  const w=words[lang], menu=kind==='menu', heading=w[kind]
  const brand=html(data.brand)
  const parts=data.brand.trim().split(/\s+/)
  const long=parts.some(part=>part.length>8) || data.brand.length>17
  const title=parts.length<2?brand:html(parts.slice(0,-1).join(' '))+' <span>'+html(parts.at(-1))+'</span>'
  const groups=[...new Set(data.items.map(item=>item.group))]
  const filters=groups.length>1?`<div class="tools" role="group" aria-label="${heading}">
    <button class="chip" data-filter="all" aria-pressed="true">${w.all}</button>
    ${groups.map((group,i)=>`<button class="chip" data-filter="${i}" aria-pressed="false">${html(group)}</button>`).join('\n    ')}
  </div>`:''
  const picker=i=>`<div class="pick" data-item="${i}">
    <button type="button" data-step="-1" aria-label="${w.remove}" disabled>−</button>
    <span aria-live="polite">0</span>
    <button type="button" data-step="1" aria-label="${w.add}">+</button>
  </div>`
  const money=price=>new Intl.NumberFormat(lang,{style:'currency',currency:lang==='ru'?'RUB':'USD',maximumFractionDigits:0}).format(price)
  const items=data.items.map((item,i)=>`<article class="entry" data-group="${groups.indexOf(item.group)}">
    <div class="num">${String(i+1).padStart(2,'0')} &nbsp; / &nbsp; ${html(item.group)}</div>
    <div class="row"><h3>${html(item.name)}</h3>${menu?'<span class="price">'+money(item.price)+'</span>':''}</div>
    <p>${html(item.description)}</p>${menu?picker(i):''}
  </article>`).join('\n  ')
  const dialog=menu?`<dialog aria-labelledby="pick-title">
  <div class="row"><h2 id="pick-title">${w.pick}</h2><button class="close" aria-label="${w.close}">×</button></div>
  <p id="empty">${w.empty}</p>
  <div hidden class="row total" id="total">${w.total}<output></output></div>
  <p><small>${w.local}</small></p>
</dialog>`:''
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${brand} — ${html(data.category)}</title>
<meta name="description" content="${html(data.intro)}">
<style>${styles}</style>
</head>
<body class="${motif}" id="top">
<header class="wrap">
  <a href="#top" class="logo">${mark}${brand}</a>
  <nav><a ${menu?'class="selection-link" ':''}href="#collection">${heading}</a>
  ${menu?`<button class="chip" id="show" aria-haspopup="dialog">${w.pick} <b id="count" aria-live="polite">0</b></button>`:''}</nav>
</header>
<main class="wrap">
  <section class="hero">
    <div><p class="kicker">${html(data.category)}</p>
    <h1${long?' class="long"':''}>${title}</h1>
    <p class="intro">${html(data.intro)}</p>
    <a class="cta" href="#collection">${w.view} ${heading.toLowerCase()} ${down}</a></div>
    <div class="art">${illustration(motif)}</div>
  </section>
  <section id="collection" aria-labelledby="section-title">
    <div class="title"><h2 id="section-title">${heading}</h2>${filters}</div>
    <div class="list">
      ${items}
    </div>
  </section>
</main>
<footer class="wrap"><span>${brand}</span><a href="#top">${w.top} ↑</a></footer>
${dialog}
<script>
const all=selector=>Array.from(document.querySelectorAll(selector))
; (${controls})(all)
${menu?'; ('+selection+')(all)':''}
</script>
</body>
</html>`
}
