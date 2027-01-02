import test from 'node:test'
import assert from 'node:assert/strict'
import { settings } from '../src/settings.mjs'
import { languages } from '../public/languages.mjs'
import { setLanguage } from '../public/i18n.mjs'

const dialog={addEventListener(){},showModal(){this.open=true},close(){this.open=false},querySelector(){return null}}
const field=()=>({closest:()=>({}),querySelector:()=>null})
const elements={responseLanguage:{value:'ru'},customLanguage:field(),mode:{value:'agent'},taskMode:field(),continuousMinutes:field()}
const nodes={'#dialog':dialog,'#settings-form':{elements},'#notice':{},'#popover':{}}
const globals={
  document:{querySelector:id=>nodes[id],documentElement:{},body:{append(){}}},
  location:{hash:''},sessionStorage:{getItem:()=>''}
}
const saved=new Map()
test.before(()=>{
  for (const [k,v] of Object.entries(globals)) {
    saved.set(k,Object.getOwnPropertyDescriptor(globalThis,k))
    Object.defineProperty(globalThis,k,{configurable:true,value:v})
  }
})
test.after(()=>{
  for (const [k,v] of saved) {
    if (v) Object.defineProperty(globalThis,k,v)
    else delete globalThis[k]
  }
})

const state=()=>({config:settings({}),installed:['files','layout','quality','navigator'],messages:[],windows:true})
const result=(tool,content,path='index.html',seq=10)=>({role:'tool',seq,content:JSON.stringify(content),detail:{tool,path}})
const poison='<img src=x onerror="bad"> & \''

test('general settings default to custom design and save template opt-in only on this tab',async t=>{
  const {preferences}=await import('../public/preferences.mjs')
  const s=state(),patches=[]
  const {actions,forms}=preferences({s,configure:async patch=>patches.push(patch)})
  const submit=forms['settings-form']
  t.mock.method(globalThis,'setTimeout',()=>0)
  actions.settings('general')
  assert.doesNotMatch(dialog.innerHTML,/name="quickSites"[^>]*checked/)
  assert.match(dialog.innerHTML,/Быстрая сборка простых сайтов/)
  assert.match(dialog.innerHTML,/aria-describedby="quick-sites-help"/)
  assert.match(dialog.innerHTML,/id="quick-sites-help"[^>]*>[^<]*дизайн[^<]*код[^<]*готовые макеты/)
  s.config.quickSites=true
  actions.settings('general')
  assert.match(dialog.innerHTML,/name="quickSites"[^>]*checked/)
  for (const quickSites of [undefined,'on','false']) {
    await submit({dataset:{tab:'general'}},{quickSites,continuousMinutes:'60',projectContext:'on'})
    assert.equal(patches.at(-1).quickSites,quickSites==='on')
    assert.equal(patches.at(-1).projectContext,true)
  }
  await submit({dataset:{tab:'permissions'}},{read:'deny'})
  assert.deepEqual(patches.at(-1),{permissions:{read:'deny'}})
})

