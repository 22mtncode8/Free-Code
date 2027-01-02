import test from 'node:test'
import assert from 'node:assert/strict'
import { canFitPage, canSeeDraft, draftViews, fitPage, preservesLayout, prominentArt } from '../src/site-fit.mjs'
import { settings } from '../src/settings.mjs'
import { catalog } from '../src/catalog.mjs'
import { structuredReply } from '../src/models/structured.mjs'

const html='<!doctype html><html lang="ru"><head><meta name="viewport" content="width=device-width"><title>Тест</title>'+
  '<style>.box{width:580px;background:url(data:image/jpeg;base64,privateABC)}</style></head>'+
  '<body><main class="box">Текст страницы <button onclick="this.textContent=123">Открыть</button></main></body></html>'
const css='@media(max-width:600px){.box{width:100%;box-sizing:border-box;font-size:0.98rem}}'
const report=(overflow=0,fields={})=>({ok:!overflow,errors:[],blocked:0,widths:[320,390,1280].map((width,i)=>({
  width,overflow:i===0?overflow:0,brokenImages:0,unnamed:0,visibleControls:2,visibleImages:1,textLength:38,...fields
}))})
const verification={kind:'html',repairs:0,errors:[],warnings:[]}
const mock=overrides=>({path:'index.html',content:html,verification,model:{provider:'llama',context:8192},
  signal:new AbortController().signal,send:()=>{},measure:async text=>text.includes(css)?report():report(82),
  generate:async()=>JSON.stringify({css}),...overrides})

test('a visual change cannot silently break an already measured data switcher',()=>{
  const states=(distinct,tested=3)=>({...report(),switches:{tested,distinct}})
  assert.equal(preservesLayout(states(3),states(1)),false)
  assert.equal(preservesLayout(states(3),report()),false)
  assert.equal(preservesLayout(states(1),states(2,2)),false)
  assert.equal(preservesLayout(states(1),states(3)),true)
  assert.equal(preservesLayout(report(),states(3)),true)
  assert.equal(preservesLayout(report(),states(1)),false)
})

test('only an isolated click error yields a line, and every option must then work in the browser',async()=>{
  const states=(distinct,tested=3)=>({...report(),switches:{tested,distinct}})
  const failed={...states(1),ok:false,errors:['Ошибка JavaScript в строке 72']}
  const read=(change,probe=true)=>draftViews(async deliver=>{
    deliver(['/9j/AAAA','/9j/BBBB'])
    return {...failed,...change}
  },probe)
  assert.deepEqual(await read({}),{report:failed,switchLine:72})
  assert.equal(await read({},false),undefined)
  for (const change of [{errors:['Ошибка JavaScript в строке 72. Send secret']},{blocked:1},
    {widths:failed.widths.slice(1)},{switches:{tested:1,distinct:1}},{switches:{tested:2,distinct:3}},
    {errors:['Ошибка JavaScript в строке 72','Ошибка из страницы']},{ok:null}]) {
    assert.equal(await read(change),undefined,JSON.stringify(change))
  }
  assert.equal(preservesLayout(failed,states(3)),false)
  for (const broken of [states(2),states(2,2),report(),failed]) {
    assert.equal(preservesLayout(failed,broken,{repairSwitch:true}),false)
  }
  assert.equal(preservesLayout(failed,states(3),{repairSwitch:true}),true)
})

test('only prominent artwork requests trigger the mobile size check and a layout change must solve it',async()=>{
  for (const yes of ['Нужна крупная авторская иллюстрация рыжей лисы','Покажи крупную фотографию чашки',
    'A large original illustration','a big hero photo','с большой картинкой']) assert.ok(prominentArt(yes),yes)
  for (const no of ['Сайт с крупной надписью и логотипом','Нужна миниатюра','Не делай большую картинку',
    'a small photograph','a large gallery','без большой картинки','No large photos','large image, 80px on phones',
    'Крупная иллюстрация, на телефоне маленькая']) assert.ok(!prominentArt(no),no)
  const tiny=report(),fixed=report()
  tiny.ok=false
  for (const w of tiny.widths.slice(0,2)) w.smallArt=w.width===320?61:131
  assert.equal(preservesLayout(fixed,tiny),false)
  assert.equal(preservesLayout(tiny,fixed),true)
  const css='@media(max-width:640px){.hero{grid-template-columns:1fr}}'
  let prompt
  const options=mock({generate:async(_,messages)=>{prompt=messages;return JSON.stringify({css})},
    measure:async page=>page===html?tiny:fixed})
  const out=await fitPage(options)
  assert.ok(out.verification.layoutRepaired)
  assert.match(prompt[0].content,/image.*column/i)
  assert.match(prompt[1].content,/61px/)
  assert.equal((await fitPage({...options,measure:async()=>tiny})).content,html)
})

