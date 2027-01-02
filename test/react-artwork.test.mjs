import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { page, shutdownWorkbench } from '../src/plugins/workbench/browser.mjs'
import { artworkScript } from '../src/react-artwork.mjs'

const source='<svg viewBox="0 0 200 200" style={{ overflow: "visible" }}><path /></svg>'
const vase='<g transform="rotate(15 100 150)"><path d="M92 70h16v130h9v70H83v-70h9Z"/></g>'
const card=(id,shape=vase,attrs='',style='')=>'<section id="'+id+'">'+
  '<svg viewBox="0 0 200 200" '+attrs+'>'+shape+'</svg><h2 style="'+style+'">Handmade vase</h2></section>'
const pageHTML=script=>'<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'">'+
  '<style>svg{overflow:visible;width:200px;display:block}h2{font:24px serif;margin:12px 0 42px}'+
  '@keyframes pulse{to{opacity:.5}}.moving path{animation:pulse 5s infinite}</style>'+
  '<div id="root"></div>'+script

test('only generated JSX with potentially overflowing SVG gets the inline layout check',()=>{
  assert.equal(artworkScript('<div />'),'')
  assert.equal(artworkScript('<svg style={{overflow:"hidden"}}/>'),'')
  assert.equal(artworkScript(source.replace('<path','<path onMouseMove={track}')),'')
  assert.ok(artworkScript(source).startsWith('<script>'))
})

test('only visible paint over a separate label is fitted, including after replacing cards',
  {skip:process.env.FREE_CODE_VISITOR_TEST!=='1'},async t=>{
    const ctx={root:process.cwd(),chatId:randomUUID(),signal:AbortSignal.timeout(30000),settings:{}}
    const errors=[]
    const send=await page(ctx,true,true,method=>{
      if(method==='Runtime.exceptionThrown' || method==='Network.requestWillBeSent')errors.push(method)
    })
    t.after(()=>shutdownWorkbench(ctx))
    await send('Network.enable')
    await send('Network.setBlockedURLs',{urls:['*']})
    await send('Runtime.enable')
    const {frameTree:{frame:{id:frameId}}}=await send('Page.getFrameTree')
    const load=script=>send('Page.setDocumentContent',{frameId,html:pageHTML(script)})
    async function measure(html) {
      document.getElementById('root').innerHTML=html
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      return [...document.querySelectorAll('svg')].map(svg=>{
        const label=svg.nextElementSibling.getBoundingClientRect()
        return {box:svg.getAttribute('viewBox'),overlap:svg.firstElementChild.getBoundingClientRect().bottom-label.top}
      })
    }
    async function render(html) {
      const {executionContextId}=await send('Page.createIsolatedWorld',{frameId,worldName:'fc-artwork-test'})
      const {result,exceptionDetails}=await send('Runtime.callFunctionOn',{executionContextId,
        functionDeclaration:measure.toString(),arguments:[{value:html}],returnByValue:true,awaitPromise:true})
      assert.equal(exceptionDetails,undefined)
      return result.value
    }
    await load('')
    assert.ok((await render(card('baseline')))[0].overlap>20)
    await load(artworkScript(source))
    const regular=card('cup','<circle cx="90" cy="90" r="60"/>')
    const [fitted,...others]=await render(card('vase')+regular+
      card('intentional',vase,'','margin-top:-15px')+card('link',vase,'tabindex="0"')+
      card('animated',vase,'class="moving"')+card('absolute',vase,'style="position:absolute"')+
      card('hidden',vase,'style="overflow:hidden"')+card('offset','<rect x="177" y="130" width="10" height="140"/>')+
      card('gap','<path d="M0 0h5v195H0ZM0 250h150v10H0Z"/>')+
      card('invisible',vase,'fill="transparent"')+card('opt-out',vase,'data-allow-overlap')+
      card('hover',vase,'style="transition:transform 1s"'))
    assert.ok(fitted.overlap<0,JSON.stringify(fitted))
    for (const item of others) assert.equal(item.box,'0 0 200 200')
    assert.equal((await render(regular))[0].box,'0 0 200 200')
    const replaced=(await render(regular+card('again')))[1]
    assert.equal(replaced.box,fitted.box)
    assert.ok(replaced.overlap<0)
    // Both lines are thinner than a pixel. A flat line even has a zero-height
    // bounding box. The adjacent diagonal's box overlaps, its stroke does not.
    const thin=(coords,extra='')=>'<line stroke="#222" opacity=".3" stroke-width=".5" '+coords+' '+extra+'/>'
    const flat='x1="65" y1="224" x2="175" y2="224"'
    const diagonal=thin('x1="65" y1="210" x2="175" y2="210"','transform="rotate(15 120 110)"')
    const near=thin('x1="125" y1="150" x2="199" y2="225"')
    const [horizontal,tilted,adjacent,clear,dashed]=await render(card('horizontal',thin(flat))+
      card('rotated',diagonal)+card('near',near)+card('clear',thin(flat,'stroke-opacity="0"'))+
      card('dashed',thin(flat,'stroke-dasharray="0 150"')))
    assert.ok(horizontal.overlap<0,JSON.stringify(horizontal))
    assert.ok(tilted.overlap<0,JSON.stringify(tilted))
    for (const item of [adjacent,clear,dashed])assert.equal(item.box,'0 0 200 200')
    assert.deepEqual(errors,[])
  })
