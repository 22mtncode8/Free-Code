import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'
import { catalog } from '../src/catalog.mjs'

// Optional browser test. Uses local Chrome and Playwright installed for development.
const { chromium } = createRequire(import.meta.url)('playwright')
const site = process.env.FREE_CODE_SITE_PREVIEW
  ? new URL('./',pathToFileURL(path.resolve(process.env.FREE_CODE_SITE_PREVIEW,'index.html')))
  : new URL('../dist/site/',import.meta.url)
const browser = await chromium.launch({channel:'chrome',headless:true})
const page = await browser.newPage({viewport:{width:1440,height:940},locale:'ru-RU',acceptDownloads:true})
const errors = []
const loc = selector => page.locator(selector)
const click = selector => loc(selector).click()
const press = key => page.keyboard.press(key)
page.on('pageerror',error => errors.push(error.message))
page.on('console',message => { if (message.type()==='error') errors.push(message.text()) })
await page.route('https://api.github.com/**',route=>route.fulfill({json:[]}))
page.on('request',request => {
  if (!request.url().startsWith(site.href) && !request.url().startsWith('https://api.github.com/')) errors.push('External request '+request.url())
})
page.setDefaultTimeout(7500)
await page.addInitScript(() => {
  // Avoid changing the developer's clipboard while checking the precise copy payload.
  Object.defineProperty(navigator,'clipboard',{value:{writeText:async text => { window.copied = text }}})
})

async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}
async function download(selector,name) {
  const [file] = await Promise.all([page.waitForEvent('download'),click(selector)])
  assert.equal(file.suggestedFilename(),name)
  assert.equal(await file.failure(),null)
  const hash = await sha256(await file.path())
  assert.equal(hash,await sha256(new URL(name,site)))
  assert.equal(hash,await sha256(new URL('../'+name,site)))
  return hash
}
async function geometry(width,height=844) {
  await page.setViewportSize({width,height})
  const bodyWidth = await page.evaluate(()=>document.documentElement.scrollWidth)
  assert.ok(bodyWidth<=width,'Страница шире окна '+width+'px ('+bodyWidth+'px)')
}
async function loaded(selector) {
  await page.locator(selector).evaluate(img=>img.decode())
  assert.equal(await page.locator(selector).evaluate(img=>img.naturalWidth),1366)
}

async function checkDownloads(hash) {
  const preview=await browser.newPage({viewport:{width:1366,height:840}})
  preview.setDefaultTimeout(7500)
  preview.on('pageerror',error=>errors.push(error.message))
  const html=(await readFile(new URL('index.html',site),'utf8'))
    .replace(/data-repository="[^"]*"/,'data-repository="test/free-code"')
    .replace("connect-src 'none'","connect-src https://api.github.com")
  const asset={
    id:7,name:'Free-Code-Setup-x64.exe',state:'uploaded',size:Number(html.match(/data-bytes="(\d+)"/)[1]),
    digest:'sha256:'+hash,browser_download_url:'https://github.com/test/free-code/releases/download/v1/Free-Code-Setup-x64.exe'
  }
  let requests=0
  await preview.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin==='https://preview.invalid') {
      if(url.pathname==='/') return route.fulfill({body:html,contentType:'text/html; charset=utf-8'})
      return route.fulfill({path:fileURLToPath(new URL(url.pathname.slice(1),site))})
    }
    if(url.origin==='https://api.github.com' && url.pathname==='/repos/test/free-code/releases') {
      if(++requests===3) return route.abort()
      return route.fulfill({json:[{assets:[{...asset,download_count:1233+requests}]}],headers:{'Access-Control-Allow-Origin':'*'}})
    }
    errors.push('Unexpected request '+url)
    return route.abort()
  })
  await preview.clock.install()
  await preview.goto('https://preview.invalid/')
  await preview.locator('#downloads[data-state=ready]').waitFor()
  const link=preview.locator('.hero-copy [download]')
  assert.equal(await link.getAttribute('href'),asset.browser_download_url)
  assert.ok(await preview.locator('.digit').count()>0)
  await preview.selectOption('#language','en')
  assert.equal(await preview.locator('#download-number').textContent(),'1,234')
  await preview.emulateMedia({reducedMotion:'reduce'})
  await link.evaluate(element=>{
    element.addEventListener('click',event=>event.preventDefault())
    element.click()
  })
  assert.equal(await preview.locator('#download-number').textContent(),'1,234')
  await preview.clock.fastForward(61000)
  await preview.locator('#download-number',{hasText:'1,235'}).waitFor({state:'attached'})
  assert.equal(await preview.locator('.digit').count(),0)
  await preview.reload()
  assert.equal(await preview.locator('#download-number').textContent(),'1,235')
  assert.equal(requests,2)
  await preview.clock.fastForward(901000)
  await preview.locator('#downloads[data-state=stale]').waitFor()
  assert.equal(await preview.locator('#download-number').textContent(),'1,235')
  assert.equal(await link.getAttribute('href'),'Free-Code-Setup-x64.exe')
  // A new visitor with a blocked GitHub API should still see the verified
  // deployment total and use the exact release files on GitHub.
  await preview.evaluate(()=>localStorage.clear())
  const cached=html.replace('id="downloads"','id="downloads" data-total="1235" data-release="v1.0.0"')
  await preview.route('https://preview.invalid/',route=>route.fulfill({body:cached,contentType:'text/html; charset=utf-8'}))
  await preview.route('https://api.github.com/**',route=>route.fulfill({status:403,headers:{'Access-Control-Allow-Origin':'*'}}))
  await preview.reload()
  await preview.locator('#downloads[data-state=stale]').waitFor()
  assert.equal((await preview.locator('#download-number').textContent()).replace(/\D/g,''),'1235')
  assert.equal(await link.getAttribute('href'),'https://github.com/test/free-code/releases/download/v1.0.0/Free-Code-Setup-x64.exe')
  assert.equal(await preview.locator('.portable-link').getAttribute('href'),'https://github.com/test/free-code/releases/download/v1.0.0/Free-Code-win-x64.zip')
  await preview.close()
}

