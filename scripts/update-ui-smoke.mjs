// Optional browser regression. Only the release feed and installer handoff are simulated.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {mkdtemp, mkdir, writeFile, rm, realpath} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {startServer} from '../src/server.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const dir=await realpath(await mkdtemp(path.join(tmpdir(),'fc-update-ui-')))
const root=path.join(dir,'Programs','Free Code')
const repo='https://github.com/22mtncode8/Free-Code'
const tag='v1.0.1'
const payload=Buffer.from('test update, never executable')
const hash=data=>createHash('sha256').update(data).digest('hex')
const sums=Buffer.from(hash(payload)+'  Free-Code-Setup-x64.exe\n')
const release={draft:false,prerelease:false,tag_name:tag,html_url:repo+'/releases/tag/'+tag,body:'Обновление для проверки интерфейса',
  assets:['Free-Code-Setup-x64.exe','SHA256SUMS.txt'].map(name=>({
    name,state:'uploaded',size:name.endsWith('exe')?payload.length:sums.length,
    digest:'sha256:'+hash(name.endsWith('exe')?payload:sums),browser_download_url:repo+'/releases/download/'+tag+'/'+name
  }))}
let app,browser
try {
  await mkdir(root,{recursive:true})
  await writeFile(path.join(root,'free-code.install'),'test')
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']})
  for(const installed of [true,false]){
    let checks=0,downloads=0,launches=0,finish
    app=await startServer({home:path.join(dir,String(installed)),seed:{responseLanguage:'ru'},onUpdate:()=>{},updates:{
      currentVersion:'1.0.0',releases:[{version:'1.0.0',title:'Тест',changes:['Проверка'],showWhatsNew:false}],
      platform:'win32',arch:'x64',root:installed?root:dir,localAppData:dir,
      request:async url=>{
        if(url.endsWith('/latest')) {
          checks++
          if(checks===2 || checks===3) throw Error('offline')
          return Response.json(checks===1?{...release,tag_name:'v1.0.0',html_url:repo+'/releases/tag/v1.0.0',
            assets:release.assets.map(a=>({...a,browser_download_url:a.browser_download_url.replace(tag,'v1.0.0')}))}:release)
        }
        assert.ok(installed && release.assets.some(a=>a.browser_download_url===url))
        const data=url.endsWith('.txt')?sums:++downloads===1?Buffer.alloc(payload.length):payload
        return Object.defineProperty(new Response(data),'url',{value:url})
      },
      launch:async()=>{
        launches++
        await new Promise(resolve=>{finish=resolve})
      }
    }})
    app.api.store.set('modelWelcome',true)
    const page=await browser.newPage({locale:'ru-RU',viewport:{width:1366,height:768}})
    page.setDefaultTimeout(7500)
    const errors=[]
    page.on('pageerror',err=>errors.push(err.message))
    await page.route('**/*',r=>new URL(r.request().url()).origin===app.origin?r.continue():r.abort())
    await page.goto(app.url)
    const trigger=page.locator('#app-update')
    await page.waitForFunction(()=>document.querySelector('#app-update small')?.textContent==='v1.0.0')
    assert.match(await trigger.innerText(),/Обновления/)
    await trigger.click()
    await page.locator('#update-view').getByText('Установлена актуальная версия.').waitFor()
    assert.equal(await trigger.evaluate(e=>e.nextElementSibling.dataset.action),'settings')
    await page.locator('[data-action=check-updates]').click()
    await page.locator('.update-error').waitFor()
    await page.getByRole('button',{name:'Проверить снова'}).click()
    await page.locator('#app-update.has-update').waitFor()
    await page.locator('.update-offer summary').click()
    await page.getByText(release.body).waitFor()
    await page.keyboard.press('Escape')
    await page.locator('#update-view').waitFor({state:'hidden'})
    for(const [width,height] of [[1366,768],[1024,600],[768,800],[390,844],[320,640]]){
      await page.setViewportSize({width,height})
      const expand=page.locator('#expand')
      if(await expand.isVisible() && !await trigger.evaluate(e=>e.getBoundingClientRect().right>10))await expand.click()
      if(width===320) {
        await trigger.focus()
        await page.keyboard.press('Enter')
      } else await trigger.click()
      assert.match(await trigger.innerText(),/Обновить Free Code/)
      assert.equal(await trigger.evaluate(e=>e.scrollWidth-e.clientWidth),0)
      assert.match(await trigger.innerText(),/1\.0\.1/)
      const cta=page.locator(installed?'[data-action=install-update]':'.update-download')
      await cta.waitFor()
      if(installed)assert.equal(await cta.isEnabled(),true)
      else {
        assert.equal(await cta.getAttribute('href'),release.html_url)
        assert.match(await page.locator('.update-offer').innerText(),/ZIP/)
      }
      const box=await cta.boundingBox()
      assert.ok(box.x>=0 && box.x+box.width<=width && box.y+box.height<=height,JSON.stringify(box))
      assert.equal(await page.locator('#update-view').evaluate(e=>e.scrollWidth-e.clientWidth),0)
      console.log(installed?'installed':'portable',width,await cta.innerText())
      await page.keyboard.press('Escape')
      await page.locator('#update-view').waitFor({state:'hidden'})

    }
    if(installed) {
      await page.setViewportSize({width:1366,height:768})
      const draft=page.locator('#prompt')
      await draft.fill('Несохранённый черновик')
      await trigger.click()
      const install=page.locator('[data-action=install-update]')
      await install.click()
      await page.getByText(/сохраните черновики/i).waitFor()
      assert.equal(downloads,0)
      await page.keyboard.press('Escape')
      assert.equal(await draft.inputValue(),'Несохранённый черновик')
      await draft.fill('')
      await trigger.click()
      await install.click()
      await page.getByText(/Не совпадает контрольная сумма/i).waitFor()
      assert.equal(launches,0)
      assert.ok(await install.isEnabled())
      await install.click()
      try {
        await page.getByText('Проверка SHA-256…').waitFor()
        assert.equal(await install.isEnabled(),false)
        assert.equal(launches,1)
        assert.equal(downloads,2)
      } finally { finish?.() }
      await page.getByText(/Установщик запущен/).waitFor()
    }
    assert.equal(checks,4)
    assert.deepEqual(errors,[])
    await page.close()
    await app.close()
    app=null
  }
} finally {
  await browser?.close()
  await app?.close()
  await rm(dir,{recursive:true,force:true})
}
