// Deliberately authored, frozen model responses for two repeatable integration
// tests. These are never imported by the application or the live GGUF run.
export const catalogPrompt='Сделай на React каталог дизайнерского света «Контур» с фильтрами и поиском shadcn.'
export const posterPrompt='Создай автономный сайт — интерактивную афишу фестиваля «Сдвиг» с анимацией, выбором даты и иконкой Lucide ticket.'

export const posterReply=`<!doctype html>
<html lang="ru"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Сдвиг / Искусство движения</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#161028;color:#faf3e6;font:16px/1.35 Arial,sans-serif}
main{max-width:1510px;margin:auto;padding:0 clamp(16px,5.6vw,92px) 28px}
header,footer,.schedule,.program,.selector{display:flex;align-items:center;justify-content:space-between;gap:14px}
header,footer{font:bold 12px/1.35 Arial,sans-serif;letter-spacing:.13em;text-transform:uppercase;padding:24px 0}
header{border-bottom:1px solid #665d79}header b{font-size:20px;letter-spacing:-.03em}
main>section:first-of-type{display:grid;grid-template-columns:52% 48%;align-items:center;position:relative;min-height:clamp(345px,40vw,590px);isolation:isolate}
.kicker{font-weight:bold;letter-spacing:.2em;color:#ff8359;text-transform:uppercase;font-size:13px}
h1{font:900 clamp(80px,12.4vw,186px)/1.08 Arial,sans-serif;letter-spacing:-.046em;text-transform:uppercase;margin:16px 0 24px -.05em}
p{margin:0}.subtitle{font-size:clamp(20px,2.4vw,36px);line-height:1.25;letter-spacing:-.025em;max-width:19ch}
.program b{display:flex;align-items:center;gap:8px}.program b svg{display:block}
.orbit{color:#ff774d;position:absolute;right:-2%;width:52%;height:100%;z-index:-1;overflow:visible}
.orbit g{transform-origin:300px 300px;animation:orbit 32s linear infinite}
.orbit g+g{animation-direction:reverse;animation-duration:19s}
@keyframes orbit{to{transform:rotate(360deg)}}
.schedule{border-top:1px solid #665d79;padding:22px 0;flex-wrap:wrap}
.schedule h2{margin:0;font:700 clamp(20px,2.25vw,32px)/1 Arial;letter-spacing:-.04em}
.selector{gap:6px;flex-wrap:wrap}button{font:700 15px Arial,sans-serif;background:transparent;color:inherit;padding:12px 20px;cursor:pointer;border:1px solid #716581;border-radius:28px}
button[aria-pressed=true],button:hover{background:#ff875e;color:#161028;border-color:#ff875e}button:focus-visible{outline:3px solid white;outline-offset:3px}
.program{color:#161028;background:#c9b8ff;padding:clamp(20px,3vw,42px);position:relative;overflow:hidden}
.program:before,.program:after{position:absolute;background:#161028;content:"";width:20px;height:20px;border-radius:50%;top:calc(50% - 10px);left:-10px}
.program:after{left:auto;right:-10px}.program h3{margin:0 0 5px;font-size:clamp(22px,3.8vw,56px);line-height:1.25;letter-spacing:-.035em}
time{font-size:clamp(20px,3vw,42px);font-weight:bold;line-height:1;letter-spacing:-.045em;white-space:nowrap}
.info{flex:1;padding-inline:clamp(12px,4vw,66px);border-left:2px dashed #705998;margin-left:12px}
footer{letter-spacing:.06em;font-weight:400;font-size:11px}
@media(max-width:720px){header{font-size:10px;padding-block:16px}.kicker{font-size:10px}
main>section:first-of-type{min-height:0;display:block;padding-top:26px}
h1{font-size:22vw;margin:10px 0 16px}.subtitle{font-size:21px}
.orbit{position:relative;display:block;z-index:0;width:min(100%,380px);height:auto;margin:-10px auto 0;right:auto}
.schedule{padding:18px 0}.program{align-items:flex-start;flex-direction:column}.info{margin:0;padding:14px 0 0;border:0;border-top:1px dashed #705998;width:100%}
button{padding:10px 13px;font-size:14px}footer{font-size:10px}}
@media(prefers-reduced-motion:reduce){.orbit g{animation:none}}
</style></head>
<body><main>
<header><b>С/27</b><span>Тула · Завод «Октава»</span><span>18—20.06</span></header>
<section><div><p class="kicker">Три дня / Эксперимент</p><h1>Сдвиг</h1><p class="subtitle">Фестиваль кинетического искусства</p></div>
<svg class="orbit" viewBox="0 0 600 600" aria-hidden="true">
<defs><linearGradient id="warm" x1="0" x2="1" y1="0" y2="1"><stop stop-color="#ffb78e"/><stop offset="1" stop-color="#ff461f"/></linearGradient></defs>
<g fill="none" stroke="url(#warm)" stroke-width="10"><ellipse cx="300" cy="300" rx="115" ry="253" transform="rotate(-44 300 300)"/><ellipse cx="300" cy="300" rx="126" ry="243" transform="rotate(-38 300 300)"/><ellipse cx="300" cy="300" rx="137" ry="233" transform="rotate(-32 300 300)"/><ellipse cx="300" cy="300" rx="148" ry="223" transform="rotate(-26 300 300)"/><ellipse cx="300" cy="300" rx="159" ry="213" transform="rotate(-20 300 300)"/><ellipse cx="300" cy="300" rx="170" ry="203" transform="rotate(-14 300 300)"/><ellipse cx="300" cy="300" rx="181" ry="193" transform="rotate(-8 300 300)"/><ellipse cx="300" cy="300" rx="192" ry="183" transform="rotate(-2 300 300)"/><ellipse cx="300" cy="300" rx="203" ry="173" transform="rotate(4 300 300)"/><ellipse cx="300" cy="300" rx="214" ry="163" transform="rotate(10 300 300)"/><ellipse cx="300" cy="300" rx="225" ry="153" transform="rotate(16 300 300)"/><ellipse cx="300" cy="300" rx="236" ry="143" transform="rotate(22 300 300)"/></g>
<g fill="none" stroke="#cdb9ff" stroke-width="5"><ellipse cx="300" cy="300" rx="45" ry="264" transform="rotate(33 300 300)"/><ellipse cx="300" cy="300" rx="54" ry="264" transform="rotate(38 300 300)"/><ellipse cx="300" cy="300" rx="63" ry="264" transform="rotate(43 300 300)"/><ellipse cx="300" cy="300" rx="72" ry="264" transform="rotate(48 300 300)"/><ellipse cx="300" cy="300" rx="81" ry="264" transform="rotate(53 300 300)"/><ellipse cx="300" cy="300" rx="90" ry="264" transform="rotate(58 300 300)"/></g>
<circle cx="300" cy="300" r="44" fill="#ff875e"/><circle cx="300" cy="300" r="17" fill="#161028"/></svg></section>
<section class="schedule"><h2>Программа</h2><div class="selector" aria-label="Дни фестиваля">
<button type="button" aria-pressed="true" data-date="0">18 июня</button>
<button type="button" aria-pressed="false" data-date="1">19 июня</button>
<button type="button" aria-pressed="false" data-date="2">20 июня</button></div></section>
<section class="program" aria-live="polite"><time>18:30</time><div class="info"><h3>Механика света</h3><p>Инсталляция · Зал 01</p></div><b><span data-fc-icon="ticket"></span>Вход свободный</b></section>
<footer><span>Сдвиг / Кинетика</span><span>Учебная афиша · 2027</span></footer>
</main><script>
const shows=[['18:30','Механика света','Инсталляция · Зал 01'],['16:00','Воздушный чертёж','Мастерская · Цех 02'],['20:00','Петля времени','Перформанс · Двор']]
const controls=document.querySelectorAll('[data-date]')
for(const button of controls)button.addEventListener('click',()=>{
 const i=Number(button.dataset.date)
 for(const other of controls)other.setAttribute('aria-pressed',String(other===button))
 const fields=document.querySelectorAll('.program time,.program h3,.program p')
 fields.forEach((field,k)=>field.textContent=shows[i][k])
 document.querySelector('.program').style.background=['#c9b8ff','#ffc296','#a6ebc9'][i]
})
</script></body></html>`

