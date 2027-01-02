// Optional online verification, not part of the app. Needs Chrome and Playwright.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, readFile, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { paths } from '../src/paths.mjs'
import { items } from '../public/design-sources-lib.mjs'
import { addItem, undoItem } from '../src/design-sources/install.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const browser=await chromium.launch({channel:'chrome',headless:true})
const temp=await mkdtemp(path.join(os.tmpdir(),'fc-react-smoke-'))
const selected=process.argv.slice(2)
let passed=0,failed=0
try {
  const page=await browser.newPage({viewport:{width:390,height:700},reducedMotion:'no-preference'})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
  page.setDefaultTimeout(5000)
  for (const id of ['reactbits','radix','motion','shadcn']) {
    for (const item of items[id]) {
      if (item.linkOnly || selected.length && !selected.includes(id) && !selected.includes(item.name)) continue
      const start=Date.now()
      const scratch=await mkdtemp(path.join(temp,'case-'))
      const home=await realpath(scratch)
      const root=path.join(home,'project')
      await mkdir(root)
      const signal=AbortSignal.timeout(180000)
      const ctx={...paths(root),home,root,signal,projectId:'smoke',assertSiteAccess:()=>signal.throwIfAborted()}
      errors.length=0
      try {
        const args={item:item.name}
        const result=await addItem(id,args,ctx)
        const notices=await readFile(await ctx.input(result.path+'/THIRD_PARTY_NOTICES'),'utf8')
        assert.match(notices,/react@19\.2\.4/)
        assert.match(notices,/Build inputs\n[\s\S]*node_modules\/react\//)
        assert.ok(!notices.includes(home) && !notices.includes(os.tmpdir()))
        assert.ok(notices.includes(item.file))
        await page.goto(pathToFileURL(await ctx.input(result.preview)).href)
        await page.waitForSelector('main > *',{state:'attached'})
        await page.waitForTimeout(300)
        if (id==='radix' && item.name==='tabs') {
          await page.getByRole('tab',{name:'Overview'}).focus()
          await page.keyboard.press('ArrowRight')
          await page.getByText('Second panel').waitFor()
        } else if (id==='radix' && item.name==='dialog') {
          await page.getByRole('button',{name:'Open dialog'}).click()
          await page.getByRole('dialog').waitFor()
          await page.keyboard.press('Escape')
          await page.getByRole('dialog').waitFor({state:'hidden'})
        } else if (id==='radix') {
          await page.getByRole('button',{name:'Options'}).focus()
          await page.keyboard.press('ArrowDown')
          await page.getByRole('menu').waitFor()
          await page.keyboard.press('End')
          await page.locator('[role="menuitem"]:focus',{hasText:'Grid'}).waitFor()
          await page.keyboard.press('Enter')
          await page.locator('output',{hasText:'Grid'}).waitFor()
        } else if (id==='motion' && item.name==='gesture') {
          await page.getByRole('button').click()
          await page.getByText('Selected').waitFor()
        } else if (id==='motion' && item.name==='state') {
          await page.getByRole('button').click()
          await page.getByRole('button',{pressed:true}).waitFor()
        } else if (id==='shadcn' && ['input','textarea'].includes(item.name)) {
          await page.getByRole('textbox').fill('Studio')
          assert.equal(await page.getByRole('textbox').inputValue(),'Studio')
        } else if (id==='reactbits') {
          await page.mouse.move(160,280)
          await page.mouse.click(180,300)
          await page.emulateMedia({reducedMotion:'reduce'})
          await page.locator('main > strong').getByText(item.name,{exact:true}).waitFor()
          await page.emulateMedia({reducedMotion:'no-preference'})
        }
        assert.deepEqual(errors,[])
        await page.goto('about:blank')
        const rollback=await undoItem(id,args,ctx)
        await assert.rejects(ctx.folder(result.path))
        await ctx.input(rollback.recovery+'/preview.html')
        console.log('PASS',id,item.name,Date.now()-start+'ms')
        passed++
      } catch (error) {
        console.error('FAIL',id,item.name,error.message.slice(0,480),errors.slice(0,2))
        failed++
      } finally {
        await page.goto('about:blank')
        await rm(scratch,{recursive:true,force:true,maxRetries:3})
      }
    }
  }
} finally {
  await browser.close()
  await rm(temp,{recursive:true,force:true,maxRetries:3})
}
console.log({passed,failed})
assert.ok(passed && !failed)
