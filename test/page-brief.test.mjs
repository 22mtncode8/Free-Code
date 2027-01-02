import test from 'node:test'
import assert from 'node:assert/strict'
import { pageBriefHints } from '../src/diagnostics/page-brief.mjs'
import { reviewFile, verifyGenerated } from '../src/generated-file.mjs'
import { settings } from '../src/settings.mjs'

const task='Создай сайт театра «Линия» с афишей'
const buttons='<h3>Дни</h3><button data-d="1">Среда</button><button data-d="2">Четверг</button>'
const groups='<nav class="mini">'+buttons+'</nav>\n<nav class="week">'+buttons+'</nav>'
const css='.week{display:flex}.mini{display:none}@media (max-width:640px){.mini{display:grid}}'
const page=(body,styles=css,title='Театр Линия')=>'<!doctype html><html lang="ru">\n<head><meta name="viewport" content="width=device-width"><title>'+title+'</title><style>'+styles+'</style></head>\n<body>\n'+body+'\n</body></html>'
const codes=(content,request=task)=>pageBriefHints(content,request).map(h=>h.code)

test('a requested data filter cannot consist solely of inert links; CSS, native and scripted actions may be valid',()=>{
  const task='Создай сайт книжного магазина. Нужен фильтр по категориям.'
  const menu='<a href="#all">Все</a><a href="#paper">Бумажные</a><a href="#audio">Аудио</a>'
  assert.ok(codes(page(menu),task).includes('missing-switch'))
  assert.ok(!codes(page(menu),'Создай сайт с оглавлением').includes('missing-switch'))
  for (const body of [menu+'<script>document.onclick=filter</script>','<input type="radio" name="category">'+menu,
    '<a href="paper.html">Бумажные</a><a href="audio.html">Аудио</a>',menu+'<details><summary>Аудио</summary></details>']) {
    assert.ok(!codes(page(body),task).includes('missing-switch'),body)
  }
  assert.ok(!codes(page(menu,':target{display:block}'),task).includes('missing-switch'))
})

test('static redesigns flag a renamed item or a lost occurrence of the same price and let the reviewer see the reference as data',async()=>{
  const task='Создай сайт книжного магазина. Другой дизайн с нуля.'
  const copy=JSON.stringify(['Иней','390 ₽','Лёд','390 ₽'])
  const design={note:'Крупные названия',copy}
  const original=page('<h2>Иней</h2><p>390 ₽</p><h2>Лёд</h2><p>390 ₽</p>')
  const draft=original.replace('Иней','Зима').replace('390 ₽','300 ₽')
  const hints=html=>pageBriefHints(html,task,design).map(h=>h.code)
  assert.ok(hints(draft).includes('copy-changed'))
  assert.ok(hints(original.replace('390 ₽','300 ₽')).includes('copy-changed'))
  assert.ok(!hints(original.replace('Иней','ИНЕЙ').replace('390 ₽','390&nbsp;₽')).includes('copy-changed'))
  assert.ok(!hints(original.replace('Иней','<b>Иней</b>')).includes('copy-changed'))
  assert.ok(!codes(draft,task).includes('copy-changed'))
  let context
  const result=await verifyGenerated({path:'index.html',content:draft,task,design,
    config:settings({effort:'max',model:{provider:'llama',context:8192}}),standalone:true,
    send:()=>{},signal:new AbortController().signal,unwrap:x=>x,generate:async(_,messages)=>{
      context=messages
      return JSON.stringify({edits:[{before:'Зима',after:'Иней'},{before:'300 ₽',after:'390 ₽'}]})
    }})
  assert.equal(result.content,original)
  assert.doesNotMatch(context[0].content,/Иней/)
  assert.match(context[1].content,/Иней/)
})

const poster='Создай сайт выставки современной керамики «Тихая форма». Покажи крупную фотографию керамики, даты с 10 по 26 марта, часы работы с 11 до 20 и адрес галереи на Садовой, 12.'
const fields='<div class="controls">\n<label for="date">Дата</label>\n<input type="date" id="date" name="date">\n'+
  '<label for="time">Часы работы</label>\n<select id="time" name="time"><option value="11-20">11:00 — 20:00</option></select>\n'+
  '<label for="address">Адрес</label>\n<input type="text" id="address" name="address" value="г. Москва, Садовая, 12">\n</div>'
