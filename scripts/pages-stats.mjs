import assert from 'node:assert/strict'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import '../site/downloads.js'

// Embed only the public total and verified tag. The site normally reads fresh
// data from GitHub, but a shared IP can exhaust the public API limit.
export async function publishedStats(html,repository,tag,request) {
  assert.match(repository,/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/)
  assert.match(tag,/^v\d+\.\d+\.\d+$/)
  assert.ok(html.includes('data-repository="'+repository+'" id="downloads"'))
  const sha=html.match(/class="hash"><code>([0-9a-f]{64})<\/code>/)?.[1]
  const bytes=Number(html.match(/<body [^>]+data-bytes="(\d+)"/)?.[1])
  const portable=html.match(/class="portable-link"[^>]+data-sha="([0-9a-f]{64})" data-bytes="(\d+)"/)
  assert.ok(sha && bytes && portable,'Missing release metadata')
  const result=await globalThis.freeCodeDownloads.read({repository,sha,bytes,setup:true},[],request)
  const assets=result.pages.flatMap(p=>p.assets)
  for(const [name,hash,size] of [['Free-Code-Setup-x64.exe',sha,bytes],['Free-Code-win-x64.zip',portable[1],Number(portable[2])]]) {
    const url='https://github.com/'+repository+'/releases/download/'+tag+'/'+name
    assert.ok(assets.some(a=>a.browser_download_url===url && a.name===name &&
      a.digest==='sha256:'+hash && a.size===size),'Release does not match '+name)
  }
  assert.ok(Number.isSafeInteger(result.count) && result.count>=0)
  return html.replace('id="downloads"','id="downloads" data-release="'+tag+'" data-total="'+result.count+'"')
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {GITHUB_REPOSITORY,RELEASE_TAG,GH_TOKEN}=process.env
  assert.ok(GH_TOKEN,'GitHub Actions read token required')
  const file='dist/site/index.html'
  const output=await publishedStats(await readFile(file,'utf8'),GITHUB_REPOSITORY,RELEASE_TAG,(url,opts)=>{
    assert.ok(url.startsWith('https://api.github.com/repos/'+GITHUB_REPOSITORY+'/releases?'))
    return fetch(url,{...opts,headers:{...opts.headers,Authorization:'Bearer '+GH_TOKEN}})
  })
  await copyFile('site/downloads.js','dist/site/downloads.js')
  await writeFile(file,output)
}
