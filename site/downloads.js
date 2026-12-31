// A classic script so the same build works over HTTPS or straight from disk.
globalThis.freeCodeDownloads = (() => {
  'use strict'
  const poll = 15*60*1000
  const hour = 60*60*1000
  const version = String.raw`[-_.]v?\d+\.\d+(?:\.\d+)?(?:[-.](?:alpha|beta|rc)\.?\d*)?`
  const archive = new RegExp('^Free[-_.]Code(?:(?:'+version+')?[-_.](?:win|windows)[-_.]x64|[-_.](?:win|windows)[-_.]x64'+version+')\\.zip$','i')
  const setup = /^Free-Code-Setup-x64\.exe$/i
  const appFile = name => archive.test(name) || setup.test(name)

  function matchingURL(asset,build) {
    if (asset.size!==build.bytes || asset.digest!=='sha256:'+build.sha) return null
    if (!appFile(asset.name) || typeof asset.browser_download_url!=='string') return null
    if (setup.test(asset.name)!==!!build.setup) return null
    const base = 'https://github.com/'+build.repository+'/releases/download/'
    if (!asset.browser_download_url.startsWith(base)) return null
    const [tag,file,...rest] = asset.browser_download_url.slice(base.length).split('/')
    if (!/^[\w+.-]+$/.test(tag) || tag==='.' || tag==='..' || file!==asset.name || rest.length) return null
    return base+tag+'/'+file
  }

  function summarize(releases) {
    if (!Array.isArray(releases)) throw Error('Invalid release list')
    const assets = []
    for (const release of releases) {
      if (release.draft) continue
      if (!Array.isArray(release.assets)) throw Error('Invalid asset list')
      for (const asset of release.assets) {
        if (asset.state!=='uploaded' || !appFile(asset.name)) continue
        const {id,name,download_count,size,digest,browser_download_url} = asset
        if (!Number.isSafeInteger(id) || id<1 || !Number.isSafeInteger(download_count) || download_count<0) throw Error('Invalid release asset')
        assets.push({id,name,download_count,size,digest,browser_download_url})
      }
    }
    return assets
  }

  async function read(build,cached=[],request=fetch) {
    const pages = []
    const seen = new Set()
    let count = 0, url = null, retryAt = 0
    // Never follow arbitrary Link URLs. GitHub may use a numeric repository alias.
    // Read successive pages of the configured repository while rel=next is present.
    do {
      const index = pages.length
      const endpoint = 'https://api.github.com/repos/'+build.repository+'/releases?per_page=100&page='+(index+1)
      const previous = cached[index]
      const headers = {Accept:'application/vnd.github+json'}
      if (previous?.etag) headers['If-None-Match'] = previous.etag
      const response = await request(endpoint,{
        headers,signal:AbortSignal.timeout(12000),credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'
      })
      const reset = Number(response.headers.get('x-ratelimit-reset'))*1000
      const retry = Number(response.headers.get('retry-after'))*1000
      if (response.status===429 || response.status===403 || response.headers.get('x-ratelimit-remaining')==='0') {
        retryAt = Math.max(reset || 0,retry ? Date.now()+retry : 0,Date.now()+poll)
      }
      let page
      if (response.status===304 && previous) page = previous
      else if (response.ok) {
        const assets = summarize(await response.json())
        page = {assets,etag:response.headers.get('etag'),next:/;\s*rel="next"/.test(response.headers.get('link')||'')}
      } else throw Object.assign(Error('Releases unavailable'),{retryAt})
      pages.push(page)
      for (const asset of page.assets) {
        if (seen.has(asset.id)) continue
        seen.add(asset.id)
        count += asset.download_count
        url ||= matchingURL(asset,build)
      }
      if (!Number.isSafeInteger(count) || count<0 || (page.next && retryAt)) {
        throw Object.assign(Error('Incomplete release data'),{retryAt})
      }
    } while (pages.at(-1).next)
    return {pages,count:seen.size?count:null,url,at:Date.now(),retryAt}
  }

  function roll(target,previous,value,language) {
    const format = number => new Intl.NumberFormat(language,{numberingSystem:'latn'}).format(number)
    const chars = value===null ? [] : [...format(value)]
    const old = previous===null ? [] : [...format(previous)]
    target.replaceChildren()
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    chars.forEach((char,i) => {
      const before = old[old.length-chars.length+i] || '0'
      if (reduced || !/\d/.test(char) || before===char && previous!==null || !target.animate) {
        target.append(char)
        return
      }
      const reel = document.createElement('span')
      const strip = document.createElement('span')
      reel.className = 'digit'
      const start = /\d/.test(before) ? Number(before) : 0
      const direction = previous!==null && previous>value ? -1 : 1
      const steps = ((Number(char)-start)*direction+10)%10 + (previous===null ? 10 : 0)
      for (let j=0;j<=steps;j++) {
        const digit = document.createElement('span')
        digit.textContent = String((start+direction*j+20)%10)
        strip.append(digit)
      }
      reel.append(strip)
      target.append(reel)
      const motion = strip.animate([{transform:'translateY(0)'},{transform:'translateY(-'+steps+'em)'}],{
        duration:previous===null ? 1060 : 660, delay:Math.min(i,8)*58,
        easing:'cubic-bezier(.16,.7,.21,1)', fill:'both'
      })
      motion.onfinish = () => reel.replaceChildren(char)
    })
  }

  function attach(translate) {
    const box = document.getElementById('downloads')
    const build = {setup:true,repository:box.dataset.repository,sha:document.querySelector('.hash code').textContent,bytes:Number(document.body.dataset.bytes)}
    const key = 'free-code-downloads-v2:'+build.repository
    const mainFile='Free-Code-Setup-x64.exe'
    const portable=document.querySelector('.portable-link')
    const zipBuild={repository:build.repository,sha:portable.dataset.sha,bytes:Number(portable.dataset.bytes)}
    const anchors = [...document.querySelectorAll('a[href="'+mainFile+'"]'),portable]
    const reels = box.querySelector('.reels')
    const number = document.getElementById('download-number')
    const status = document.getElementById('download-status')
    const defaultText = {
      waiting:'Статистика появится после релиза',loading:'Получаем статистику GitHub…',
      failed:'Статистика GitHub недоступна',stale:'Скачивания с GitHub · из кеша',ready:'Скачивания с GitHub'
    }
    let snapshot = null, previous = null, timer, busy=false, refreshAt=0, lockedUntil=0, lastAttempt=0
    let state = 'waiting'
    function render() {
      const value = snapshot?.count ?? null
      const language = document.documentElement.lang
      if (value!==null && previous!==value && box.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const icon=box.querySelector('.ico')
        icon.animate([{transform:'translateY(-3px)',opacity:.5},{transform:'translateY(2px)'},{transform:'none',opacity:1}],
          {duration:530,easing:'cubic-bezier(.15,.7,.25,1)'})
        box.animate([{boxShadow:'0 0 0 0 transparent'},{boxShadow:'0 0 0 2px color-mix(in srgb,currentColor 18%,transparent)'},
          {boxShadow:'0 0 0 7px transparent'}],{duration:940,easing:'ease-out'})
      }
      if (value!==previous || reels.lang!==language) {
        roll(reels,previous,value,language)
        reels.lang = language
        number.textContent = value===null ? '' : value.toLocaleString(language)
        previous=value
      }
      box.dataset.state = state
      const message = translate('stats'+state,defaultText[state])
      if (status.textContent!==message) status.textContent = message
    }
    const {release,total}=box.dataset
    const published=/^v\d+\.\d+\.\d+$/.test(release) && /^\d+$/.test(total) &&
      Number.isSafeInteger(Number(total)) && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(build.repository)
    const releaseURL=published?'https://github.com/'+build.repository+'/releases/download/'+release+'/':''
    function link(primary) {
      const zip=state==='ready' && snapshot?.pages.flatMap(page=>page.assets).find(asset=>matchingURL(asset,zipBuild))
      for (const anchor of anchors) {
        const file=anchor===portable?'Free-Code-win-x64.zip':mainFile
        const url=(anchor===portable ? zip && matchingURL(zip,zipBuild) : primary) ||
          (state==='stale' && releaseURL && releaseURL+file)
        anchor.href=url || file
        if (url) {
          anchor.target='_blank'
          anchor.rel='noopener noreferrer'
        } else {
          anchor.removeAttribute('target')
          anchor.removeAttribute('rel')
        }
      }
    }
    function restore() {
      try {
        const data = JSON.parse(localStorage.getItem(key))
        if (!data || !Number.isFinite(data.at) || data.at>Date.now() || Date.now()-data.at>24*hour) return
        if (data.count!==null && (!Number.isSafeInteger(data.count) || data.count<0)) return
        if (!Array.isArray(data.pages) || !data.pages.length || !data.pages.every(p=>Array.isArray(p.assets))) return
        if (snapshot && snapshot.at>=data.at) return
        snapshot = data
        lastAttempt=data.at
        lockedUntil=Math.max(lockedUntil,data.retryAt||0)
        refreshAt = data.at+Math.max(poll,data.pages.length*2*60000)
        state = data.count===null?'waiting':Date.now()>=refreshAt?'stale':'ready'
        const match = data.pages.flatMap(p=>p.assets).find(a=>matchingURL(a,build))
        link(state==='ready' && match ? matchingURL(match,build) : null)
      } catch { /* Storage is optional and may be disabled for file URLs. */ }
    }
    function schedule() {
      clearTimeout(timer)
      if (!document.hidden && !busy) {
        timer=setTimeout(refresh,Math.max(0,Math.max(lockedUntil,refreshAt)-Date.now()))
      }
    }
    async function refresh() {
      if (document.hidden || busy) return
      busy=true
      lastAttempt=Date.now()
      try {
        snapshot = await read(build,snapshot?.pages)
        state = snapshot.count===null?'waiting':'ready'
        lockedUntil=snapshot.retryAt
        refreshAt=snapshot.at+Math.max(poll,snapshot.pages.length*2*60000)
        link(snapshot.url)
        try { localStorage.setItem(key,JSON.stringify(snapshot)) } catch { /* Memory cache only. */ }
      } catch(error) {
        if (published && snapshot?.count==null) snapshot={count:Number(total),at:0,pages:[]}
        state = snapshot?.count!=null?'stale':'failed'
        refreshAt = Date.now()+poll
        lockedUntil = error.retryAt || 0
        link(null)
      } finally {
        busy=false
        render()
        schedule()
      }
    }
    if (build.repository) {
      state='loading'
      restore()
      document.addEventListener('visibilitychange',()=>{ if (!document.hidden) restore(); schedule(); render() })
      window.addEventListener('storage',event=>{ if (event.key===key) { restore();schedule();render() } })
      for (const anchor of anchors) anchor.addEventListener('click',()=>{
        // Only GitHub can confirm a download. Never increment the total on a click.
        if (anchor.target!=='_blank') return
        refreshAt = Math.min(refreshAt,Math.max(Date.now()+20000,lastAttempt+60000*(snapshot?.pages.length||1)))
        schedule()
      })
      schedule()
    }
    render()
    return render
  }
  return {read,attach}
})()
