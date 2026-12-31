// Real browser, consent UI and local store. Mock only requests to GitHub.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {writeFile,mkdtemp,rm} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createForge} from '../src/forge/index.mjs'
import {startServer} from '../src/server.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const home=await mkdtemp(path.join(os.tmpdir(),'fc-forge-browser-'))
let browser,app
try {
  const sha='b'.repeat(40)
  const repo='user/project'
  const uploads=[]
  const request=async(url,{method,body})=>{
    const route=url.slice(('https://api.github.com/repos/'+repo).length)
    const json=data=>Response.json(data)
    if(route==='') return json({id:42,full_name:repo,default_branch:'main',private:false})
    if(method==='GET') {
      if(route==='/branches/main')return json({name:'main',commit:{sha}})
      if(route.startsWith('/branches?'))return json([{name:'main',commit:{sha}}])
      if(route.startsWith('/git/trees/'))return json({tree:[{path:'index.html',mode:'100644',type:'blob',sha}],sha})
      if(route.startsWith('/contents/'))return json({type:'file',content:Buffer.from('<p>Old</p>').toString('base64'),encoding:'base64'})
      if(route==='/pages' && uploads.length) return json({html_url:'https://user.github.io/project/',status:'building',source:{branch:'free-code-pages',path:'/'}})
      return new Response(null,{status:404})
    }
    uploads.push([url,body])
    return json({sha})
  }
  app=await startServer({home,seed:{responseLanguage:'ru',model:{model:'demo:9b'}}})
  const {store}=app.api, project=store.projects()[0]
  store.set('modelWelcome',true)
  await writeFile(path.join(project.root,'index.html'),'<p>New</p>')
  await writeFile(path.join(project.root,'.env'),'do not send')
  const run=createForge({request,seal:null})
  const call=app.api.call.bind(app.api)
  app.api.call=(input,signal)=>input.op==='forge'?run(store,input,signal):call(input,signal)
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage({locale:'ru-RU',viewport:{width:1024,height:810},reducedMotion:'reduce'})
  page.setDefaultTimeout(15000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(app.url)
  await page.waitForSelector('.chat-row.active')
  await page.click('#sidebar [data-action=forge]')
  await page.waitForSelector('#forge-repo')
  const click=name=>page.locator('[data-do="'+name+'"]').first().click()
  const check=async()=>{
    for(const width of [320,390,800,1024]) {
      await page.setViewportSize({width,height:800})
      const bad=await page.locator('#dialog .forge,#dialog .forge-panel,#dialog [data-card]').evaluateAll(nodes=>
        nodes.filter(el=>el.clientWidth && el.scrollWidth-el.clientWidth>3).map(el=>[el.className,el.scrollWidth-el.clientWidth]))
      assert.deepEqual(bad,[],width.toString())
    }
  }
  await check()
  await page.fill('#forge-repo',repo)
  await page.fill('#forge-token','mock-credential')
  await click('connect')
  await click('status')
  await click('read')
  await page.waitForSelector('#forge-content:visible')
  assert.equal(await page.innerText('#forge-content'),'<p>Old</p>')
  await click('home')
  await click('pages')
  await page.waitForSelector('#forge-pick label')
  assert.doesNotMatch(await page.innerText('#forge-pick'),/\.env/)
  await check()
  await click('all')
  await click('preview')
  await page.waitForSelector('#forge-allow')
  await check()
  assert.equal(uploads.length,0)
  assert.equal(await page.locator('[data-do=submit]').isDisabled(),true)
  assert.doesNotMatch(await page.innerText('.forge'),/mock-credential/)
  await page.check('#forge-allow')
  await click('submit')
  await page.waitForSelector('.forge a[href="https://user.github.io/project/"]')
  assert.equal(uploads.length,6)
  assert.doesNotMatch(JSON.stringify(uploads),/mock-credential|do not send/)
  await click('browser')
  await check()
  await click('prompt')
  assert.match(await page.inputValue('#prompt'),/https:\/\/github\.com\/user\/project/)
  // Exercise live translations including the actual consent text. No write
  // is submitted from the locale checks and no real network is available.
  for(const width of [320,1024]) {
    await page.setViewportSize({width,height:800})
    const count=await page.evaluate(async project=>{
      const {setLanguage,t}=await import('/i18n.mjs')
      const {openForge}=await import('/forge.mjs')
      const {languages}=await import('/languages.mjs')
      const locales=languages.filter(([,,name])=>name)
      const dialog=document.querySelector('#dialog')
      const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve))
      for(const [language] of locales) {
        setLanguage({responseLanguage:language})
        await openForge(project,()=>{})
        const root=dialog.querySelector('.forge')
        const click=async name=>{
          const button=root.querySelector('[data-do="'+name+'"]')
          if(!button)throw Error(language+' missing '+name+' '+root.innerText)
          button.click()
          while(root.inert)await frame()
        }
        const check=key=>{
          const text=root.textContent
          if(!text.includes(t(key)))throw Error(language+' missing '+key+' '+text)
          for(const el of [dialog,root,...root.querySelectorAll('.forge-panel,[data-card],button')]){
            if(el.clientWidth && el.scrollWidth-el.clientWidth>3)
              throw Error(language+' overflow '+el.className+' '+el.clientWidth+' '+el.scrollWidth+' '+el.innerText.slice(0,40))
          }
        }
        check('Ветки и файлы')
        await click('pages')
        check('Проверить перед отправкой')
        await click('all')
        await click('preview')
        check('Подтверждаю отправку этих файлов в отдельную ветку и публикацию сайта в интернете.')
        if(!root.querySelector('[data-do=submit]').disabled)throw Error('Missing consent')
        await click('browser')
        check('Подготовить запрос в чат')
        const closed=new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}))
        dialog.close()
        await closed
      }
      return locales.length
    },project.id)
    assert.equal(count,17)
  }
  assert.equal(uploads.length,6)
  assert.deepEqual(errors,[])
  console.log('Forge UI: connection, repository read, 4 widths, Pages approval, browser prompt, 17 languages')
} finally {
  await browser?.close()
  await app?.close()
  await rm(home,{recursive:true,force:true,maxRetries:3})
}