const info=(content=fields,style='')=>page('<h1>Тихая форма</h1>\n'+content,style,'Тихая форма')

test('a request to display fixed details must not become an editor for those details',()=>{
  const source=info(fields+'<div>Выберите дату и время, чтобы увидеть детали.</div><script>dateInput.addEventListener("input", updateArt)</script>')
  for (const title of ['«Тихая форма»','„Тихая форма“','"Тихая форма"']) {
    const hints=pageBriefHints(source,poster.replace('«Тихая форма»',title))
    assert.deepEqual(hints.map(h=>h.code),['editable-facts'])
    assert.equal(hints[0].line,7)
    assert.match(hints[0].message,/visible text/i)
  }
  const tickets=info('<section><label>Date</label><input type="date"><label>Price</label><input type="number" value="25"></section>')
  assert.deepEqual(codes(tickets,'Build a gig website. Display the date June 24 and price $25.'),['editable-facts'])
})

test('intentional controls, hidden fields and ambiguous cases are left alone',()=>{
  for (const extra of ['Нужна форма записи.', 'Добавь поиск и фильтрацию.', 'Предусмотри бронирование.',
    'С выбором даты.', 'С калькулятором.', 'Интерактивная страница.', 'Добавь подписку.', 'Посетитель выберет дату.',
    'Add a booking form.', 'Include a time picker.', 'Let visitors select a date.', 'Include search filters.',
    'Build an interactive price calculator.', 'Visitors can subscribe.']) {
    assert.deepEqual(codes(info(),poster+' '+extra),[],extra)
  }
  for (const content of ['<form>'+fields+'</form>',fields+'<button type="submit">Выбрать</button>',
    fields.replaceAll('<input ','<input readonly '),fields.replaceAll('<input ','<input disabled '),
    '<fieldset disabled>'+fields+'</fieldset>',fields.replace(/type="(?:date|text)"/g,'type="hidden"'),
    fields.replace(/type="(?:date|text)"/g,'type="range"'),fields.replace('class="controls"','hidden'),
    fields.replace('class="controls"','style="display:none"'),'<input type="date"><input type="email">',
    '<label>Дата</label><input type="date"><label>Дата</label><input type="date">',
    '<p>10–26 марта, 11:00–20:00, Садовая, 12</p>'+fields,
    '<script>const text='+JSON.stringify(fields)+'</script>','<!--'+fields+'-->']) {
    assert.deepEqual(codes(info(content),poster),[],content)
  }
  assert.deepEqual(codes(info(fields,'.controls{display:none}'),poster),[])
  assert.deepEqual(codes(info(),'Создай сайт выставки «Тихая форма». Покажи даты и часы работы.'),[])
})

test('a single requested name used only in the browser tab should be visible on a new site',()=>{
  assert.deepEqual(codes(page('<h2>Афиша</h2>')),['name-only-in-title'])
  assert.deepEqual(codes(page('Дни','','North — festival'),'Build a festival website called "North"'),['name-only-in-title'])
  for (const body of ['<h1>ЛИНИЯ</h1>','<h1>Театр <em>Линия</em></h1>',
    '<script>document.body.innerText=document.title</script>','<script>title.textContent="Линия"</script>']) {
    assert.deepEqual(codes(page(body)),[],body)
  }
  for(const request of ['Сделай сайт с афишей','Сделай сайт «Линия» и «Точка»',
    'Сайт театра «Линия», название только во вкладке','Напиши статью про «Линия»'])
    assert.deepEqual(codes(page('<p>Расписание</p>'),request),[],request)
  assert.deepEqual(codes(page('Зал',css,'Афиша')),[])
  assert.deepEqual(codes(page('Линиями отмечен маршрут')),['name-only-in-title'])
})

