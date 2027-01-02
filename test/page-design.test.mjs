import test from 'node:test'
import assert from 'node:assert/strict'
import { pageDesignHints } from '../src/diagnostics/page-design.mjs'

test('a self-scheduling canvas function may be started more than once by controls',()=>{
  const scene=(js,art='<canvas></canvas>')=>pageDesignHints('<html><body>'+art+'<script>\n'+js+'\n</script></body></html>')
    .filter(h=>h.code==='multiple-frame-loops')
  const draw='function paint(){ shapes.forEach(s=>{s.render()}); requestAnimationFrame(paint); }'
  const events="function update(){ amount=slider.value; paint(); }\nslider.addEventListener('input',update);"
  const source=[draw,events,'paint();'].join('\n')
  assert.deepEqual(scene(source).map(h=>h.line),[2])
  assert.deepEqual(scene(source,''),[])
  for (const script of [
    source.replace('paint(); }','}'),source.replace('shapes','if (busy) return; shapes'),
    source.replace('requestAnimationFrame','cancelAnimationFrame(handle); handle=requestAnimationFrame'),
    source.replace('requestAnimationFrame(paint)','requestAnimationFrame(other)'),
    source.replace('requestAnimationFrame(paint)','if (running) requestAnimationFrame(paint)'),
    source.replace(draw,'function paint(){render()} function begin(){requestAnimationFrame(paint)}'),
    draw+'\npaint();\nconst example="'+events.replace('\n',' ')+'";',
    draw+'\n// paint();\n'+events,
    draw+"\nslider.addEventListener('input',()=>{amount=slider.value;}); paint();"
  ]) assert.deepEqual(scene(script),[],script)
})

test('explicit implementation placeholders in scripts are advisory, examples and prose are ignored',()=>{
  const doc=body=>'<html><body>'+body+'</body></html>'
  for (const comment of ['// Здесь можно добавить логику для переключения','// TODO: implement event handler','/* insert your logic here */']) {
    const hints=pageDesignHints(doc('<script>\n'+comment+'\n</script>'))
    assert.ok(hints.some(h=>h.code==='script-stub' && h.line===2),comment)
  }
  assert.deepEqual(pageDesignHints(doc('<p>TODO: implement</p><script>const text="TODO: implement"</script>')),[])
})

const page=(css,body='',head='')=>'<html><head>'+head+'<style>\n'+css+'\n</style></head>\n<body>'+body+'</body></html>'
const codes=source=>pageDesignHints(source).map(h=>h.code)

test('empty illustrations with explicit placeholders are flagged without touching dynamic artwork',()=>{
  const graphic='<svg viewBox="0 0 600 400">\n<!-- SVG content for day 1 route -->\n</svg>'
  const doc=(body,code='')=>page('svg { width:100% }',body+(code?'<script>'+code+'</script>':''))
  for (const note of ['SVG content for day 1 route','Здесь будет рисунок','TODO: add path','Placeholder']) {
    const empty=graphic.replace('SVG content for day 1 route',note)
    const hints=pageDesignHints(doc('\n'+empty,'button.onclick=()=>panel.classList.toggle("active")'))
    assert.deepEqual(hints.map(h=>h.code),['empty-vector'])
    assert.equal(hints[0].line,5)
  }
  for (const code of ['draw.appendChild(shape)','paper.innerHTML=art','paper.replaceChildren(path)',
    'let s=document.createElementNS(svg,"path")','svg.append(path)']) {
    assert.deepEqual(codes(doc(graphic,code)),[],code)
  }
  for (const body of [graphic.replace('</svg>','<path d="M0,1h20"/></svg>'),
    graphic.replace('SVG content for day 1 route','spacer'),'<svg></svg>',
    '<textarea>'+graphic+'</textarea>','<script src="map.js"></script>'+graphic]) {
    assert.deepEqual(codes(doc(body)),[],body)
  }
})