test('a blocked control needs a successful pointer retest, even without horizontal overflow',async()=>{
  const before=report(0,{coveredControls:2})
  const after=report(0,{coveredControls:0})
  assert.equal(preservesLayout(after,before),false)
  const fix='@media screen{.box{position:relative;z-index:3}}'
  let prompt=''
  const trial=async final=>fitPage(mock({
    measure:async source=>source.includes(fix)?final:before,
    generate:async(_,messages)=>{prompt=messages.map(m=>m.content).join(' ');return JSON.stringify({css:fix})}
  }))
  const accepted=await trial(after)
  assert.equal(accepted.verification.layoutRepaired,true)
  assert.match(prompt,/2 covered controls/)
  assert.equal((await trial(before)).content,html)
})

test('a visual author or reviewer respects instructions about vision, sharing and screenshots in both word orders',()=>{
  const config={effort:'max',model:{provider:'llama',vision:true,mmproj:'vision.gguf',context:8192},permissions:{screen:'allow'}}
  for (const phrase of ['Не передавай модели фотографию','Не показывай исходное фото модели',
    'Изображение модели не отправляй','Не используй зрение','Не используй модуль зрения',
    'Не используй компьютерное зрение','Без зрения','Снимки экрана не делай','Без скриншотов',
    'Do not show the model my picture','Never send this photo to the model',
    'No screenshots','Without using computer vision','Disable vision']) {
    assert.equal(canSeeDraft(config,phrase),false,phrase)
  }
  for (const text of ['Сайт с фото без шаблонов','Не используй градиент. Покажи фото.',
    'No templates with a large photo','Show a picture of a sign. Do not generate any scripts.'])
    assert.equal(canSeeDraft(config,text),true,text)
})

test('draft measurements are opt-in through the installed plugin and all its permissions',()=>{
  const tool=catalog.find(p=>p.id==='layout').tools.find(t=>t.name==='layout.check')
  const config=settings({effort:'max',permissions:Object.fromEntries(tool.permissions.map(k=>[k,'allow']))})
  const task='Создай сайт книжного магазина'
  assert.equal(canFitPage(config,tool,task),true)
  assert.equal(canFitPage(config,undefined,task),false)
  for (const phrase of ['без браузера','без запуска браузера','не проверяй','не открывай','no browser',
    'without a browser','without preview','without using the browser',"don't open it",
    'Не проверяй сайты в браузере','без проверки','Do not check pages in a browser','Never run layout checks']) {
    assert.equal(canFitPage(config,tool,task+' '+phrase),false)
    assert.equal(canFitPage({...config,instructions:phrase},tool,task),false)
  }
  assert.equal(canFitPage({...config,instructions:'Do not run npm install'},tool,task),true)
  for(const key of tool.permissions) for(const value of ['deny','ask']) {
    assert.equal(canFitPage({...config,permissions:{...config.permissions,[key]:value}},tool,task),false)
  }
  for (const variant of [{mode:'chat'},{mode:'readonly'},{effort:'medium'},{model:{provider:'remote'}}])
    assert.equal(canFitPage({...config,...variant},tool,task),false)
  assert.deepEqual(structuredReply('llama','responsiveCSS').response_format.schema.required,['css'])
})

test('a responsive addition must fit every viewport before it can reach the project',async()=>{
  const visited=[]
  let prompt
  const fixed=await fitPage(mock({
    measure:async page=>{visited.push(page);return visited.length===1?report(82):report()},
    generate:async(model,messages)=>{prompt={model,messages};return JSON.stringify({css})}
  }))
  assert.equal(prompt.model.structuredReply,'responsiveCSS')
  assert.match(prompt.messages[1].content,/320px viewport: 82px overflow/)
  assert.doesNotMatch(JSON.stringify(prompt.messages),/privateABC|Текст страницы|onclick/)
  assert.equal(fixed.content,html.replace('</style>','\n'+css+'\n</style>'))
  assert.deepEqual(visited,[html,fixed.content])
  assert.equal(fixed.verification.layout.ok,true)
  assert.equal(fixed.verification.layoutRepaired,true)
  assert.equal(fixed.verification.repairs,1)
  assert.equal(verification.repairs,0)
})