test('static checks distinguish generated layout, corrections and warnings from browser checks',async()=>{
  const {qualityReport}=await import('../public/quality-ui.mjs')
  const s=state(), generated=result('files.create',{})
  const report={kind:'html',errors:[],warnings:[{line:7,message:poison}],repairs:2,assembled:true}
  generated.detail.verification=report
  const body=qualityReport(s,generated).body
  assert.match(body,/HTML/)
  assert.match(body,/без запуска/)
  assert.match(body,/Готовый макет/)
  assert.doesNotMatch(body,/Дизайн модели/)
  assert.match(body,/Исправлений[^0-9]*2/)
  assert.match(body,/<details[^>]*>[\s\S]*7[\s\S]*&lt;img/)
  assert.doesNotMatch(body,/<img|[{"']warnings/)
  assert.deepEqual(qualityReport({...s,installed:[]},generated),{hidden:true})
  assert.deepEqual(qualityReport({...s,config:settings({permissions:{read:'deny'}})},generated),{hidden:true})
  const file=qualityReport(s,result('quality.check',{kind:'javascript',errors:[{line:1,message:poison}],warnings:[]}))
  assert.match(file.body,/JavaScript/)
  assert.doesNotMatch(file.body,/<img/)
  assert.equal(qualityReport(s,result('files.read',{})),undefined)
})

test('only model-designed HTML displays a bounded plain-text design note with read access',async()=>{
  const {qualityReport}=await import('../public/quality-ui.mjs')
  const s=state(), file=result('files.create',{})
  const verification=file.detail.verification={kind:'html',errors:[],warnings:[],originalDesign:true,designNote:poison+'x'.repeat(240)+'OVERLONG'}
  verification.swatches=['#447abb','#334455','#fff" onload="bad','url(bad)',null,{},'#112233']
  verification.illustrated=true
  verification.authorView=true
  verification.artChecked=true
  verification.artRetried=true
  verification.visualReview=true
  verification.photo={model:'Realistic Vision '+poison}
  const body=qualityReport(s,file).body
  assert.match(body,/Дизайн модели/)
  assert.match(body,/Автор видел изображение/)
  assert.match(body,/Сюжет проверен/)
  assert.match(body,/Изображение создано повторно/)
  assert.match(body,/Оценка по снимкам/)
  assert.match(body,/Realistic Vision &lt;img/)
  assert.match(body,/&lt;img/)
  assert.doesNotMatch(body,/Готовый макет|<img|OVERLONG/)
  assert.equal(body.match(/<circle /g)?.length,2)
  assert.doesNotMatch(body,/onload|url\(bad\)|#112233/)
  assert.match(body,/fill="#447abb"/)
  const ask={...s,config:settings({permissions:{read:'ask'}})}
  assert.doesNotMatch(qualityReport(ask,file).body,/onerror|#447abb|Realistic Vision|Оценка по снимкам|Автор видел|Сюжет проверен|создано повторно/)
  const revoked={...s,config:settings({permissions:{read:'deny'}})}
  assert.deepEqual(qualityReport(revoked,file),{hidden:true})
  const manual=result('quality.check',verification)
  assert.doesNotMatch(qualityReport(s,manual).body,/Дизайн модели|onerror/)
  verification.assembled=true
  assert.doesNotMatch(qualityReport(s,file).body,/Дизайн модели|onerror/)
  verification.assembled=false
  delete verification.originalDesign
  assert.doesNotMatch(qualityReport(s,file).body,/Готовый макет|Дизайн модели|onerror/)
})

test('layout reports distinguish incomplete, broken and passing checks, keeping unsafe text inert',async()=>{
  const {qualityReport}=await import('../public/quality-ui.mjs')
  const render=data=>qualityReport(state(),result('layout.check',data)).body
  const base={widths:[{width:320,overflow:12,topClip:48,textOverlap:15,brokenImages:1,unnamed:2,lowContrast:3,examples:[poison]}],errors:[poison],blocked:0,ok:false}
  const failed=render(base)
  const findings=render({...base,errors:[],widths:[{width:390,placeholderLinks:6,mouseOnly:4}]})
  assert.match(findings,/390 px/)
  assert.match(findings,/ссылк/i)
  assert.match(findings,/клавиатур/i)
  assert.doesNotMatch(findings,/Пройдено/i)
  assert.match(failed,/320 px/)
  assert.match(failed,/12 px/)
  assert.match(failed,/Слабый контраст[^0-9]*3/)
  assert.match(failed,/Обрезано сверху[^0-9]*48 px/)
  assert.match(failed,/Наложение текста[^0-9]*15 px/)
  assert.match(render({...base,widths:[{width:390,coveredControls:2}]}),/Перекрытые элементы управления 2/)
  assert.match(render({...base,lightResponse:false}),/Рост яркости не обнаружен/)
  assert.match(render({...base,lightResponse:true}),/Рисунок стал ярче/)
  assert.doesNotMatch(render({...base,lightResponse:'true'}),/Рисунок стал ярче|Рост яркости/)
  assert.match(render({...base,widths:[{width:320,smallArt:61}]}),/Мелкое главное изображение 61 px/)
  assert.match(render({...base,switches:{tested:3,distinct:1}}),/Вариантов текста после переключения 1\/3/)
  assert.doesNotMatch(render({...base,switches:{tested:3,distinct:poison}}),/Вариантов текста/)
  assert.match(failed,/&lt;img/)
  assert.doesNotMatch(failed,/<img/)
  assert.match(render({...base,widths:[],ok:null,errors:[],blocked:1}),/неполная/i)
  assert.match(render({...base,widths:[{width:1280}],ok:true,errors:[]}),/Пройдено/)
  const revoked={...state(),config:settings({permissions:{browser:'deny'}})}
  assert.deepEqual(qualityReport(revoked,result('layout.check',base)),{hidden:true})
  const saved=result('files.create',{})
  saved.detail.verification={kind:'html',originalDesign:true,errors:[],warnings:[],layout:base}
  const report=qualityReport(state(),saved).body
  assert.match(report,/Дизайн модели/)
  assert.match(report,/Код · HTML/)
  assert.doesNotMatch(report,/Проверка без запуска/)
  assert.match(report,/Вёрстка · Ошибки/)
  assert.match(report,/320 px/)
  assert.match(report,/&lt;img/)
  assert.doesNotMatch(report,/<img/)
  for (const hidden of [revoked,{...state(),installed:['files']},{...state(),config:settings({permissions:{read:'ask'}})}]) {
    const body=qualityReport(hidden,saved).body
    assert.match(body,/Дизайн модели/)
    assert.match(body,/Проверка без запуска/)
    assert.doesNotMatch(body,/320 px|onerror/)
  }
  const clean=render({ok:true,widths:[{width:320},{width:390},{width:1280}],errors:[]})
  assert.match(clean,/320 px[\s\S]*390 px[\s\S]*1280 px/)
  assert.equal(clean.match(/Пройдено/g)?.length,1)
})

test('code navigation results are bounded and access revocation hides stored details',async()=>{
  const {qualityReport}=await import('../public/quality-ui.mjs')
  const s=state()
  const hits=result('navigator.find',{matches:[{path:poison,line:18,kind:'definition',text:poison}],limited:true,scanned:40},undefined)
  const outline=result('navigator.outline',{symbols:[{name:poison,kind:'class',line:9}]},'src/file.ts')
  for (const m of [hits,outline]) {
    const body=qualityReport(s,m).body
    assert.match(body,/&lt;img/)
    assert.doesNotMatch(body,/<img/)
    assert.match(body,m===hits?/18/:/9/)
  }
  assert.match(qualityReport(s,hits).body,/40/)
  for (const config of [settings({mode:'chat'}),settings({permissions:{read:'deny'}})])
    assert.deepEqual(qualityReport({...s,config},hits),{hidden:true})
  assert.deepEqual(qualityReport({...s,installed:[]},hits),{hidden:true})
  assert.doesNotMatch(qualityReport(s,{...hits,content:'{"matches":'}).body,/matches/)
})

test('layout action uses only the latest known successful file, respects access and rechecks on dispatch',async()=>{
  const {layoutAction}=await import('../public/quality-ui.mjs')
  const s=state()
  const first=result('files.create',{},'Demo\\Index.HTML',1)
  const last=result('site.open',{},'demo/index.html',2)
  s.messages=[first,last]
  assert.deepEqual(layoutAction(s,2,false),{tool:'layout.check',args:{path:'demo/index.html'}})
  assert.equal(layoutAction(s,1,false),undefined)
  assert.equal(layoutAction(s,2,true),undefined)
  assert.equal(layoutAction(s,3,false),undefined)
  assert.equal(layoutAction({...s,installed:['files']},2,false),undefined)
  for (const mode of ['readonly','chat']) assert.equal(layoutAction({...s,config:settings({mode})},2,false),undefined)
  for (const p of ['web','read','browser','launch'])
    assert.equal(layoutAction({...s,config:settings({permissions:{[p]:'deny'}})},2,false),undefined)
  for (const patch of [{tool:'terminal.run'},{failed:true},{skipped:true},{path:'plain.txt'},{path:'https://foo/index.html'},
    {path:'../private/index.html'},{path:'.git/test.html'},{path:'C:\\test.html'}]) {
    const m={...last,detail:{...last.detail,...patch}}
    assert.equal(layoutAction({...s,messages:[m]},2,false),undefined)
  }
  s.messages.push(result('quality.check',{},'demo/index.html',3))
  assert.equal(layoutAction(s,2,false),undefined)
  assert.equal(layoutAction(s,3,false)?.tool,'layout.check')
  s.installed=['layout','files']
  assert.equal(layoutAction(s,3,false),undefined)
  assert.equal(layoutAction(s,2,false)?.tool,'layout.check')
  s.messages.push(...Array(24).fill({role:'assistant'}))
  assert.equal(layoutAction(s,2,false),undefined)
})

test('a missing layout plugin is discoverable on the latest design without installing or launching it',async()=>{
  const {layoutAction,layoutButton}=await import('../public/quality-ui.mjs')
  const site=result('files.create',{},'index.html',8)
  site.detail.verification={originalDesign:true,kind:'html'}
  const s={...state(),installed:['files'],messages:[site]}
  const link=layoutButton(s,site,false)
  assert.match(link,/data-action="plugin" data-id="layout"/)
  assert.doesNotMatch(link,/index\.html|data-action="(?:install|check-layout)"/)
  assert.equal(layoutAction(s,8,false),undefined)
  assert.equal(layoutButton(s,site,true),'')
  for (const patch of [{mode:'chat'},{mode:'readonly'},{permissions:{read:'deny'}},{permissions:{browser:'deny'}}])
    assert.equal(layoutButton({...s,config:settings(patch)},site,false),'')
  assert.equal(layoutButton({...s,installed:[]},site,false),'')
  s.messages.push(result('files.create',{},'page.html',9))
  assert.equal(layoutButton(s,site,false),'')
  assert.equal(layoutButton(s,s.messages.at(-1),false),'')
})

test('a second design reuses only the latest plain request and never embeds the request in its button',async()=>{
  const {designVariant,designVariantButton}=await import('../public/quality-ui.mjs')
  const s=state(),m=result('files.create',{})
  m.detail.verification={kind:'html',designVariant:true}
  const user={role:'user',seq:8,content:'Сделай сайт студии «Art» '+poison,detail:{attachments:[]}}
  s.messages=[user,m,result('site.open',{},'index.html',11)]
  const expected=user.content+'\nДругой дизайн с нуля, с новой композицией и типографикой. Все требования остаются в силе.'
  assert.equal(designVariant(s,10,false),expected)
  const html=designVariantButton(s,m,false)
  assert.match(html,/data-action="design-variant" data-id="10"/)
  assert.doesNotMatch(html,/Art|<img|index\.html/)
  assert.equal(designVariant(s,10,false,expected.length-1),undefined)
  user.content=expected
  assert.equal(designVariant(s,10,false),expected)
  user.content='Build a website for «Слой»'
  assert.equal(designVariant(s,10,false),user.content+'\nA different design from scratch, with new composition and typography. Keep all original requirements.')
  user.content='a'.repeat(1999)
  assert.equal(designVariant(s,10,false,64000),undefined)
})

test('design variants recheck the accepted file, current request, active task and permissions',async()=>{
  const {designVariant,designVariantButton}=await import('../public/quality-ui.mjs')
  const s=state(),m=result('files.create',{})
  m.detail.verification={kind:'html',designVariant:true}
  const user={role:'user',seq:9,content:'Создай сайт музея',detail:{}}
  s.messages=[user,m]
  assert.ok(designVariant(s,10,false))
  assert.equal(designVariantButton(s,m,true),'')
  assert.equal(designVariant({...s,id:12,active:[12]},10,false),undefined)
  assert.equal(designVariant(s,9,false),undefined)
  assert.equal(designVariant({...s,installed:[]},10,false),undefined)
  for (const messages of [[m],[user,m,{...user,seq:11}],[user,m,{...m,seq:11}]]) {
    assert.equal(designVariant({...s,messages},10,false),undefined)
  }
  for (const patch of [{manual:true},{attachments:['file.txt']},{skill:'studio'},{create:'file.html'}]) {
    assert.equal(designVariant({...s,messages:[{...user,detail:patch},m]},10,false),undefined)
  }
  for (const patch of [{failed:true},{skipped:true},{tool:'site.open'},{path:'demo.css'},{verification:{}}]) {
    const changed={...m,detail:{...m.detail,...patch}}
    assert.equal(designVariant({...s,messages:[user,changed]},10,false),undefined)
  }
  for(const options of [{mode:'chat'},{mode:'readonly'},{permissions:{write:'deny'}},{permissions:{read:'ask'}},{permissions:{read:'deny'}}])
    assert.equal(designVariant({...s,config:settings(options)},10,false),undefined)
})

test('quality controls and compact status labels cover the app locales',async()=>{
  const {quickSitesControl,qualityReport,layoutButton,designVariantButton}=await import('../public/quality-ui.mjs')
  const s=state(),m=result('files.create',{})
  m.detail.verification={kind:'html',errors:[],warnings:[],assembled:true,repairs:1,designVariant:true}
  s.messages=[{role:'user',seq:9,content:'Build a website',detail:{}},m]
  const strings=new Set(),origins=new Set(),variants=new Set()
  for(const [responseLanguage,,name] of languages) {
    if (!name) continue
    setLanguage({responseLanguage})
    const label=quickSitesControl(true)
    strings.add(label)
    Object.assign(m.detail.verification,{assembled:false,originalDesign:false})
    const standard=qualityReport(s,m).body
    m.detail.verification.assembled=true
    const assembled=qualityReport(s,m).body
    Object.assign(m.detail.verification,{assembled:false,originalDesign:true})
    const original=qualityReport(s,m).body
    assert.notEqual(assembled,standard)
    assert.notEqual(original,standard)
    assert.notEqual(original,assembled)
    origins.add(original.split(' · ')[0])
    const variant=designVariantButton(s,m,false)
    variants.add(variant)
    const html=label+assembled+original+layoutButton(s,m,false)+variant
    assert.match(html,/data-action="design-variant"/)
    assert.match(html,/data-action="check-layout"/)
    assert.doesNotMatch(html,/undefined|\[object Object\]/)
    if (responseLanguage==='en') assert.doesNotMatch(html,/[а-яё]/iu)
  }
  setLanguage({responseLanguage:'ru'})
  assert.equal(strings.size,17)
  assert.equal(origins.size,17)
  assert.equal(variants.size,17)
})