test('appending one new node to adjacent lists moves it out of the first list',()=>{
  const doc=js=>page('','<script>\nconst tile=document.createElement("section");\n'+js+'\n</script>')
  for(const statement of ['list.appendChild(tile);\nphone.appendChild(tile);','list.append(tile); phone.appendChild(tile)']) {
    assert.deepEqual(codes(doc(statement)),['moved-list-item'])
  }
  for(const statement of ['list.append(tile); phone.append(tile.cloneNode(true))','list.append(tile); list.append(tile)',
    'list.append(tile); phone.append(other)','if(x)list.append(tile);phone.append(tile)',
    'list.append(tile); log(); phone.append(tile)','// list.append(tile); phone.append(tile)',
    'let s="list.append(tile); phone.append(tile)"','one.append(text);two.append(text)']) {
    assert.deepEqual(codes(doc(statement)),[],statement)
  }
})

test('rewriting a parent after inserting bound controls drops their listeners',()=>{
  const create='const btn=document.createElement("button");\nbtn.textContent=name;\n'
  const bind='btn.addEventListener("click",()=>{ if (active) { openItem(); } select(name); });\n'
  const append='controls.appendChild(btn);\n'
  const setup=create+bind+append
  const rewrite="controls.innerHTML+='</div>';"
  const each='items.forEach(name=>{\n'+setup+'});\n'
  const doc=js=>page('','<script>\n'+js+'\n</script>')
  for (const [prefix,change] of [
    [each,rewrite],[setup,rewrite],[setup.replace('appendChild','append'),'controls.innerHTML = controls.innerHTML + extra;'],
    [each.replace('name=>','function(name)').replace('appendChild','append'),'  controls.innerHTML += footer;']
  ]) {
    const source=doc("controls.innerHTML='<header></header>';\n"+prefix+'/* end */\n'+change)
    const hints=pageDesignHints(source.replaceAll('\n','\r\n'))
    assert.deepEqual(hints.map(h=>[h.code,h.line]),[['reset-listeners',source.split('\n').findIndex(line=>line===change)+1]])
    assert.doesNotMatch(JSON.stringify(hints),/controls\.innerHTML|btn/)
  }
  for (const code of [
    rewrite+each,setup+'footer.innerHTML+=html;',setup+'controls.insertAdjacentHTML("beforeend",html);',
    setup+'controls.innerHTML=other.innerHTML+extra;',setup+'controls.innerHTML="";',
    each.replace('btn.addEventListener','other.addEventListener')+rewrite,
    each.replace('appendChild(btn)','appendChild(other)')+rewrite,
    each.replace('document.createElement','makeButton')+rewrite,each.replace(bind,'// '+bind)+rewrite,
    create+'function bind(){'+bind+'}'+append+rewrite,create+'if(ok){'+bind+'}'+append+rewrite,
    'function setup(){'+setup+'}\nfunction change(){'+rewrite+'}',
    'setTimeout(()=>{'+setup+'});\n'+rewrite,each.replace('items.forEach','promise.then')+rewrite,
    each.replace('name=>','controls=>')+rewrite,each.replace('const btn','const controls = other;\nconst btn')+rewrite,
    each.replace('const btn','let controls = other;\nconst btn')+rewrite,
    setup+'// '+rewrite,setup+'/* '+rewrite+' */',setup+'const text=\x60'+rewrite+'\x60;',
    'const note=\x60'+setup+rewrite+'\x60;','/*'+setup+rewrite+'*/',setup+'update();'+rewrite,
    create+bind+'btn.removeEventListener("click",handler);'+append+rewrite
  ]) assert.deepEqual(codes(doc(code)),[],code)
})