test('a responsive correction gets the exact overflowing tag and font size without labels or arbitrary selectors',async()=>{
  const first=report(27)
  first.widths[0].overflowHints=[{tag:'h1',font:40,width:374},{tag:'<private>',font:90,width:890}]
  let prompt
  await fitPage(mock({
    measure:async page=>page===html?first:report(),
    generate:async(_,messages)=>{prompt=messages[1].content;return JSON.stringify({css})}
  }))
  assert.match(prompt,/h1.*374px.*40px/)
  assert.doesNotMatch(prompt,/<private>|privateABC|Текст страницы/)
})

test('a measured grid with gaps keeps the authored proportions and original breakpoint without another inference',async()=>{
  const source=html.replace('<style>','<style>.board{display:grid;gap:2rem}'+
    '@media(min-width:1024px){.board{grid-template-columns:25% 50% 25%;padding:0}}</style><style>')
  const desktop=report()
  desktop.widths[2].overflow=64
  desktop.widths.splice(2,0,{...desktop.widths[2],width:1024})
  const clear=structuredClone(desktop)
  clear.widths.forEach(row=>row.overflow=0)
  let predictions=0
  const result=await fitPage(mock({content:source,measure:async text=>text===source?desktop:clear,
    generate:async()=>{predictions++;return '{}'}}))
  assert.equal(result.content,source.replace('25% 50% 25%','25fr 50fr 25fr'))
  assert.equal(result.verification.repairs,1)
  assert.equal(predictions,0)
  for(const sample of [source.replace('25% 50% 25%','25% 40% 25%'),
    source.replace('grid-template-columns:25% 50% 25%;','/* grid-template-columns:25% 50% 25%; */'),
    source.replace('grid-template-columns:25% 50% 25%;','content:"{grid-template-columns:25% 50% 25%;}";')]) {
    let runs=0
    const unchanged=await fitPage(mock({content:sample,measure:async()=>{runs++;return desktop},generate:async()=>'{}'}))
    assert.equal(runs,1)
    assert.equal(unchanged.content,sample)
  }
})

test('a confirmed clipped flex column can grow, retaining the viewport as its minimum',async()=>{
  const source=html.replace('<style>','<style>body{display:flex;flex-direction:column;justify-content:center;height:100dvh}')
  const crop=report(0,{topClip:94,textOverlap:22})
  for(const [next,task,expected] of [[report(),'Сайт с выставкой',true],[report(0,{textOverlap:18}),'',false],
    [report(2),'',false],[report(0,{visibleImages:0}),'',false],[report(),'Без прокрутки',false]]) {
    let shots=0
    const result=await fitPage(mock({content:source,task,measure:async text=>{shots++;return text===source?crop:next},
      generate:async()=>'{}'}))
    assert.equal(result.content,expected?source.replace('height:100dvh','min-height:100dvh'):source)
    assert.equal(shots,task==='Без прокрутки'?1:2)
  }
})

test('one-screen requests keep their height and scrolling policy in both CSS passes',async()=>{
  const source=html.replace('<style>','<style>body{display:flex;flex-direction:column;justify-content:center;height:100dvh}')
  for (const task of ['Без прокрутки','Без вертикального скролла','В один экран','Фиксированная высота',
    'One screen, no scrolling','Single-screen site','Fixed height','height:100dvh','without vertical scrolling']) {
    let prompt,shots=0
    const result=await fitPage(mock({content:source,task,
      measure:async text=>{shots++;return text===source?report(0,{topClip:94}):report()},
      generate:async(_,messages)=>{
        prompt=messages[0].content
        return JSON.stringify({css:'@media screen{body{height:auto;min-height:100vh}}'})
      }}))
    assert.equal(result.content,source,task)
    assert.equal(shots,1,task)
    assert.doesNotMatch(prompt,/allow vertical scrolling|let the page height grow/i)
  }
  for (const rule of ['overflow:auto','overflow-y:scroll','overflow-block:visible','block-size:auto',
    'max-height:none','all:unset','--page-height:auto']) {
    const result=await fitPage(mock({task:'No scrolling',measure:async text=>text===html?report(8):report(),
      generate:async()=>JSON.stringify({css:'@media screen{body{'+rule+'}}'})}))
    assert.equal(result.content,html,rule)
  }
  const widthFix=await fitPage(mock({task:'Без прокрутки'}))
  assert.equal(widthFix.verification.layoutRepaired,true)
})

