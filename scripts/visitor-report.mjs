// Optional acceptance test. Exercises the app button, stores its actual frames,
// then exercises the specified site independently using keyboard and pointer.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { startServer } from '../src/server.mjs'
import { paths } from '../src/paths.mjs'
import { serveGame } from '../src/diagnostics/local.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const [name,label]=process.argv.slice(2)
assert.match(name||'',/^(?:catalog-fixture|poster-fixture|live-react|replay-react|live-workshop|live-poster|rescued-poster|workshop-edit|workshop-auto)-[\w-]+$/)
assert.ok(label && label.length<=100)
const dir=path.resolve('.local','fc08-sites',name)
const source=await readFile(path.join(dir,'index.html'),'utf8')
const metadata=JSON.parse(await readFile(path.join(dir,'run.json'),'utf8'))
const out=await mkdtemp(path.join(dir,'check-'))
const home=await mkdtemp(path.join(tmpdir(),'fc-visitor-ui-'))
const settings={locale:'ru-RU',reducedMotion:'no-preference'}
const widths=[320,390,768,1440]
const actions=[]
const errors=[]
let app,browser,page,site
const save=(name,data)=>writeFile(path.join(out,name),data,{flag:'wx'})
const screenshot=(page,name)=>page.screenshot({path:path.join(out,name+'.png'),animations:'disabled'})
try{
  console.log('Report',out)
  app=await startServer({home,seed:{permissions:{read:'ask',browser:'ask',launch:'ask',web:'ask',shell:'deny'},
    responseLanguage:'ru',projectContext:false},updates:{request:async()=>Response.json({tag_name:'v0.7.0'})}})
  const {store}=app.api,root=store.projects()[0].root
  store.set('modelWelcome',true)
  store.set('installed',['files','code','layout','quality'])
  await copyFile(path.join(dir,'index.html'),path.join(root,'index.html'))
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu','--mute-audio']})
  page=await browser.newPage({...settings,viewport:{width:1366,height:900}})
  page.setDefaultTimeout(45000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==app.origin){errors.push('Unexpected request to '+url.origin);return route.abort()}
    if(url.pathname==='/hf-search')return route.fulfill({json:{models:[]}})
    return route.continue()
  })
  await page.goto(app.url)
  await page.waitForSelector('.chat-row.active')
  await page.click('#file-toggle')
  await page.click('#files [data-action=preview][data-id="index.html"]')
  await page.click('[data-action=visit-file]')
  await page.fill('[name=visit-label]',label)
  const response=page.waitForResponse(r=>r.url()===app.origin+'/api' && r.request().postDataJSON().op==='visitorCheck')
  await page.click('[data-visit=run]')
  const {snapshots=[],...report}=await (await response).json()
  await save('report.json',JSON.stringify({name,source:metadata.source,label,report},null,2))
  console.log(report.summary||report.error)
  assert.deepEqual(snapshots.map(s=>s.width),widths)
  for(const item of snapshots){
    for(const phase of ['before','after'])await save(item.width+'-'+phase+'.jpg',Buffer.from(item[phase],'base64'))
    await page.click('[data-visit="'+item.width+'"]')
    await page.waitForFunction(()=>[...document.querySelectorAll('.visitor-shots img')].every(el=>el.naturalWidth>0))
    if([390,1440].includes(item.width))await screenshot(page,'app-'+item.width)
  }
  await page.setViewportSize({width:320,height:780})
  assert.ok(await page.locator('#dialog .body').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await screenshot(page,'app-mobile')
  assert.deepEqual(report.errors,[])
  assert.equal(report.blocked,0)
  assert.ok(source.includes('THIRD_PARTY_NOTICES'),'Attribution missing from site')
  await page.close()
  const ctx={...paths(root),root,signal:AbortSignal.timeout(60000)}
  site=await serveGame(ctx,'index.html')
  for(const width of widths){
    const p=await browser.newPage({...settings,viewport:{width,height:800},isMobile:width<768,hasTouch:width<768})
    p.setDefaultTimeout(7000)
    p.on('pageerror',error=>errors.push(error.message))
    await p.route('**/*',route=>{
      const req=route.request()
      const url=new URL(req.url())
      if(url.origin!==site.origin || req.method()!=='GET'){
        errors.push('Unexpected site request to '+url.origin)
        return route.abort()
      }
      return route.continue({headers:{...req.headers(),...site.headers}})
    })
    await p.goto(site.origin+'/')
    const select=p.locator('select').filter({has:p.getByRole('option',{name:label,exact:true})})
    const dropdown=await select.count()===1
    const control=dropdown?select:p.getByText(label,{exact:true}).first()
    await control.waitFor()
    const before=await p.locator('body').innerText()
    const reactCatalog=/^(?:live|replay)-react-/.test(name)
    const articles=reactCatalog ? p.locator(await p.locator('article').count()?'article':
      await p.locator('.card').count()?'.card':'div:has(> div > svg):has(> div > h3)') : null
    const original=articles ? await articles.allInnerTexts() : []
    // Independent check in the ceramic catalogue. Inspect Chrome's paint hit
    // stack under actual text lines after each filter, including off-screen rows.
    const titleHits=async()=>articles.evaluateAll(async rows=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      let headings=0,hits=0
      for(const row of rows) {
        const heading=row.querySelector('svg + :is(h1,h2,h3,h4,h5,h6,figcaption)')
        if(!heading)continue
        const drawing=heading.previousElementSibling
        headings++
        heading.scrollIntoView({block:'center',behavior:'instant'})
        const range=document.createRange()
        range.selectNodeContents(heading)
        let hit=false
        for(const r of range.getClientRects()) {
          for(let y=r.top+1;!hit && y<r.bottom;y+=3)
            for(let x=r.left+1;!hit && x<r.right;x+=3)
              hit=document.elementsFromPoint(x,y).some(node=>node instanceof SVGGeometryElement && drawing.contains(node))
        }
        if(hit)hits++
      }
      window.scrollTo({top:0,behavior:'instant'})
      return {headings,hits}
    })
    const checkArt=articles && await articles.locator('svg + h2').count()===original.length && original.length>0
    const initialArt=checkArt?await titleHits():null
    // A clipped accordion can expose identical innerText while collapsed.
    // Verify its real height and a subsequent category selection independently.
    const panel=p.locator('#filterPanel')
    const accordion=name.includes('workshop') && await panel.count()===1
    const height=async()=>accordion ? (await panel.boundingBox())?.height||0 : 0
    const closed=await height()
    const overflow=await p.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)
    const notices=await p.evaluate(()=>document.querySelector('#fc-design-notices')?.content.textContent||'')
    assert.ok(notices.includes('THIRD_PARTY_NOTICES'))
    if(!actions.length)await save('THIRD_PARTY_NOTICES',notices)
    let tabCount=0
    while(tabCount<24 && !await control.evaluate(el=>el===document.activeElement || document.activeElement?.contains(el)&&document.activeElement!==document.body)){
      await p.keyboard.press('Tab')
      tabCount++
    }
    const focus=await control.evaluate(el=>el===document.activeElement || document.activeElement?.contains(el)&&document.activeElement!==document.body)
    if(focus && dropdown) {
      const index=await control.evaluate((el,label)=>Array.from(el.options).findIndex(o=>o.label===label),label)
      assert.ok(index>=0 && index<30)
      await p.keyboard.press('Home')
      for(let i=0;i<index;i++)await p.keyboard.press('ArrowDown')
      assert.equal(await control.evaluate(el=>el.selectedOptions[0].label),label)
    } else if(focus)await p.keyboard.press('Enter')
    await p.waitForTimeout(accordion?600:300)
    const expanded=await height()
    const keyboardChanged=before!==await p.locator('body').innerText() || expanded>closed+30
    await p.reload()
    if(dropdown)await control.selectOption({label})
    else await control.click()
    await p.waitForTimeout(accordion?600:300)
    const after=await p.locator('body').innerText()
    const clicked=await height()
    const check={width,overflow,tabCount,focus,keyboardChanged,action:dropdown?'selectOption':'click',
      [dropdown?'selectionChanged':'clickChanged']:before!==after || clicked>closed+30,
      before:before.slice(0,600),after:after.slice(0,600)}
    actions.push(check)
    if(accordion){
      check.panelHeights={closed,expanded,clicked}
      const cards=p.locator('article:visible')
      const all=await cards.count()
      const category=panel.getByText('Ремонт',{exact:true})
      check.categoryFocusable=await category.evaluate(el=>el.tabIndex>=0)
      if(name.startsWith('workshop-auto-')||name.startsWith('workshop-edit-')){
        assert.ok(check.categoryFocusable)
        const cycle=async()=>{
          await control.focus()
          for(let index=0;index<10;index++){
            await p.keyboard.press('Tab')
            if(await category.evaluate(el=>document.activeElement===el))return true
          }
          return false
        }
        assert.equal(await cycle(),true)
        await p.keyboard.press('Enter')
        check.byKeyboard=await cards.count()
        assert.equal(check.byKeyboard,3)
        await panel.getByText('Все услуги',{exact:true}).click()
        assert.equal(await cards.count(),all)
      }
      await category.click()
      const remaining=await cards.count()
      check.repair={all,remaining}
      assert.ok(remaining>0 && remaining<all)
      assert.equal(await p.locator('article[data-cat="repair"]:visible').count(),remaining)
      await screenshot(p,width+'-repair')
      if(name.startsWith('workshop-auto-')){
        assert.equal(await p.locator('a[href="#"],a[href=""]').count(),0)
        const disclosure=p.locator('summary:visible').first()
        await disclosure.focus()
        await p.keyboard.press('Enter')
        assert.ok(await p.locator('details[open]').count())
        check.localNote=await p.locator('details[open]').first().innerText()
        await screenshot(p,width+'-notice')
      }
      if(name.startsWith('workshop-edit-')){
        assert.ok(check.categoryFocusable)
        const total=p.locator('.total')
        await p.getByRole('button',{name:'Добавить в расчёт'}).first().click()
        assert.match(await total.innerText(),/Выбрано 1 · от 2\s500 ₽/)
        check.estimate=await total.innerText()
        await p.getByRole('button',{name:'Убрать из расчёта'}).first().click()
        assert.match(await total.innerText(),/Выбрано 0 · от 0 ₽/)
      }
    }
    if(/^(?:live|rescued)-poster-/.test(name)){
      assert.match(before,/Смешение красок/iu)
      assert.doesNotMatch(before,/Ручная печать/iu)
      assert.match(after,/Ручная печать/iu)
      assert.doesNotMatch(after,/Смешение красок/iu)
      await p.getByRole('button',{name:'12 июля',exact:true}).click()
      assert.match(await p.locator('body').innerText(),/Смешение красок/iu)
      check.reversible=true
    }
    if(articles) {
      const cups=original.filter(s=>/Чашка|(?:^|\n)Чашки(?:\n|$)/iu.test(s))
      const vases=original.filter(s=>/Ваза|(?:^|\n)Вазы(?:\n|$)/iu.test(s))
      assert.ok(cups.length>=2 && vases.length>=2 && original.length>=6)
      assert.equal(cups.length+vases.length,original.length)
      const search=p.getByRole(await p.getByRole('searchbox').count()?'searchbox':'textbox')
      const choose=category=>dropdown?select.selectOption({label:category}):p.getByRole('button',{name:category,exact:true}).click()
      check.cups=await articles.count()
      assert.deepEqual(await articles.allInnerTexts(),cups)
      const [query,match]=cups.some(s=>s.includes('Утро'))?['утРО','Утро']:['доЖДЬ','Дождь']
      assert.equal(cups.filter(s=>s.includes(match)).length,1)
      await search.fill(query)
      assert.equal(await articles.count(),1)
      assert.ok((await articles.innerText()).includes(match))
      await choose('Вазы')
      assert.equal(await articles.count(),0)
      check.emptyMessage=/ничего не найдено|нет результатов|ничего не нашли/iu.test(await p.locator('body').innerText())
      await search.clear()
      check.vases=await articles.count()
      assert.deepEqual(await articles.allInnerTexts(),vases)
      if(checkArt)check.art={initial:initialArt,vases:await titleHits()}
      await choose('Все')
      check.total=await articles.count()
      assert.deepEqual(await articles.allInnerTexts(),original)
      if(checkArt)check.art.reset=await titleHits()
      check.search=`${query} → ${match} → Вазы (0) → сброс (${check.vases}) → Все (${check.total})`
      const shapes=await articles.evaluateAll(nodes=>nodes.map(el=>[...el.querySelectorAll('svg path,svg rect,svg circle,svg ellipse,svg polygon')]
        .map(shape=>[shape.localName,...['d','x','y','width','height','cx','cy','r','rx','ry','points','transform'].map(k=>shape.getAttribute(k))])))
      check.distinctShapes=new Set(shapes.map(s=>JSON.stringify(s))).size
      check.svg=await articles.locator('svg').count()
      assert.ok(check.svg>=check.total)
      check.repeatedIds=await p.locator('svg [id]').evaluateAll(nodes=>nodes.length-new Set(nodes.map(el=>el.id)).size)
      const buy=p.getByRole('button',{name:/^(Купить|В корзину)$/u})
      if(await buy.count()){
        const full=await p.locator('body').innerText()
        p.once('dialog',async dialog=>{check.dialog=dialog.message().slice(0,120);await dialog.dismiss()})
        await buy.first().click()
        await p.waitForTimeout(170)
        check.buyTextChanged=full!==await p.locator('body').innerText()
      }
    }
    if(name.startsWith('catalog')){
      assert.equal(await p.locator('article').count(),2)
      await p.getByRole('searchbox').fill('Кобальт')
      assert.equal(await p.locator('article').count(),1)
      assert.match(await p.locator('article').innerText(),/Поле 05/)
      check.search='Кобальт → Поле 05'
    }
    if(name.startsWith('poster')){
      assert.match(after,/Воздушный чертёж/)
      await p.getByRole('button',{name:'20 июня'}).click()
      assert.match(await p.locator('body').innerText(),/Петля времени/)
      check.thirdDate='20 июня → Петля времени'
    }
    await p.close()
  }
  await save('actions.json',JSON.stringify(actions,null,2))
  assert.deepEqual(errors,[])
  assert.ok(actions.every(a=>(a.selectionChanged??a.clickChanged) && a.keyboardChanged && a.focus && a.overflow<=1))
  if(process.argv.includes('--strict-art'))for(const action of actions) {
    for(const phase of ['initial','vases','reset']) {
      const expected=phase==='vases'?action.vases:action.total
      assert.deepEqual(action.art?.[phase],{headings:expected,hits:0},'Painted SVG under heading, '+action.width+', '+phase)
    }
  }
  console.log('Verified',name,label,actions.map(a=>[a.width,a.tabCount,a.action,a.selectionChanged??a.clickChanged,a.keyboardChanged]))
} catch(error){
  if(page && !page.isClosed())await screenshot(page,'failure').catch(()=>{})
  console.error(errors)
  throw error
} finally {
  await site?.close()
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