test('a direct click that only announces a placeholder points at the original call to action',()=>{
  const link='<a href="#" class="btn" id="cta-btn">Подробнее</a>'
  const button='<button id="cta-btn">Read more</button>'
  const source=(tag,handler)=>page('body{}','\n'+tag+'\n<script>\ndocument.getElementById("title").textContent="News";\n'+handler+'</script>')
  const click="document.getElementById('cta-btn').addEventListener('click', function(e){e.preventDefault();alert('Спасибо за интерес к выставке \"Тихая форма\".');});"
  for (const [tag,handler] of [
    [link,click],
    [button,'document.querySelector("#cta-btn").addEventListener("click",()=>alert("Thanks for your interest..."))'],
    [button,"document.getElementById('cta-btn').addEventListener('click', () => { window.alert('Coming soon!'); });"],
    [button,"document.getElementById('cta-btn').addEventListener('click', event=>{ event.preventDefault(); alert('Здесь будет подробная информация'); })"]
  ]) {
    const hints=pageDesignHints(source(tag,handler).replaceAll('\n','\r\n'))
    assert.deepEqual(hints.map(h=>[h.code,h.line]),[['empty-cta',5]],handler)
    assert.doesNotMatch(JSON.stringify(hints),/cta-btn|Тихая форма|Подробнее/)
  }
  for (const js of [
    '// '+click,'/* '+click+' */','const text='+JSON.stringify(click),'const snippet=\x60'+click+'\x60',
    click.replace('e.preventDefault();','showDetails();'),click.replace('});',' navigate(); });'),
    click.replace('cta-btn','other'),click.replace('click','keyup'),
    click.replace('Спасибо за интерес к выставке "Тихая форма".','Спасибо за интерес! Открыты до 18:00.'),
    click.replace('Спасибо за интерес к выставке "Тихая форма".','Thanks for your interest. Visit the north gallery.'),
    click.replace('Спасибо за интерес к выставке "Тихая форма".','Фарфор, 16 мм, 300 ₽'),
    click.replace('alert(', 'alert(details + '),click+'document.addEventListener("click", go)'
  ]) assert.deepEqual(codes(source(link,js)),[],js)
  for (const tag of [link.replace('#','#gallery'),link.replace('#','/details'),link.replace('<a ','<a onclick="navigate()" '),
    '<!--'+link+'-->',button.replace('<button ','<button popovertarget="info" '),'<form>'+button+'</form>',button+link])
    assert.deepEqual(codes(source(tag,click)),[],tag)
  const transaction="document.getElementById('cta-btn').addEventListener('click', () => alert('Заказ принят!'))"
  assert.deepEqual(codes(source(button,transaction)),['unverified-transaction'])
})

test('an immediate alert cannot confirm a real transaction in a local demo',()=>{
  const doc=(message,prefix='')=>page('','<script>buy.addEventListener("click",()=>{\n'+prefix+'alert('+message+'); closeDialog()})</script>')
  for (const message of ['"Заказ принят!"',"'Your booking was successful'",'`Бронирование сеанса ${title} успешно!`']) {
    assert.deepEqual(codes(doc(message)),['unverified-transaction'])
  }
  for (const message of ['"Образец. Заказ принят!"','"Пример оплаты"','"Демо, оплата прошла успешно"',
    '"Booking was unsuccessful"','"Заказ ещё не отправлен"','"Переход к оплате"','"Корзина обновлена"']) {
    assert.deepEqual(codes(doc(message)),[],message)
  }
  for (const prefix of ['if(await postOrder()) ','const payment=await settle(); ','// '])
    assert.deepEqual(codes(doc('"Payment successful!"',prefix)),[])
})

test('a direct click or change callback that only logs is an implementation stub',()=>{
  for (const listener of [
    "button.addEventListener('click', () => console.log('selected'))",
    'tabs[i].addEventListener("change", function (event) {\n console.info("Selected:", event.target.value);\n});',
    "item.onclick = e => { /* start */ console.debug(e); };",
    "select.onchange=() => console.info('click');",
    "input.addEventListener('input',event=>console.log(event.target.value))",
    "details.addEventListener('toggle', () => { console.log(); })"
  ]) {
    const hints=pageDesignHints(page('body{margin:0}','<script>\n'+listener+'\n</script>'))
    assert.deepEqual(hints.map(h=>[h.code,h.line]),[['script-stub',5]],listener)
  }
})