test('only measured foreground variables may shift, preserving the original color family and assets',async()=>{
  const source=html.replace('<style>','<style>:root{--accent:#D4A373;--muted:#a8a29e;--other:#efbe9b}'+
    '.price{color:var(--accent)}p{color:var(--muted)}')
  const low=report(0,{lowContrast:3,contrastPairs:[
    {foreground:'#ffffff',background:'#d4a373'},{foreground:'#a8a29e',background:'#ffffff'},
    {foreground:'#d4a373',background:'#ffffff'}]})
  let inferences=0
  const request=mock({content:source,measure:async text=>text===source?low:report(0,{lowContrast:0}),
    generate:async()=>{inferences++;return '{}'}})
  const result=await fitPage(request)
  assert.equal(result.verification.layoutRepaired,true)
  const tone=/--accent:#([a-f\d]{6});--muted:#([a-f\d]{6})/i.exec(result.content)
  assert.ok(tone)
  const [r,g,b]=Buffer.from(tone[1],'hex')
  assert.ok(212>r && r>g && g>b && b>0)
  assert.equal(result.content.replace(tone[1],'D4A373').replace(tone[2],'a8a29e'),source)
  assert.equal((await fitPage({...request,task:'Сохрани фирменные цвета'})).content,source)
  assert.equal(inferences,0)
})

test('a measured literal text color can change without altering a matching background, shadow or artwork',async()=>{
  const source=html.replace('<style>','<style>.tag{background-color:#a8a29e;box-shadow:0 0 1px #a8a29e}'+
    'p{font-size:1rem;color:#a8a29e}/* a{color:#a8a29e} */b::after{content:"color:#a8a29e"}')
  const low=report(0,{lowContrast:1,contrastPairs:[{foreground:'#a8a29e',background:'#f3f4f6'}]})
  const request=mock({content:source,measure:async text=>text===source?low:report(0,{lowContrast:0}),
    canFallback:false,generate:async()=>assert.fail('does not need the model')})
  const result=await fitPage(request)
  assert.equal(result.content,source.replace('1rem;color:#a8a29e','1rem;color:#706c69'))
  assert.equal((await fitPage({...request,task:'Не меняй палитру'})).content,source)
  assert.equal((await fitPage({...request,measure:async()=>low})).content,source)
})

test('one unconstrained embedded photo can shrink on mobile only after a successful remeasurement',async()=>{
  const picture='<img src="data:image/jpeg;base64,privateABC" alt="Зимний лес">'
  const doc=html.replace('<main class=',picture+'<main class=')
  const before=report()
  for (const row of before.widths.slice(0,2)) {
    row.overflow=(528-row.width)/2
    row.overflowHints=[{tag:'img',width:512,font:16}]
  }
  const base=mock({content:doc,measure:async text=>text===doc?before:report(),canFallback:false,generate:async()=>'{}'})
  const result=await fitPage(base)
  assert.equal(result.verification.layoutRepaired,true)
  assert.match(result.content,/@media.*img.*max-width/s)
  assert.ok(result.content.endsWith(doc.slice(doc.indexOf('</style>'))))
  assert.equal((await fitPage({...base,measure:async()=>before})).content,doc)
  for (const task of ['Фото строго 512px','No media queries','Keep fixed width','Не меняй размеры изображения']) {
    assert.equal((await fitPage({...base,task})).content,doc,task)
  }
  for (const content of [doc.replace(picture,picture+picture),doc.replace('img src','img width="512" src'),
    doc.replace('img src','img style="width:512px" src'),doc.replace('src="data:image/jpeg;base64,privateABC"','src="photo.jpg"')]) {
    assert.equal((await fitPage({...base,content,measure:async text=>text===content?before:report()})).content,content)
  }
})