export const catalogReply=String.raw`import { useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import { Input } from './input.tsx'

const lamps=[
 ['Атлас 01','Настольные','Терракота','14 900','#ae3a21','#f37854'],
 ['Круг 02','Подвесные','Латунь','18 600','#79572c','#ebce92'],
 ['Радиус 03','Напольные','Графит','27 500','#252726','#838781'],
 ['Слой 04','Подвесные','Сосна','21 800','#2e4b40','#839e83'],
 ['Поле 05','Настольные','Кобальт','16 200','#223d7e','#6e93d3'],
 ['Линия 06','Напольные','Бордо','31 400','#651e38','#bc6480']
]
const groups=['Все','Настольные','Подвесные','Напольные']
function Lamp({item,index}){
 const [name,category,color,price,dark,bright]=item
 const fill='url(#shade'+index+')', glow='url(#glow'+index+')'
 const cord=<path d="M160 0V105" stroke="#26211d" strokeWidth="2"/>
 return <article>
 <div className="image"><small>0{index+1}</small><svg viewBox="0 0 320 290" aria-hidden="true">
 <defs>
 <linearGradient id={'shade'+index}><stop stopColor={dark}/><stop offset=".31" stopColor={bright}/><stop offset=".72" stopColor={dark}/><stop offset="1" stopColor="#17120f" stopOpacity=".96"/></linearGradient>
 <radialGradient id={'glow'+index} cy="33%"><stop stopColor="#fff"/><stop offset=".65" stopColor="#fff9dc"/><stop offset="1" stopColor="#ddbe86"/></radialGradient>
 <radialGradient id={'shadow'+index}><stop stopColor="#49311d" stopOpacity=".35"/><stop offset="1" stopColor="#352113" stopOpacity="0"/></radialGradient>
 </defs>
 <ellipse cx="166" cy="248" rx="113" ry="17" fill={'url(#shadow'+index+')'}/>
 {category==='Подвесные'?cord:<g><path d="M160 117V243" stroke={dark} strokeWidth="6"/><ellipse cx="160" cy="242" rx="54" ry="8" fill={fill}/></g>}
 {index===0&&<g><path d="M140 112H180L192 235Q160 248 128 235Z" fill={fill}/><ellipse cx="160" cy="144" rx="101" ry="15" fill={glow}/><path d="M59 144A101 92 0 0 1 261 144Q160 157 59 144" fill={fill}/><path d="M95 89Q123 56 155 59" stroke="#ffe0cc" opacity=".53" strokeWidth="3" fill="none"/></g>}
 {index===1&&<g><circle cx="160" cy="143" r="73" fill={glow}/><path d="M69 134L144 73H176L251 134Q160 158 69 134" fill={fill}/><ellipse cx="160" cy="135" rx="92" ry="8" fill={fill}/></g>}
 {index===2&&<g><path d="M160 243V76L218 45" stroke="#262626" strokeWidth="5" fill="none"/><g transform="rotate(-25 213 73)"><path d="M178 37H248L263 107H163Z" fill={fill}/><ellipse cx="213" cy="107" rx="50" ry="9" fill={glow}/></g></g>}
 {index===3&&<g><circle cx="160" cy="158" r="45" fill={glow}/>{[0,1,2].map(n=><path key={n} d="M41 152Q160 48 279 152Q160 184 41 152" fill={fill} transform={'translate(0 '+(32-n*27)+') translate(160 135) scale('+(1-.17*n)+') translate(-160 -135)'}/>)}</g>}
 {index===4&&<g><rect x="124" y="146" width="72" height="96" rx="9" fill={fill}/><circle cx="160" cy="108" r="76" fill={glow}/></g>}
 {index===5&&<g><path d="M160 239L120 40" stroke={dark} strokeWidth="5"/><path d="M75 41H224L241 98H58Z" fill={fill}/><ellipse cx="149" cy="99" rx="92" ry="7" fill={glow}/></g>}
 </svg></div>
 <div className="copy"><strong>{name}</strong><span>{price} ₽</span></div><p>{category} · {color}</p>
 </article>
}
function App(){
 const [active,setActive]=useState('Все'),[query,setQuery]=useState('')
 const visible=lamps.filter(item=>(active==='Все'||item[1]===active)&&item.join(' ').toLowerCase().includes(query.trim().toLowerCase()))
 return <main>
 <header><b><i/>Контур</b><span>СТУДИЯ СВЕТА / 2027</span></header>
 <section><h1>Тихий свет</h1><p>Шесть предметов из металла и стекла.<br/>Для рабочего стола и вечеров дома.</p></section>
 <div className="tools"><nav aria-label="Категории">{groups.map(group=><button type="button" key={group} data-category={group} aria-pressed={group===active} onClick={()=>setActive(group)}>{group}</button>)}</nav>
 <label><Input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Найти светильник" aria-label="Поиск светильника"/></label></div>
 <div className="count" aria-live="polite">Показано {visible.length} из {lamps.length}</div>
 <div className="catalog">{visible.map(item=><Lamp key={item[0]} item={item} index={lamps.indexOf(item)}/>)}</div>
 {!visible.length&&<p>Совпадений нет. Измените запрос.</p>}
 <footer>Контур — коллекция 01 · Учебный каталог</footer>
 </main>
}
createRoot(document.getElementById('root')).render(<App/>)
`