test('a brand stays distinct from quoted controls and instructional captions are diagnosed separately',()=>{
  const task='Создай сайт студии «Сумерки». Ползунок «Скорость» меняет движение, кнопка «Вернуть» сбрасывает скорость.'
  const body='<h1>SUMERKI</h1>\n<label for="speed">Ползунком регулировать скорость</label>\n'+
    '<input type="range" id="speed">\n<button id="go">Кнопкой вернуть настройки</button>'
  const html=page(body,'','Сумерки — студия')
  const hints=pageBriefHints(html,task)
  assert.deepEqual(hints.map(h=>[h.code,h.line]),[['name-only-in-title',3],['control-caption',5],['control-caption',7]])
  assert.match(hints[1].message,/slider/i)
  assert.match(hints[2].message,/button/i)
  const fixed=body.replace('SUMERKI','СУМЕРКИ').replace('Ползунком регулировать скорость','Скорость').replace('Кнопкой вернуть настройки','Вернуть')
  assert.deepEqual(codes(page(fixed,'','Сумерки'),task),[])
  assert.deepEqual(codes(page('<h1>Эфир</h1>','','Эфир'),'Создай сайт с кнопкой «Эфир»'),[])
  const english='Build a website called “West”. Add a slider labeled "Size" and a button "Restore".'
  const inputs='<label for="x">Use the slider to control size</label><input id="x" type="range"><button>Click the button to restore settings</button>'
  assert.deepEqual(codes(page(inputs,'','West'),english),['name-only-in-title','control-caption','control-caption'])
})

test('quoted controls skip dynamic, hidden, ambiguous and unrelated captions',()=>{
  const task='Создай сайт с кнопкой «Применить» и ползунком «Размер».'
  const button='<button>Кнопкой применить изменения</button>'
  const range='<label for="x">Ползунком менять размер</label><input id="x" type="range">'
  for (const body of [button+button,range+range,'<div hidden>'+button+'</div>',
    '<div role="button">Cancel</div>'+button,button+'<input type="submit" value="OK">',
    '<div id="x"></div>'+range,range.replace('type="range"','type="range" disabled'),
    '<button><span>Кнопкой применить изменения</span></button>',
    '<button>Применить изменения</button>','<button>Кнопкой отменить изменения</button>',
    button+'<script>btn.textContent=caption</script>',range.replace('for="x"','for="other"'),
    range.replace('type="range"','type="text"'),'<template>'+button+'</template>',
    '<script>const text='+JSON.stringify(button)+'</script>']) {
    assert.deepEqual(codes(page(body,''),task),[],body)
  }
  assert.deepEqual(codes(page(button,'button{display:none}'),task),[])
  assert.deepEqual(codes(page(button,''),task+' И кнопка «Вперёд».'),[])
  assert.deepEqual(codes(page(button,''),task+' Полный текст «Кнопкой применить изменения».'),[])
  assert.deepEqual(codes(page(button,''),'Создай сайт с кнопкой «Применить» или «Сохранить».'),[])
  assert.deepEqual(codes(page(button,''),'Создай сайт про «Применить».'),[])
  assert.deepEqual(codes(page(button,''),'Создай сайт без кнопки «Применить».'),[])
})

test('duplicated controls shared between two adjacent responsive layouts have to alternate',()=>{
  const example=page('<h1>Линия</h1>\n'+groups)
  assert.deepEqual(codes(example),['duplicate-responsive-controls'])
  assert.equal(pageBriefHints(example,task)[0].line,6)
  for(const content of [
    page(groups,css.replace('.mini{display:grid}', '.mini{display:grid}.week{display:none}')),
    page(groups.replace('data-d="2"','data-d="9"')),
    page(groups.replace('</nav>\n','</nav>\n<section>Different section</section>')),
    page(groups.replace('class="week"','hidden class="week"')),
    page(groups,css+'@import url(other-styles.css);'),
    page(groups.replaceAll('<button data-d="2">Четверг</button>','')),
    page(groups,'')
  ]) assert.ok(!codes(content).includes('duplicate-responsive-controls'))
})

test('the author sees actionable layout and identity issues, and exact edits are checked again',async()=>{
  const content=page(groups+'<p id="chosen">Среда</p><script>for(const b of document.querySelectorAll("button")) b.onclick=()=>document.getElementById("chosen").textContent=b.textContent</script>')
  const options={task,path:'index.html',config:settings({effort:'max'}),signal:new AbortController().signal,send:()=>{},unwrap:x=>x}
  const prompts=[]
  const generate=async (model,messages)=>{
    prompts.push(messages.at(-1).content)
    if (model.structuredReply==='sourceReview') return '{"ok":true}'
    return JSON.stringify({edits:[{before:'<body>',after:'<body><h1>Линия</h1>'},
      {before:'<nav class="mini">'+buttons+'</nav>',after:''}]})
  }
  const reviewed=await reviewFile({...options,reply:content,generate})
  const checked=await verifyGenerated({...options,content:reviewed,generate})
  assert.match(prompts[0],/title/i)
  assert.match(prompts[0],/group|controls/i)
  assert.equal(checked.verification.repairs,1)
  assert.deepEqual(checked.verification.warnings,[])
  assert.match(checked.content,/<h1>Линия<\/h1>/)
  assert.equal(checked.content.match(/<nav/g)?.length,1)
})