test('ordinary logging, working handlers and quoted examples are not unfinished listeners',()=>{
  const listener="tab.addEventListener('click', () => console.log('demo'));"
  for (const js of [
    'console.log("Loaded")','console.debug("A")\napplySelection()',
    "tab.addEventListener('click', () => { applySelection(); console.log('debug') })",
    "tab.addEventListener('click', () => {console.log('debug'); update()})",
    "tab.addEventListener('click', () => console.log(update()))",
    'tab.onclick = () => console.log(i++);',
    'tab.onclick = () => console.log(1) || selectDate();',
    'tab.onclick = () => console.log(`value: ${update()}`);',
    'tab.onchange = event => { console.info(event); list.textContent = event.target.value }',
    'const note="'+listener+'"','// '+listener,'/* '+listener+' */',
    "tab.addEventListener('load', () => console.log('ok'))"
  ]) assert.deepEqual(codes(page('body{margin:0}','<script>'+js+'</script>')),[],js)
  for (const markup of ['<!-- <script>'+listener+'</script> -->','<textarea><script>'+listener+'</script></textarea>',
    '<script type="text/plain">'+listener+'</script>']) assert.deepEqual(codes(page('body{}',markup)),[],markup)
})

test('a button outside the sole click binding is identified in static markup and rendered templates',()=>{
  const action='<button class="pick" data-key="${work.key}">Pick</button>'
  const render='list.innerHTML = works.map(work => ' + '\x60<article>\n'+action+'\n</article>\x60).join("");'
  const select='const nodes = document.querySelectorAll(".sort");'
  const click='nodes.forEach(n => {\n n.addEventListener("click", () => sort(n.dataset.order));\n});'
  const source=page('body{}','<button class="sort active" data-order="abc">Sort</button>\n<script>\n'+select+'\n'+render+'\n'+click+'</script>')
  const hints=pageDesignHints(source.replaceAll('\n','\r\n'))
  const generated=source.replace(render,
    'const tile=document.createElement("article");tile.className="tile";tile.innerHTML=\x60'+action+'\x60;list.appendChild(tile);')
    .replace('sort(n.dataset.order)','n.classList.add("active");sort(n.dataset.order)')
  assert.deepEqual(codes(generated),['unwired-button'])
  assert.deepEqual(codes(generated.replace('tile.className="tile"','tile.className="sort"')),[])
  assert.deepEqual(codes(generated.replace('classList.add("active")','classList.add(state)')),[])
  assert.deepEqual(hints.map(h=>[h.code,h.line]),[['unwired-button',source.split('\n').findIndex(line=>line.includes(action))+1]])
  assert.doesNotMatch(JSON.stringify(hints),/pick|sort|data-key/i)
  const direct=source.replace(render,'').replace(select,'').replace('nodes.forEach',"document.querySelectorAll('.sort').forEach")
    .replace('<script>','<button type="button" class="reset">Reset</button>\n<script>')
  assert.deepEqual(codes(direct),['unwired-button'])
  for (const change of [
    source.replace('class="pick"','class="sort"'),source.replace('class="pick"','class="pick active"'),
    source.replace('class="pick"','class="${work.state}"'),source.replace('dataset.order','dataset.key'),
    source.replace('dataset.order','dataset[field]'),source.replace('list.innerHTML =','const example ='),
    source.replace(action,'<!-- '+action+' -->'),source.replace(action,'<form>'+action+'</form>'),
    source.replace('class="pick"','class="pick" popovertarget="info"'),source.replace('class="pick"','class="pick" commandfor="dialog"'),
    source.replace('class="pick"','class="pick" disabled'),source.replace('class="pick"','class="pick" onclick="select()"'),
    source.replace('.sort','[data-order]'),source.replace('".sort"','selector'),source.replace('n.addEventListener','document.addEventListener'),
    source.replace('n.addEventListener','other.addEventListener'),source.replace('class="sort active"','class="sort active" hidden')
      .replace('<script>','<article class="sort"></article><script>'),
    ...['list.onclick=choose','list.addEventListener("click",delegate)','pick.addEventListener(evt,select)',
      'document.querySelector("[data-key]")?.click()','import("./extra.js")','window["onclick"]=fn',
      'list.getAttribute("data-key")','button.classList.add("sort")','Object.keys(pick.dataset)',
      'list.setAttribute("onclick","delegate()")','list[eventName]=handler'].map(line=>source.replace('</script>',line+'</script>')),
    source.replace('<script>','<script src="more.js"></script><script>'),source.replace('<script>','<div onclick="delegate()"></div><script>'),
    direct.replace('type="button"','form="edit"'),direct.replace('type="button"','type="submit"'),
    direct.replace('body{}','.menu:focus-within{display:block}'),direct.replace('.forEach(','.map(f); direct.forEach('),
    source.replace(select,select+' /*'+ 'a'.repeat(33000) +'*/')
  ]) assert.deepEqual(codes(change),[],change)
})

