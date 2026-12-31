import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pageTemplate, repoUrl } from '../scripts/site.mjs'
import { catalog } from '../src/catalog.mjs'
import { languages } from '../public/languages.mjs'
import { catalogLanguages } from '../public/catalog-languages.mjs'
import { runInNewContext } from 'node:vm'
import '../site/downloads.js'

const template = await readFile(new URL('../site/index.html',import.meta.url),'utf8')
const info = {version:'0.1.0',bytes:1000,sha:'a'.repeat(64)}

test('all built-in locales cover the site, plugin cards, examples and permissions',async()=>{
  const file=await readFile(new URL('../site/locales.js',import.meta.url),'utf8')
  const site=runInNewContext(file+'\nsiteLocales')
  const html=pageTemplate(template,info)
  const ids=languages.filter(([, ,name])=>name).map(([id])=>id)
  assert.equal((html.match(/<option lang=/g)||[]).length,ids.length)
  const keys=new Set([...html.matchAll(/data-(?:i18n|aria)="([^"]+)"/g)].map(m=>m[1]))
  for (const id of ids) {
    if (id==='ru') continue
    const locale={...catalogLanguages[id],...site[id]}
    for (const key of [...keys,...Object.keys(site.en),...Object.keys(catalogLanguages.en)]) {
      assert.ok(locale[key]?.trim(),id+' needs '+key)
      if (key.endsWith('.example')) assert.doesNotMatch(locale[key],/^\//)
      if (site.en[key]) assert.deepEqual(locale[key].match(/\{\w+\}/g)?.sort(),site.en[key].match(/\{\w+\}/g)?.sort(),id+' placeholders in '+key)
    }
  }
  assert.doesNotMatch(html,/\.example">\//)
  assert.match(html,/connect-src 'none'/)
  const configured=pageTemplate(template,{...info,repository:'test/free-code'})
  assert.match(configured,/data-repository="test\/free-code"/)
  assert.match(configured,/connect-src https:\/\/api\.github\.com;/)
})

const build={...info,repository:'test/free-code'}
const asset={
  id:1,state:'uploaded',name:'Free-Code-win-x64.zip',size:info.bytes,
  digest:'sha256:'+info.sha,download_count:103,
  browser_download_url:'https://github.com/test/free-code/releases/download/v1.0/Free-Code-win-x64.zip'
}
const {read}=globalThis.freeCodeDownloads
const listing=(assets,headers={})=>new Response(JSON.stringify([{assets},{draft:true,assets:[{...asset,id:99}]}]),{headers})

test('download total covers all release pages, counts each app archive once and supports ETag',async()=>{
  const first=[asset,...['Free-Code-site.zip','Free-Code-source.zip','Free-Code-win-x64-preview.zip','Free-Code-win-x64.zip.sha256','other.zip'].map((name,i)=>({...asset,id:10+i,name})),{...asset,id:20,state:'open'}]
  const pages=[
    listing(first,{link:'<https://api.github.com/repositories/123/releases?page=2>; rel="next"',etag:'"a"'}),
    listing([asset,{...asset,id:2,name:'Free-Code-v0.1.0-win-x64.zip'},{...asset,id:3,name:'Free-Code-win-x64-0.1.1.zip'}],{etag:'"b"'})
  ]
  let n=0
  const result=await read(build,[],async(url,options)=>{
    assert.equal(url,'https://api.github.com/repos/test/free-code/releases?per_page=100&page='+(++n))
    assert.equal(options.credentials,'omit')
    return pages.shift()
  })
  assert.equal(result.count,309)
  assert.equal(result.url,asset.browser_download_url)
  assert.equal(result.pages.length,2)
  const tags=[]
  const reused=await read(build,result.pages,async(_,options)=>{
    tags.push(options.headers['If-None-Match'])
    return new Response(null,{status:304})
  })
  assert.deepEqual(tags,['"a"','"b"'])
  assert.equal(reused.count,result.count)
  assert.equal(reused.url,result.url)
})

test('download link is local unless release hash, bytes, host, repo and filename all match',async()=>{
  for (const patch of [
    {digest:null},{digest:'sha256:'+'0'.repeat(64)},{size:999},
    {browser_download_url:asset.browser_download_url.replace('test/','other/')},
    {browser_download_url:asset.browser_download_url.replace('github.com','github.com.invalid')},
    {browser_download_url:asset.browser_download_url.replace('v1.0','..')},
    {browser_download_url:asset.browser_download_url.replace('win-x64','site')},
  ]) {
    const result=await read(build,[],async()=>listing([{...asset,...patch}]))
    assert.equal(result.url,null)
    assert.equal(result.count,103)
  }
  assert.equal((await read(build,[],async()=>listing([]))).count,null)
  assert.equal((await read(build,[],async()=>listing([{...asset,download_count:0}]))).count,0)
  await assert.rejects(read(build,[],async()=>listing([{...asset,download_count:-1}])))
})

test('Windows setup and portable downloads are counted together but never replace each other',async()=>{
  const setup={...asset,id:2,name:'Free-Code-Setup-x64.exe',
    browser_download_url:asset.browser_download_url.replace(asset.name,'Free-Code-Setup-x64.exe')}
  const release=async()=>listing([asset,setup,{...setup,id:3,name:'Free-Code-Setup-x64.exe.bak'}])
  const primary=await read({...build,setup:true},[],release)
  const portable=await read(build,[],release)
  assert.equal(primary.count,206)
  assert.equal(primary.url,setup.browser_download_url)
  assert.equal(portable.url,asset.browser_download_url)
  const neither=await read({...build,setup:true},[],async()=>listing([asset,{...setup,digest:null}]))
  assert.equal(neither.url,null)
})

test('rate limits and page errors never produce partial totals',async()=>{
  const reset=Math.ceil(Date.now()/1000)+3600
  const responses=[listing([asset],{link:'<next>; rel="next"'}),new Response(null,{status:403,headers:{'x-ratelimit-reset':String(reset)}})]
  await assert.rejects(read(build,[],async()=>responses.shift()),e=>e.retryAt===reset*1000)
  await assert.rejects(read(build,[],async()=>new Response(null,{status:429,headers:{'retry-after':'1800'}})),e=>e.retryAt>Date.now()+1700000)
})

test('links work offline and no placeholder payee is ever used',()=>{
  const html = pageTemplate(template,info)
  assert.ok(html.includes('href="Free-Code-win-x64.zip"'))
  assert.ok(html.includes('href="Free-Code-Setup-x64.exe"'))
  assert.match(html,/href="Free-Code-source\.zip"[^>]+data-info="github"/)
  assert.match(html,/href="#support"[^>]+data-info="donate"/)
  assert.doesNotMatch(html,/\{\{\w+\}\}|https?:\/\/(?:github\.com|example\.org)/)
  assert.match(html,/100% бесплатно/)
  assert.match(html,/data-theme="dark"/)
  assert.ok(html.includes(info.sha))
})

test('repository and donation links use verified HTTPS destinations',()=>{
  const html=pageTemplate(template,{...info,repository:'test/free-code',donation:'https://example.org/a?x=1&y=2'})
  assert.match(html,/https:\/\/github.com\/test\/free-code"/)
  assert.match(html,/https:\/\/example.org\/a\?x=1&amp;y=2"/)
  assert.ok(!html.includes('data-info="donate"'))
  assert.throws(()=>repoUrl('https://github.com/test/free-code'))
  assert.throws(()=>repoUrl('owner/..'))
  assert.throws(()=>pageTemplate(template,{...info,donation:'javascript:alert(1)'}))
  assert.throws(()=>pageTemplate('{{unknown}}',info))
})

test('the Pages snapshot uses the GitHub total and requires matching binaries for both links',async()=>{
  const {publishedStats}=await import('../scripts/pages-stats.mjs')
  const templateHtml=pageTemplate(template,{...build,portableSha:info.sha,portableBytes:info.bytes})
  const tag='v1.0.0'
  const make=(name,id)=>({...asset,id,name,browser_download_url:'https://github.com/'+build.repository+'/releases/download/'+tag+'/'+name})
  const assets=[make('Free-Code-Setup-x64.exe',2),make('Free-Code-win-x64.zip',3),make('Free-Code-site.zip',4)]
  const html=await publishedStats(templateHtml,build.repository,tag,async()=>listing(assets))
  assert.match(html,/data-release="v1.0.0" data-total="206"/)
  await assert.rejects(publishedStats(templateHtml,build.repository,'v1.0.1',async()=>listing(assets)))
  await assert.rejects(publishedStats(templateHtml,build.repository,tag,async()=>listing([assets[0],{...assets[1],size:99}])))
  await assert.rejects(publishedStats(templateHtml,'other/repo',tag,async()=>listing(assets)))
})

test('catalog and actions are built from the installed application modules',()=>{
  const html=pageTemplate(template,info)
  assert.equal((html.match(/data-plugin="/g)||[]).length,catalog.length)
  for(const p of catalog){
    assert.ok(html.includes('data-plugin="'+p.id+'"'))
    assert.ok(html.includes('id="icon-'+p.id+'"'))
    for(const t of p.tools)assert.ok(html.includes('>'+t.name+'</code>'))
  }
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m=>m[1])
  assert.equal(ids.length,new Set(ids).size)
  for (const [,id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.includes(id),id)
})