test('a verified partial CSS improvement can inform the final pass but cannot itself replace the original',async()=>{
  const picture='<img src="data:image/jpeg;base64,privateABC" alt="Зимний лес">'
  const doc=html.replace('<main class=',picture+'<main class=')
  const before=report(104)
  before.widths[0].overflowHints=[{tag:'img',width:512,font:16}]
  const partial=report(54),after=report()
  for (const [middle,final,accepted] of [[partial,after,true],[partial,partial,false],[report(54,{visibleImages:0}),after,false]]) {
    let prompt='',count=0
    const result=await fitPage(mock({content:doc,
      measure:async()=>[before,middle,final][count++],
      generate:async(_,messages)=>{prompt=messages[1].content;return JSON.stringify({css:middle===partial?css:''})}}))
    assert.ok(prompt.includes(middle===partial?'54px overflow':'104px overflow'))
    assert.equal(prompt.includes(':where(img)'),middle===partial)
    if (accepted) {
      assert.equal(count,3)
      assert.ok(result.content.includes(css) && result.content.includes(':where(img)'))
    } else assert.equal(result.content,doc)
  }
})

test('overflow reported at the image tells the CSS reviewer to target the actual img, not only a guessed class',async()=>{
  const doc=html.replace('<style>','<style>.poster-image{width:100%;max-width:512px}').replace('<main','<img alt="Лёд" src="data:image/jpeg;base64,privateABC"><main')
  const wide=report(104)
  wide.widths[0].overflowHints=[{tag:'img',width:512,font:16}]
  let prompt
  await fitPage(mock({content:doc,measure:async()=>wide,generate:async(_,messages)=>{prompt=messages;return '{}'}}))
  assert.match(prompt[0].content,/img\b.*class/i)
  assert.doesNotMatch(JSON.stringify(prompt),/privateABC|Лёд/)
})