test('full-width page containers with horizontal padding get a narrow mobile review hint',()=>{
  const main='<div class="container"><div class="content">Title</div></div>'
  const style='body{margin:0;display:flex}\n.container{position:relative;\nwidth:100%;max-width:800px;padding:20px}\n'+
    '@media(max-width:600px){.content{max-width:100%}.date{width:40px}}'
  assert.deepEqual(pageDesignHints(page(style,main)).map(h=>[h.code,h.line]),[['padded-page-width',4]])
  assert.deepEqual(codes(page('main{padding:0 12px;width:100%}','<main>Title</main>')),['padded-page-width'])
  for (const css of [
    '*{box-sizing:border-box}'+style,style+'@media(max-width:400px){.container{width:auto}}',
    '.container{width:100%;padding:12px 0}', '.container{padding:20px;width:calc(100% - 40px)}',
    '.content{width:100%;padding:20px}', '.container{width:100%;max-width:220px;padding:10px}',
    '.container{margin:0 -10px;width:100%;padding:10px}', '.container{width:100%;padding:0 10px;padding-left:0;padding-right:0}',
    '@media(min-width:1200px){.container{width:100%;padding:10px}}'
  ]) assert.deepEqual(codes(page(css,main)),[],css)
  assert.deepEqual(codes(page(style,main,'<link rel="stylesheet" href="theme.css">')),[])
})

test('points at unresolved custom properties and fixed root dimensions on their source lines',()=>{
  const source=page(':root{--ink:#345}\nhtml, body {\n  min-width: 1180px;\n  color:var(--Ink);\n}').replaceAll('\n','\r\n')
  const hints=pageDesignHints(source)
  assert.deepEqual(hints.map(h=>[h.code,h.line]),[['fixed-page-width',4],['missing-css-variable',5]])
  assert.ok(hints.every(h=>h.message.length>20 && h.message.length<=160))
  assert.deepEqual(codes(page('body{width:1280px}')),['fixed-page-width'])
  assert.deepEqual(codes(page('body{width:320px}')),[])
})

test('CSS fallbacks, defined properties, element sizing and responsive overrides are valid',()=>{
  for (const css of [
    'body {width:1120px;max-width:100%;color:var(--ink,#333)}',
    'body{min-width:1100px}@media (max-width:1100px){body{min-width:0}}',
    '@media print {body{width:1000px}}',
    'body{width:1200px;width:100%}',
    '.body{width:900px} .art,body svg{min-width:1000px}',
    'body {color:var(--fg)} :root{ --fg : red }',
    'body {color:var(--ink)} @property --ink { syntax:"<color>"; inherits:true; initial-value:green; }',
    'body{color:var(--ink,var(--neverUsed))}:root{--ink:blue}',
    '/* body{width:1200px} */ .box::after{content:"var(--missing)"}'
  ]) assert.deepEqual(codes(page(css)),[],css)
  assert.deepEqual(codes(page('h1{color:var(--ink)}','<h1 style="--ink:red">A</h1>')),[])
})