test('a styling-only attempt at a missing name is retried once on the body excerpt',async()=>{
  const noisy='.poster{margin:0}\n'.repeat(240)
  const content=page('<p>Расписание</p>',noisy)
  const calls=[]
  const generate=async(_,messages)=>{
    calls.push(messages.at(-1).content)
    return JSON.stringify({edits:[calls.length===1
      ?{before:'<title>Театр Линия</title>',after:'<title>Театр Линия</title><style>.title{font-size:2em}</style>'}
      :{before:'<body>',after:'<body><h1>Линия</h1>'}]})
  }
  const options={task,path:'index.html',config:settings({effort:'max'}),signal:new AbortController().signal,send:()=>{},unwrap:x=>x}
  const checked=await verifyGenerated({...options,content,generate})
  assert.equal(calls.length,2)
  assert.ok(calls[0].includes(noisy))
  assert.ok(!calls[1].includes(noisy))
  assert.match(calls[1],/<body>/)
  assert.equal(checked.content,content.replace('<body>','<body><h1>Линия</h1>'))
  assert.equal(checked.verification.repairs,1)
  assert.deepEqual(checked.verification.warnings,[])
})

test('an inexact markup anchor gets one focused retry without guessing at the missing text',async()=>{
  const content=page('<p>Расписание</p>','.poster{margin:0}\n'.repeat(240))
  const calls=[]
  const generate=async(_,messages)=>{
    calls.push(messages.at(-1).content)
    return JSON.stringify({edits:[{before:calls.length===1?'<body class="guess">':'<body>',
      after:'<body><h1>Линия</h1>'}]})
  }
  const options={task,path:'index.html',config:settings({effort:'max'}),signal:new AbortController().signal,send:()=>{},unwrap:x=>x}
  const checked=await verifyGenerated({...options,content,generate})
  assert.equal(calls.length,2)
  assert.doesNotMatch(calls[1],/\.poster|guess/)
  assert.match(calls[1],/<body>/)
  assert.equal(checked.content,content.replace('<body>','<body><h1>Линия</h1>'))
  assert.equal(checked.verification.repairs,1)
  assert.deepEqual(checked.verification.warnings,[])
})

test('repairs preserve working in-page links when cleaning up a neighbouring placeholder',async()=>{
  const nav='<nav><a href="#work">Работы</a><a href="#">Ещё</a></nav>'
  const content=page('<h1>Линия</h1>'+nav+'<section id="work">Графика на бумаге</section>')
  const stripped='<span>Галерея</span>'
  const edit=(after,model)=>JSON.stringify({
    ...(model.structuredReply==='sourceReview' && {ok:false,defect:'A link is empty'}),edits:[{before:nav,after}]})
  const options={task,path:'index.html',config:settings({effort:'max'}),signal:new AbortController().signal,
    send:()=>{},unwrap:x=>x,generate:async model=>edit(stripped,model)}
  const reviewed=await reviewFile({...options,reply:content})
  assert.equal(reviewed,content)
  const checked=await verifyGenerated({...options,content})
  assert.equal(checked.content,content)
  const valid='<nav><a href="#work">Работы</a></nav>'
  const repaired=await verifyGenerated({...options,content,generate:async model=>edit(valid,model)})
  assert.equal(repaired.content,content.replace(nav,valid))
  assert.equal(repaired.verification.repairs,1)
  assert.ok(!JSON.stringify(repaired.verification).includes('#work'))
})

