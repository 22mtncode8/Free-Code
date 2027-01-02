import test from 'node:test'
import assert from 'node:assert/strict'
import { changedCopy, pageCopy } from '../src/diagnostics/page-copy.mjs'

const page=body=>'<!doctype html><html><head><title>Internal title</title><style>body{color:red}</style></head>'+
  '<body>'+body+'</body></html>'

test('a redesign retains static product copy in order, including repeated prices and buttons',()=>{
  const source=page('<header><h1>Кофейня &laquo;Дождь&raquo;</h1></header>'+
    '<h2>Меню</h2><button data-filter="hot">Горячие</button><button>Холодные</button>'+
    '<div class="card"><h3>Латте</h3><p>Кофе   с молоком</p><p class="price">350&nbsp;₽</p></div>'+
    '<div><span>Айс-латте</span><span>350 &#8381;</span></div>'+
    '<div>Чай &amp; мёд</div><div>220 &#x20bd;</div>')
  assert.deepEqual(JSON.parse(pageCopy(source)),['Кофейня «Дождь»','Меню','Горячие','Холодные',
    'Латте','Кофе с молоком','350 ₽','Айс-латте','350 ₽','Чай & мёд','220 ₽'])
})

test('a redesign can sort or reflow drinks, but cannot exchange two prices',()=>{
  const drinks=[['Эспрессо','Крепкий кофе.','250 ₽'],['Капучино','Кофе с пенкой.','320 ₽'],
    ['Латте','Молоко и эспрессо.','350 ₽'],['Айс-латте','Кофе со льдом.','350 ₽']]
  const cards=rows=>page('<h1>Дождь</h1><button>Все</button>'+rows.map(([name,desc,price])=>
    '<article><h3>'+name+'</h3><p>'+desc+'</p><p>'+price+'</p></article>').join(''))
  const list=rows=>page('<h1>Дождь</h1><button>Все</button>'+rows.map(([name,,price])=>
    '<div><span>'+name+'</span><b>'+price+'</b></div>').join(''))
  const sorted=drinks.slice().reverse()
  const swapped=sorted.map(([name,desc,price])=>[name,desc,
    price==='250 ₽'?'320 ₽':price==='320 ₽'?'250 ₽':price])
  for (const original of [list(drinks),cards(drinks)]) {
    const copy=pageCopy(original)
    for (const render of [list,cards]) {
      assert.equal(changedCopy(copy,render(sorted)),false)
      assert.equal(changedCopy(copy,render(swapped)),true)
    }
  }
})

test('ambiguous, non-price and dynamic text does not establish a product-to-price mapping',()=>{
  const labels=values=>page(values.map(v=>'<span>'+v+'</span>').join(''))
  for (const [a,b] of [
    [['Чай','100 ₽','Чай','200 ₽'],['Чай','200 ₽','Чай','100 ₽']],
    [['Альфа','2025','Бета','2026'],['Альфа','2026','Бета','2025']],
    [['Чай','100 ₽','Кофе','200 ₽'],['Чай','Кофе','200 ₽','100 ₽']]
  ]) assert.equal(changedCopy(pageCopy(labels(a)),labels(b)),false)
  const items=['Чай','100 ₽','Кофе','200 ₽']
  const dynamic=page('<script>const items='+JSON.stringify(items)+'</script>')
  assert.equal(changedCopy(pageCopy(labels(items)),dynamic),false)
})

test('non-rendered markup, image data and code are not copied as page content',()=>{
  const source=page('<img hidden src="data:image/jpeg;base64,private" alt="image secret">'+
    '<!-- <h1>comment</h1> --><script>throw Error("<p>script</p>")</script>'+
    '<template><p>template</p></template><style>.x{content:"<b>css</b>"}</style>'+
    '<textarea><p>input</p></textarea><noscript><p>unused</p></noscript>'+
    '<svg><text>drawing</text><svg><text>more</text></svg></svg>'+
    '<pre><code>const item = 11</code></pre><p>data:image/png;base64,abc</p>'+
    '<div>../images/one.jpg</div><p>https://example.test</p><p>C:\\private\\test</p>'+
    '<p>&lt;script&gt;fake&lt;/script&gt;</p><p>{{ title }}</p>'+
    '<h1 title="> private" onmouseover="evil()">Title</h1><p>After <em>the</em> image</p>')
  assert.deepEqual(JSON.parse(pageCopy(source)),['Title','After','the','image'])
})

test('hidden ancestors suppress nested content through their actual closing tag',()=>{
  for (const attr of ['hidden','hidden="hidden"','ARIA-HIDDEN="TRUE"','class="row hidden"',
    'style="color:black; DISPLAY : none !important;"','style="visibility:hidden"']) {
    assert.deepEqual(JSON.parse(pageCopy(page('<div '+attr+'><div>hidden</div>still hidden<p>secret</p></div>'+
      '<button aria-hidden="false">Показать</button>'))),['Показать'],attr)
  }
  assert.equal(pageCopy('<body hidden><p>private</p></body>'),'')
  assert.equal(pageCopy(page('<div hidden><p>private</p>')),'')
  assert.equal(pageCopy(page('<script>unclosed<p>fake</p>')),'')
})

test('the serialized budget counts quotes and punctuation and never cuts a label or price',()=>{
  const long='"'.repeat(250)
  const source=page('<p>'+'a '.repeat(1300)+'</p>'+('<div>'+long+'</div>').repeat(4)+
    '<p>1 950 ₽</p>'.repeat(200))
  const result=pageCopy(source)
  assert.ok(result.length<=1800)
  const items=JSON.parse(result)
  assert.ok(items.includes(long) && items.includes('1 950 ₽'))
  assert.ok(items.every(text=>text===long || text==='1 950 ₽'))
  for (const empty of [null,'','<head><title>Title</title></head>',page(''),page('x'.repeat(262144))])
    assert.equal(pageCopy(empty),'')
})