test('a locked viewport with off-screen controls gets one mobile hint at the displacement',()=>{
  const root='body {overflow:hidden;height:100vh}\n'
  const css='.entry {position:absolute;left:50%;width:210px}\n.entry:hover{transform:scale(1.1)}\n@media(max-width:680px){.entry{width:125px}}'
  const script=[
    'const tile = document.createElement("article");',
    'tile.className = "entry";',
    'tile.innerHTML = `<span>${item.title}</span>`;',
    'const distance = 215;',
    'tile.style.transform = `translate(-50%, -50%) rotate(${a}deg) translate(${distance}px) rotate(-${a}deg)`;',
    'tile.addEventListener("click", choose);',
    'list.appendChild(tile);'
  ].join('\n')
  const doc=(style,code)=>page(style,'<canvas></canvas><script>\n'+code+'\n</script>')
  const source=doc(root+css,script)
  const hints=pageDesignHints(source.replaceAll('\n','\r\n'))
  assert.deepEqual(hints.map(h=>[h.code,h.line]),[['clipped-page-content',source.split('\n').findIndex(line=>line.includes('style.transform'))+1]])
  assert.deepEqual(codes(doc(root+css,script.replace('${distance}px','222px'))),['clipped-page-content'])
  const button='<button class="buy">Buy</button>'
  const fixed=root+'.buy {position:fixed;left:344px}'
  assert.deepEqual(codes(page(fixed,button)),['clipped-page-content'])
  for (const style of [css,root+css+'@media(max-width:480px){.entry{position:static;transform:none!important}}',
    root+css+'@media(max-width:480px){body{overflow:auto}}',root+css+'@media(max-width:480px){.entry{display:none}}',
    root+css+'.strip{overflow-x:auto;scroll-snap-type:x mandatory}',root+css.replace('absolute','relative')])
    assert.deepEqual(codes(doc(style,script)),[],style)
  for (const code of [script.replace('215','76'),script.replace('215','Math.min(215,window.innerWidth/4)'),
    script.replace('tile.addEventListener','other.addEventListener'),script.replace('tile.style.transform','// tile.style.transform'),
    script.replace('tile.style.transform','art.style.transform'),script.replace('tile.style.transform','if (window.innerWidth>640) tile.style.transform')])
    assert.deepEqual(codes(doc(root+css,code)),[],code)
  assert.deepEqual(codes(page(fixed,'<canvas class="buy"></canvas>')),[])
  assert.deepEqual(codes(page(fixed,'<input type="hidden" class="buy">')),[])
  assert.deepEqual(codes(page(fixed.replace('hidden','hidden;overflow:visible'),button)),[])
  assert.deepEqual(codes(page(fixed.replace('344px','344px;left:auto'),button)),[])
  assert.deepEqual(codes(page(fixed+'.menu.open .buy {left:20px}',button)),[])
  assert.deepEqual(codes(page(fixed+'@media(max-width:480px){.buy{left:10px}}',button)),[])
  assert.deepEqual(codes(page(fixed.replace('344px','12px'),button)),[])
  assert.deepEqual(codes(page(fixed.replace('body','.menu'),button)),[])
  assert.deepEqual(codes(doc(root+css,'if('.repeat(30000))),[])
})