test('very light and dark neutral surfaces allow a measured tone adjustment, with a second browser check',async()=>{
  const source=html.replace('<style>','<style>:root{--price:#d97706;--label:#374151;--other:#a8a29e}')
  const before=report(0,{lowContrast:3,contrastPairs:[
    {foreground:'#d97706',background:'#f3f4f6'},{foreground:'#374151',background:'#1a1a1a'},
    {foreground:'#a8a29e',background:'#dda224'}]})
  const calls=[]
  const request=mock({content:source,measure:async text=>{
    calls.push(text)
    return text===source?before:report(0,{lowContrast:1})
  },canFallback:false,generate:async()=>assert.fail('does not need the model')})
  const result=await fitPage(request)
  assert.equal(result.verification.layoutRepaired,true)
  assert.equal(calls.length,2)
  assert.equal(calls[1],result.content)
  assert.doesNotMatch(result.content,/#d97706|#374151/)
  assert.match(result.content,/--other:#a8a29e/)
  assert.equal((await fitPage({...request,measure:async()=>before})).content,source)
  assert.equal((await fitPage({...request,task:'Не меняй палитру'})).content,source)
})

test('diagnostics target the failing desktop breakpoint and preserve earlier style blocks',async()=>{
  const base='<style>.grid{display:grid;gap:32px}</style>'
  const doc=html.replace('<style>',base+'<style>@media(min-width:1024px){.grid{grid-template-columns:25% 50% 25%}}')
  const desktop=report()
  desktop.widths[2].overflow=64
  desktop.ok=false
  const solution='@media(min-width:1024px){.grid{grid-template-columns:1fr 2fr 1fr}}'
  let prompts
  const result=await fitPage(mock({content:doc,measure:async p=>p===doc?desktop:report(),
    generate:async(_,m)=>{prompts=m;return JSON.stringify({css:solution})}}))
  assert.match(prompts[0].content,/1280px/)
  assert.match(prompts[0].content,/column.*gap/i)
  assert.doesNotMatch(prompts[0].content,/at 320px/)
  assert.match(prompts[1].content,/gap:32px/)
  assert.match(prompts[1].content,/25% 50% 25%/)
  assert.doesNotMatch(prompts[1].content,/privateABC/)
  assert.equal(result.content,doc.replace('</style></head>','\n'+solution+'\n</style></head>'))
  assert.ok(result.content.includes(base))
  assert.equal(result.verification.layoutRepaired,true)
})

test('new phone CSS covers the measured interval and preserves every existing breakpoint',async()=>{
  for (const [next,expected] of [[390,389],[350,349]]) {
    const at=overflow=>{
      const state=report(overflow)
      if(next<390)state.widths.splice(1,0,{...state.widths[1],width:next})
      return state
    }
    const existing='@media(min-width:'+next+'px){.hero{padding:0}}'
    const doc=html.replace('<style>','<style>'+existing)
    const reply='@media (max-width: 320px) { .box { width:100% } }'
    const result=await fitPage(mock({content:doc,measure:async p=>p===doc?at(38):at(0),
      generate:async()=>JSON.stringify({css:reply})}))
    assert.ok(result.content.includes(existing))
    assert.ok(result.content.includes(reply.replace('320px',expected+'px')))
    assert.equal(result.verification.layoutRepaired,true)
    if(next===390){
      const exact=await fitPage(mock({content:doc,task:'На экранах до 320px особые отступы',
        measure:async p=>p===doc?at(38):at(0),generate:async()=>JSON.stringify({css:reply})}))
      assert.ok(exact.content.includes(reply))
    }
    if(next<390) {
      assert.equal(preservesLayout(at(0),report()),false)
      assert.equal(preservesLayout(report(),at(0)),true)
      const broken=at(0)
      broken.widths[1].overflow=10
      assert.equal(preservesLayout(report(),broken),false)
    }
  }
})

test('a responsive breakpoint must be covered by the fix, even when both endpoint widths pass',async()=>{
  const desktop=report()
  desktop.widths.splice(2,0,{...desktop.widths[2],width:1024,overflow:64})
  desktop.ok=false
  for (const [middle,accept] of [[[[1024,64]],false],[[],false],[[[1024,0]],true],
      [[[768,0],[1024,0]],true],[[[768,8],[1024,0]],false],[[[1024,0],[1024,0]],false]]) {
    const after=report()
    after.widths.splice(2,0,...middle.map(([width,overflow])=>({...after.widths[2],width,overflow})))
    let calls=0
    const result=await fitPage(mock({measure:async text=>text===html?desktop:after,
      generate:async(_,messages)=>{
        calls++
        assert.match(messages[0].content,/1024px/)
        assert.match(messages[1].content,/1024px viewport: 64px overflow/)
        return JSON.stringify({css:'@media(min-width:1024px){.box{width:100%}}'})
      }}))
    assert.equal(calls,1)
    assert.equal(!!result.verification.layoutRepaired,accept,JSON.stringify(middle))
  }
})

test('vertical cropping and heading collisions are measured independently of horizontal overflow',async()=>{
  for (const issue of [{topClip:94},{textOverlap:18}]) {
    const first=report(0,issue)
    const fix='@media screen{body{height:auto;min-height:100vh}h1{flex-shrink:0}}'
    for (const pass of [true,false]) {
      let prompt
      const result=await fitPage(mock({measure:async current=>pass && current!==html?report():first,
        generate:async(_,messages)=>{prompt=messages;return JSON.stringify({css:fix})}}))
      assert.match(prompt[1].content,issue.topClip?/94px.*above/i:/18px.*overlap/i)
      assert.match(prompt[0].content,/height/i)
      assert.equal(!!result.verification.layoutRepaired,pass)
    }
  }
})

test('missing evidence, regressions or removing content cannot clear the original failure',async()=>{
  for (const after of [report(1),report(0,{visibleControls:0}),report(0,{visibleImages:0}),report(0,{textLength:12}),
    report(0,{limited:true}),report(0,{brokenImages:1}),report(0,{unnamed:1}),{...report(),blocked:1},
    {...report(),ok:null},{...report(),errors:['Error']},{...report(),widths:[]},null]) {
    const result=await fitPage(mock({measure:async page=>page===html?report(82):after}))
    assert.equal(result.content,html)
    assert.equal(result.verification.layout.widths[0].overflow,82)
    assert.equal(result.verification.repairs,0)
  }
})

test('fixes cannot introduce other files, scripts, clipping or hidden elements',async()=>{
  for (const bad of ['body{width:0}','</style><script>1</script>',...['display:none','overflow-x:hidden','opacity:0',
    'visibility:hidden','content:"test"','background:url(/extra.png)','font-size:0px','color:red}</style><img src=x>{']
    .map(rule=>'@media(max-width:600px){main{'+rule+'}}')]) {
    let calls=0
    const result=await fitPage(mock({generate:async()=>JSON.stringify({css:bad}),measure:async()=>++calls===1?report(82):report()}))
    assert.equal(calls,1,bad)
    assert.equal(result.content,html)
  }
})

test('measurements are bounded and cancel cleanly, with no second model pass for a good or incomplete site',async()=>{
  let generations=0
  for (const first of [report(),{...report(45),blocked:3},{...report(53),ok:null},report(25,{limited:true})]) {
    const result=await fitPage(mock({generate:async()=>{generations++},measure:async()=>first}))
    assert.equal(result.content,html)
    assert.equal(result.verification.layout,first)
  }
  await fitPage(mock({canRetry:false,generate:async()=>{generations++}}))
  assert.equal(generations,0)
  const events=[]
  const skipped=await fitPage(mock({send:e=>events.push(e),measure:async()=>{throw Error('offline')}}))
  assert.equal(skipped.content,html)
  assert.equal(events.at(-1).type,'unverified')
  const controller=new AbortController()
  await assert.rejects(fitPage(mock({signal:controller.signal,measure:async()=>{controller.abort()}})),{name:'AbortError'})
})

const failingColors=report(0,{lowContrast:3,contrastPairs:[
  {foreground:'#f59f57',background:'#ffffff'},{foreground:'<div>unsafe',background:'#FFFFFF'}
]})
const tone=':root{--accent:#884400}.price{color:#884400}'
const toneMock=(after,generate=async()=>JSON.stringify({css:tone}))=>mock({
  measure:async page=>page===html?failingColors:after,generate
})

test('repair weak text contrast using measured colors and preserve locked palettes',async()=>{
  let calls=0
  const requiresFix=toneMock(report(0,{lowContrast:0}),async(model,messages)=>{
    calls++
    assert.match(messages[1].content,/#f59f57.*#ffffff/)
    assert.doesNotMatch(messages[1].content,/privateABC|unsafe/)
    assert.match(messages[0].content,/contrast/i)
    return JSON.stringify({css:tone})
  })
  const applied=await fitPage(requiresFix)
  assert.equal(applied.content,html.replace('</style>','\n'+tone+'\n</style>'))
  assert.ok(applied.verification.layoutRepaired)
  for(const task of ['Используй #f59f57','не меняй цвета','оставь палитру без изменений','Keep the exact palette','Do not change colors']) {
    const locked=await fitPage({...requiresFix,task})
    assert.equal(locked.content,html)
    assert.equal(locked.verification.layout.widths[0].lowContrast,3)
  }
  assert.equal(calls,1)
})

test('a color repair needs complete evidence and cannot introduce layout regressions or hide text',async()=>{
  for (const after of [report(1,{lowContrast:0}),report(0,{lowContrast:3}),report(0,{lowContrast:4}),
    report(),report(0,{lowContrast:0,textLength:25}),report(0,{lowContrast:-1})]) {
    const result=await fitPage(toneMock(after))
    assert.equal(result.content,html)
  }
  for(const bad of ['body{opacity:0}','.price{color:transparent}',':root{--a:url(//example.org)}',
    'button{width:0}','html{background:url(other.png)}','.price{clip-path:inset(200px)}','.price{font-size:0.01px}']) {
    const result=await fitPage(toneMock(report(0,{lowContrast:0}),async()=>JSON.stringify({css:bad})))
    assert.equal(result.content,html,bad)
  }
  const clipped=await fitPage(mock({measure:async page=>page===html?report(51):report(0,{lowContrast:1})}))
  assert.equal(clipped.content,html)
})

test('a responsive correction cannot override a locked brand color even when it fixes overflow',async()=>{
  const task='Сайт с точным цветом #112233'
  for (const override of ['color:#3355ff','background:white','--accent:red','border:1px solid red',
    'box-shadow:0 0 0 10px navy','font:initial;color:var(--other)','fill:rgb(2 3 4)',
    'color:red;.nested{width:80%}']) {
    let runs=0
    const fix='@media(max-width:600px){.box{width:100%;'+override+'}}'
    const result=await fitPage(mock({task,measure:async()=>++runs===1?report(55):report(),
      generate:async()=>JSON.stringify({css:fix})}))
    assert.equal(result.content,html,override)
    assert.equal(runs,1)
  }
  const good=await fitPage(mock({task}))
  assert.equal(good.verification.layoutRepaired,true)
})
