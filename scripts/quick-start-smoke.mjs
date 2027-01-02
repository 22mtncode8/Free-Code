// Read back both files from the handout, then open the HTML completely offline.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile,mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const dist=path.join(root,'dist')
const {version}=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'))
assert.match(version,/^\d+\.\d+\.\d+$/)
const name='Free-Code-Start-'+version
const file=name+'.html',bundle=name+'.zip',exe='Free-Code-Setup-x64.exe'
const load=f=>readFile(path.join(dist,f))
const sha=data=>createHash('sha256').update(data).digest('hex')
const html=(await load(file)).toString()
const digest=sha(await load(exe))
assert.ok((await load('SHA256SUMS.txt')).toString().split(/\r?\n/).includes(digest+'  '+exe))
assert.ok(html.includes('<pre>'+digest+'</pre>'))
assert.doesNotMatch(html,/C:\\Users\\|<script\b|fixture-accepted|\.local\/fc08|data:(?!image\/png;base64,|;)/i)
assert.equal((await load(bundle+'.sha256')).toString().trim(),sha(await load(bundle))+'  '+bundle)
const cli=process.platform==='win32'?path.join(process.env.SystemRoot,'System32','tar.exe'):'unzip'
const archive=(...args)=>execFileSync(cli,args,{cwd:dist,windowsHide:true,timeout:60000,maxBuffer:160*1024*1024})
const list=archive(process.platform==='win32'?'-tf':'-Z1',bundle).toString().trim().split(/\r?\n/)
assert.deepEqual(list.sort(),[exe,file].sort())
for(const entry of list) {
  const extracted=archive(process.platform==='win32'?'-xOf':'-p',bundle,entry)
  assert.equal(sha(extracted),sha(await load(entry)),entry)
}

const {chromium}=createRequire(import.meta.url)('playwright')
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']})
try {
  const page=await browser.newPage({offline:true})
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  page.on('request',req=>{if(/^https?:/.test(req.url()))errors.push(req.url())})
  await page.goto(pathToFileURL(path.join(dist,file)).href)
  const shots=process.env.FREE_CODE_SHOTS
  if(shots)await mkdir(shots,{recursive:true})
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:900})
    await page.locator('details').evaluateAll(all=>all.forEach(el=>el.open=true))
    assert.equal(await page.locator('img').count(),4)
    assert.ok(await page.evaluate(()=>[...document.images].every(i=>i.complete&&i.naturalWidth>=766)))
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1))
    await page.locator('details').evaluateAll(all=>all.forEach(el=>el.open=false))
    if(shots)await page.screenshot({path:path.join(shots,'guide-'+width+'.png')})
  }
  assert.deepEqual(errors,[])
  console.log('Offline guide OK at 320, 390, 768 and 1440. Four local images, no external requests.')
  console.log('Verified both entries by SHA-256:',list.join(', '))
}finally{await browser.close()}