test('a missing SVG paint or mask target is different from ordinary links',()=>{
  const source=page('body{margin:0}','<svg>\n<rect fill="url(#ink)" filter="url(#light)"/>\n<defs><filter id="light"/></defs></svg>')
  const [hint]=pageDesignHints(source)
  assert.equal(hint.code,'missing-svg-target')
  assert.equal(hint.line,5)
  assert.deepEqual(codes(source.replace('url(#ink)','url(#light)')),[])
  assert.deepEqual(codes(page('body{margin:0}','<svg><path clip-path="url(#clip)"/></svg>')),['missing-svg-target'])
  assert.deepEqual(codes(page('body{margin:0}','<a href="#missing">Jump</a><a href="#">More</a>')),[])
})

test('malformed literal colors are distinct from selectors, SVG targets and quoted examples',()=>{
  const source=page('#intro {color: #cece5; background-color:\n#12xzef !important}')
  assert.deepEqual(pageDesignHints(source).map(h=>[h.code,h.line]),[['invalid-hex-color',2],['invalid-hex-color',3]])
  const css='#intro{color:#A20;background:#efef;border-color:#eeeeef;stroke:#ffffff01;fill:url(#clip)}'
  assert.deepEqual(codes(page(css+'p:before{content:"{color:#x;}"}')),[])
})

test('flags empty images only when there is no other source or loader',()=>{
  assert.deepEqual(codes(page('img{display:block}','<img src="" alt="portrait">')),['empty-image'])
  for (const body of [
    '<img src="local.jpg">','<img src="" srcset="a.jpg 1x">','<img data-src="hero.jpg" src="#">',
    '<picture><source srcset="a.webp"><img src=""></picture>',
    '<img src="" onerror="this.src=\'x\'">','<img src="data:image/svg+xml,...">',
    '<script>globalThis.__freeCodePageProbe=true; const html=\'<img src="#">\'</script>',
    '<!-- <img src=""> -->','<textarea><img src="#"></textarea>','<template><img src="#"></template>'
  ]) assert.deepEqual(codes(page('body{margin:0}',body)),[],body)
  assert.equal(globalThis.__freeCodePageProbe,undefined)
})

test('a plain content document is distinguished from scripts, artwork and linked styles',()=>{
  assert.deepEqual(codes('<html><body><main><h1>News</h1></main></body></html>'),['missing-page-style'])
  for (const body of ['<svg></svg>','<canvas></canvas>','<main style="color:red"></main>','<script>run()</script>']) {
    assert.deepEqual(codes('<html><body><h1>Title</h1>'+body+'</body></html>'),[])
  }
  const issues='body{min-width:1200px;color:var(--ink)}'
  assert.deepEqual(codes(page(issues,'','<link rel="stylesheet" href="theme.css">')),[])
  assert.deepEqual(codes(page(issues,'<script>document.body.style.setProperty("--ink","red")</script>')),[])
  assert.deepEqual(codes(page(issues,'','<script src="design.js"></script>')),[])
})

test('bounded hints exclude fragments, oversized input and arbitrary user data',()=>{
  for (const source of [null,'','<main>Title</main>','<html><body><h1>Title','<html>'+'<style>'.repeat(22000)+'</html>',
    '<html><body><h1>Title</h1>'+'x'.repeat(500000)+'</body></html>']) assert.deepEqual(pageDesignHints(source),[])
  const many=page(Array.from({length:25},(_,i)=>'.c{color:var(--private'+i+')}').join('\n'))
  const hints=pageDesignHints(many)
  assert.ok(hints.length>0 && hints.length<=6)
  assert.doesNotMatch(JSON.stringify(hints),/private/)
  assert.deepEqual(hints,pageDesignHints(many))
  for (const fragment of ['<script>"'+'\\"'.repeat(50000)+'</script>',
    '<script>button.onclick = ('+' '.repeat(100000)+'</script>',
    '<style>'+'-'.repeat(100000)+'</style>','<style>body{overflow:hidden}'+' '.repeat(100000)+'</style>']) {
    assert.deepEqual(codes('<html>'+fragment+'</html>'),[])
  }
})
