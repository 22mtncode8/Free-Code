import test from 'node:test'
import assert from 'node:assert/strict'
import { offlineFonts } from '../src/diagnostics/site-fonts.mjs'

const url='https://fonts.googleapis.com/css2?family=DM+Sans:wght@300;500&display=swap'
const css="@import url('"+url+"');"
const link='<link rel="stylesheet" href="'+url+'">'
const hint='<link href="//fonts.gstatic.com" rel=preconnect crossorigin>'
const page=head=>'<!doctype html>\r\n<html><head>'+head+'</head><body><h1>Title</h1></body></html>'

test('only stylesheet imports and connection hints change, with source offsets intact',()=>{
  const content="body{font-family:'DM Sans',system-ui,sans-serif;content:\""+css+"\"}"
  const source=page(hint+'\r\n'+link+'<style> '+css+'\r\n'+content+'</style>')
  assert.equal(offlineFonts(source,'Создай сайт'),page('\r\n<style> \r\n'+content+'</style>'))
  assert.equal(offlineFonts(page(hint),''),page(hint))
  const consecutive='@import "//fonts.googleapis.com/css?family=Open+Sans";'
  assert.equal(offlineFonts(page('<style>'+consecutive+css+content+'</style>'),''),
    page('<style>'+content+'</style>'))
})

test('literal strings inside comments, titles, scripts, templates and CSS survive',()=>{
  const literal='<!--'+link+'--><title>'+link+'</title><template>'+link+'</template>'+
    "<script>const text='"+link+"'</script><style>/* "+css+" */</style>"
  assert.equal(offlineFonts(page(literal+link),''),page(literal))
})

test('explicit typography, icon fonts, script-dependent loads and unrelated origins stay intact',()=>{
  for (const prompt of ['Google Fonts','Выбери шрифт DM Sans','External fonts are welcome','подключи внешние шрифты']) {
    assert.equal(offlineFonts(page(hint+link),prompt),page(hint+link))
  }
  for (const content of [link.replace('DM+Sans','Material+Symbols+Outlined'),link.replace('DM+Sans','Material+Icons'),
    link.replace('rel=','id="theme" rel='),link.replace('rel=','onload="ready()" rel='),
    link.replace('rel=','class="font" rel='),link.replace('rel=','data-theme="night" rel='),
    link.replace('googleapis.com','googleapis.com.example'),link.replace('css2?', 'local?'),
    link.replace('stylesheet','alternate'),link.replace('family=','missing=')]){
    assert.equal(offlineFonts(page(hint+content),''),page(hint+content))
  }
})

test('a no-download request overrides named sources and project typography',()=>{
  const design='Headlines in DM Sans, body in system-ui'
  assert.equal(offlineFonts(page(link),'Сайт студии',design),page(link))
  for (const prompt of ['Без внешних шрифтов','Не подключай Google Fonts','Используй системные шрифты вместо DM Sans',
    'No external fonts','Do not use external fonts','System fonts only, no Google Fonts']) {
    assert.equal(offlineFonts(page(link),prompt,design),page(''),prompt)
  }
})