test('private composition notes must not become visitor copy, even with small wording changes',async()=>{
  const phrase='The title is cut into the background as an aperture, while the opening hours float in the bottom corner.'
  const design={note:'Gallery',authorNotes:['A fullscreen closeup of the clay. '+phrase]}
  const paragraph='A close view of clay. '+phrase
  const draft=page('<h1>Линия</h1><p>'+paragraph+'</p>')
  const hints=pageBriefHints(draft,task,design)
  assert.equal(hints.find(item=>item.code==='author-notes')?.line,4)
  assert.ok(!pageBriefHints(draft,task+' '+paragraph,design).length)
  assert.ok(!pageBriefHints(draft,task).length)
  const alt=page('<h1>Линия</h1><img alt="'+paragraph+'"><script>const text="'+paragraph+'"</script>')
  assert.ok(!pageBriefHints(alt,task,design).length)
  const after='В экспозиции собраны работы художников, которые исследуют форму, фактуру и свет в современной керамике.'
  const result=await verifyGenerated({task,design,path:'index.html',content:draft,config:settings({effort:'max'}),
    send:()=>{},signal:new AbortController().signal,unwrap:x=>x,generate:async(_,messages)=>{
      assert.match(messages[0].content,/visitor/i)
      return JSON.stringify({edits:[{before:paragraph,after}]})
    }})
  assert.equal(result.content,draft.replace(paragraph,after))
  assert.equal(result.verification.repairs,1)
  assert.ok(!JSON.stringify(result.verification).includes(phrase))
})

test('a late markup repair also needs the browser to accept the result before saving',async()=>{
  const action='<a id="more" href="#">Подробнее</a>'
  const listener='<script>document.getElementById("more").addEventListener("click", e=>{e.preventDefault();alert("Coming soon")})</script>'
  const content=page('<h1>Линия</h1>'+action+listener)
  let calls=0
  const events=[]
  const options={task,path:'index.html',config:settings({effort:'max'}),signal:new AbortController().signal,
    send:e=>events.push(e),unwrap:x=>x,preview:{accept:async(draft,removeControl)=>{
      calls++
      assert.equal(removeControl,true)
      assert.ok(!draft.includes(action))
      return !draft.includes(listener)
    }}}
  const checked=await verifyGenerated({...options,content,generate:async()=>JSON.stringify({
    edits:[{before:action,after:''}]
  })})
  assert.ok(calls>0)
  assert.equal(checked.content,content)
  assert.equal(checked.verification.repairs,0)
  assert.ok(events.some(e=>e.label==='Правка не прошла проверку в браузере'))
})

test('a replacement animation loop must still call the original drawing function',async()=>{
  const before='requestAnimationFrame(paint);'
  const content=page('<canvas></canvas><script>function paint(){ ctx.fill(); '+before+' }\n'+
    "window.addEventListener('resize',()=>{paint();}); paint();</script>")
  const options={task:'Создай сайт с анимацией',path:'index.html',config:settings({effort:'max'}),
    signal:new AbortController().signal,send:()=>{},unwrap:x=>x}
  const invalid='function loop(){requestAnimationFrame(loop);} requestAnimationFrame(loop);'
  const valid='cancelAnimationFrame(paint.next); paint.next=requestAnimationFrame(paint);'
  for (const after of [invalid,'',valid]) {
    const edits=[{before,after}]
    const expected=after===valid?content.replace(before,valid):content
    const checked=await verifyGenerated({...options,content,generate:async()=>JSON.stringify({edits})})
    assert.equal(checked.content,expected,after)
    const reviewed=await reviewFile({...options,reply:content,generate:async model=>model.structuredReply==='sourceReview'?
      JSON.stringify({ok:false,defect:'Multiple loops',edits}):'KEEP'})
    assert.equal(reviewed,expected,after)
  }
})

test('a repair cannot trade two detected design issues for one broken link',async()=>{
  const content=page(groups+'<script>for(const b of document.querySelectorAll("button")) b.onclick=()=>b.classList.toggle("marked")</script>')
  const edits=[{before:'<body>',after:'<body><h1>Линия</h1><a href="#missing">Купить</a>'},
    {before:'<nav class="mini">'+buttons+'</nav>',after:''}]
  const options={task,path:'index.html',config:settings({effort:'max'}),signal:new AbortController().signal,send:()=>{},unwrap:x=>x}
  const checked=await verifyGenerated({...options,content,generate:async()=>JSON.stringify({edits})})
  assert.equal(checked.verification.repairs,0)
  assert.equal(checked.content,content)
  const reviewed=await reviewFile({...options,reply:content,generate:async()=>JSON.stringify({ok:false,defect:'Missing title',edits})})
  assert.equal(reviewed,content)
})