export const catalogHTML=`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Контур — свет</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f8f6f1;color:#242420;font:16px/1.35 Arial,sans-serif}main{max-width:1450px;padding:0 clamp(16px,5vw,88px);margin:auto}header,section,.copy,.tools,nav,header b{display:flex;align-items:center;justify-content:space-between;gap:12px}header{border-bottom:1px solid #c4bfb4;padding:22px 0}header b{font-size:30px;letter-spacing:-1.6px}header span,.count,small{font-size:11px;letter-spacing:.1em}i{display:inline-block;width:25px;height:25px;border:3px solid;border-radius:50%;box-shadow:inset 4px 0 #242420}h1{font:normal clamp(48px,8vw,118px)/1 Georgia,serif;letter-spacing:-.06em;margin:0}section{padding:clamp(28px,5vw,65px) 0;align-items:end}p{margin:0;color:#595750}section p{padding:0 12px 7px 0;line-height:1.55}.tools,nav{flex-wrap:wrap}nav{justify-content:start;gap:7px}button,input{font:inherit;color:inherit;background:transparent;padding:11px 17px;border-radius:28px;border:1px solid #c4bfb4}button{cursor:pointer}input{width:100%;max-width:100%;border-radius:0;border-width:0 0 1px;padding-inline:0}input::placeholder{color:#595750}button[aria-pressed=true],button:hover{background:#242420;color:white;border-color:#242420}:focus-visible{outline:3px solid #99502f;outline-offset:3px}.count{margin:22px 0 12px;text-transform:uppercase}.catalog{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:36px 22px}.image{background:#eeeae2;position:relative;overflow:hidden}svg{width:100%;display:block;transition:transform .35s ease}article:hover svg{transform:scale(1.05)}small{position:absolute;left:16px;top:15px}.copy{padding:14px 0 4px;line-height:1.35}.copy strong{font-size:21px;letter-spacing:-.03em}.copy span{white-space:nowrap}article p{font-size:14px}footer{margin-top:42px;padding:22px 0;border-top:1px solid #c4bfb4;font-size:13px}
@media(max-width:850px){.catalog{grid-template-columns:repeat(2,minmax(0,1fr))}section{align-items:start;flex-direction:column}.tools label{width:100%}}
@media(max-width:520px){header b{font-size:23px}header span{font-size:9px}.catalog{grid-template-columns:1fr}button{font-size:13px;padding:10px 12px}section p{font-size:14px}.image svg{height:248px}nav{gap:6px}.copy strong{font-size:20px}}
@media(prefers-reduced-motion:reduce){svg{transition:none}}
</style></head><body><div id="root"></div><script type="module" src="./src/main.jsx"></script></body></html>`