try {
  await page.goto(new URL('index.html',site).href)
  await page.evaluate(()=>document.fonts.ready)
  await loaded('.screen')
  assert.equal(await page.getAttribute('html','data-theme'),'dark')
  assert.ok(await page.evaluate(()=>document.fonts.check('16px Onest')))
  assert.ok(await page.evaluate(()=>document.getElementById('waves').width > 0))
  assert.doesNotMatch(await page.content(),/\{\{\w+\}\}/)
  const sum = await download('.hero-copy [download]','Free-Code-Setup-x64.exe')
  const checksum = await readFile(new URL('SHA256SUMS.txt',site),'utf8')
  assert.ok(checksum.includes(sum+'  Free-Code-Setup-x64.exe'))
  assert.equal(await loc('.hash code').textContent(),sum)
  const portableSum = await download('.portable-link','Free-Code-win-x64.zip')
  assert.ok(checksum.includes(portableSum+'  Free-Code-win-x64.zip'))
  assert.equal(await loc('.portable-link').getAttribute('data-sha'),portableSum)
  const sourceSum = await download('footer [download]:not([data-info])','Free-Code-source.zip')
  assert.ok(checksum.includes(sourceSum+'  Free-Code-source.zip'))
  console.log('All three downloads match the local release',sum)
  for(const [selector,name] of [['.repo','github'],['.donate','donate']]) {
    const link = loc(selector)
    if (await link.getAttribute('data-info')) {
      await link.click()
      await loc('#'+name+'[open]').waitFor()
      await press('Escape')
      await loc('#'+name).waitFor({state:'hidden'})
    } else {
      assert.match(await link.getAttribute('href'),/^https:\/\//)
      assert.equal(await link.getAttribute('target'),'_blank')
    }
  }

  await click('#theme')
  await page.reload()
  assert.equal(await page.getAttribute('html','data-theme'),'light')
  await click('#theme')
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.reload()
  assert.equal(await page.getAttribute('html','data-theme'),'dark')
  assert.equal(await page.evaluate(()=>document.getAnimations().length),0)

  const locales = await loc('#language option').evaluateAll(options=>options.map(option=>option.value))
  assert.equal(locales.length,17)
  for (const lang of locales) {
    await page.selectOption('#language',lang)
    assert.equal(await page.getAttribute('html','lang'),lang)
    assert.equal(await page.getAttribute('html','dir'),lang==='ar'?'rtl':'ltr')
    for (const width of [1440,940,790,390,320]) await geometry(width)
  }
  await geometry(1440)
  await page.selectOption('#language','en')
  await page.reload()
  assert.equal(await page.getAttribute('html','lang'),'en')
  assert.equal(await loc('#language').inputValue(),'en')
  assert.equal(await loc('#theme').getAttribute('aria-label'),'Switch to light theme')
  await loc('#downloads[data-state=waiting]').waitFor()
  assert.match(await loc('#download-status').textContent(),/Download stats available after release/)
  assert.doesNotMatch(await loc('main').innerText(),/[а-яё]/i)
  await click('[data-plugin="files"]')
  assert.equal(await loc('#detail h2').textContent(),'Files and folders')
  assert.doesNotMatch(await loc('#detail').innerText(),/[а-яё]/i)
  await press('Escape')
  await page.selectOption('#language','ru')

  const buttons = loc('.tour button')
  const slideCount = await buttons.count()
  assert.equal(slideCount,6)
  for (let i=0;i<slideCount;i++) {
    await buttons.nth(i).click()
    await loaded('.screen')
    assert.equal(await loc('.preview').getAttribute('data-demo'),String(i))
    await click('.preview')
    await loaded('#slide img')
    assert.equal(await loc('#slide img').getAttribute('src'),await loc('.screen').getAttribute('src'))
    assert.equal(await loc('#counter').textContent(),(i+1)+' / '+slideCount)
    await click('#magnify')
    await loc('#slide.enlarged').waitFor()
    await click('#magnify')
    await press('ArrowRight')
    assert.equal(await loc('#counter').textContent(),((i+1)%slideCount+1)+' / '+slideCount)
    await press('ArrowLeft')
    assert.equal(await loc('#counter').textContent(),(i+1)+' / '+slideCount)
    await press('Escape')
  }
  await click('.hero-copy [data-demo]')
  await click('#gallery #next')
  assert.equal(await loc('#slide img').getAttribute('src'),'demo-approval.png')
  await click('#gallery [data-close]')

  const visible = loc('.catalog article:visible')
  assert.equal(await visible.count(),6)
  for (const group of new Set(catalog.map(plugin=>plugin.category))) {
    await click('[data-group="'+group+'"]')
    assert.equal(await visible.count(),catalog.filter(p=>p.category===group).length)
    assert.equal(await loc('#all').isVisible(),false)
    assert.ok(await visible.evaluateAll((items,category)=>items.every(item=>item.dataset.category===category),group))
  }
  await click('[data-filter="Все"]')
  await click('#all')
  assert.equal(await visible.count(),catalog.length)
  for(const plugin of catalog) {
    await click('[data-plugin="'+plugin.id+'"]')
    await loc('#detail[open]').waitFor()
    assert.equal(await loc('#detail h2').textContent(),plugin.name)
    assert.equal(await loc('#detail li').count(),plugin.tools.length)
    await click('#detail [data-copy]')
    assert.equal(await page.evaluate(()=>window.copied),await loc('#detail .prompt p').textContent())
    await press('Escape')
  }
  await click('#all')
  assert.equal(await visible.count(),6)
  await click('[data-copy=hash]')
  assert.equal(await page.evaluate(()=>window.copied),sum)
  await loc('summary').nth(1).click()
  await click('.steps [data-demo]')
  assert.equal(await loc('#slide img').getAttribute('src'),'demo-language.png')
  await press('Escape')
  for (const width of [1920,1440,1366,1024,940,800,790,768,620,600,480,451,414,390,360,320]) {
    await geometry(width)
  }
  await click('#burger')
  await click('#nav [href="#plugins"]')
  assert.equal(await loc('#burger').getAttribute('aria-expanded'),'false')
  assert.equal(await loc('#nav').isVisible(),false)
  await click('[data-plugin="files"]')
  const fit = await loc('#detail').evaluate(e=>e.scrollWidth<=e.clientWidth && e.getBoundingClientRect().right<=innerWidth)
  assert.ok(fit)
  await press('Escape')
  await click('.hero-copy [data-demo]')
  await click('#magnify')
  assert.ok(await loc('#gallery').evaluate(e=>e.scrollHeight<=e.clientHeight+1))
  await press('Escape')
  await geometry(740,360)
  await click('.hero-copy [data-demo]')
  await loaded('#slide img')
  assert.ok(await loc('#slide').evaluate(el=>el.getBoundingClientRect().height>100))
  await press('Escape')
  await checkDownloads(sum)
  assert.deepEqual(errors,[])
  console.log('Website OK · 16 widths · '+locales.length+' languages · '+slideCount+' screens · '+catalog.length+' plugins · theme, keyboard, clipboard, dialogs, downloads, release counter/cache')
} catch(error) {
  console.error('Page errors',errors,'· site',fileURLToPath(site))
  throw error
} finally {
  await browser.close()
}
