import { $, button, close, esc, failure, modal } from './ui.mjs'
import { locale } from './i18n.mjs'
import { pluginAllowed } from './capabilities.mjs'
import { designLabels } from './design-sources-languages.mjs'
import { repos, licenses } from './design-sources-licenses.mjs'

const link=(url,title)=>'<a class="package-link" target="_blank" rel="noopener noreferrer" href="'+esc(url)+'">'+esc(title)+'</a>'
export function designLibraryButton(id,installed) {
  if (!Object.hasOwn(repos,id)) return ''
  const {repo,rev,licenseFile}=repos[id],root='https://github.com/'+repo
  return '<section class="info design-meta">'+
    (installed?button('design-library','search',designLabels(locale())[3],id,'secondary'):'')+
    link(root+'/tree/'+rev,repo+' @ '+rev.slice(0,10))+link(root+'/blob/'+rev+'/'+licenseFile,licenseFile)+'</section>'
}

function example(id,item,lib,en) {
  const name=esc(item.name)
  if (id==='lucide') return lib.iconSvg(item.name,item.name)
  if (id==='awesome') return '<div class="design-strip">'+item.palette.map(hex=>'<span data-color="'+hex+'"></span>').join('')+'</div>'
  if (item.linkOnly) return '<span>'+esc(item.type)+'</span>'
  if (id==='radix' && item.name==='tabs') return '<div><button class="secondary" data-tab="Overview">Overview</button> <button class="secondary" data-tab="Details">Details</button><p aria-live="polite">Overview</p></div>'
  if (id==='radix') return '<details><summary>'+name+'</summary><p>'+ (en?'Options':'Варианты')+'</p></details>'
  if (id==='shadcn') {
    if (item.name==='input'||item.name==='textarea') return '<input placeholder="Studio" aria-label="Studio">'
    if (item.name==='table') return '<table><tr><th>Studio</th><td>10–18</td></tr></table>'
    if (item.name==='skeleton') return '<div class="design-skeleton"></div>'
    return '<div class="design-card">Studio<br><small>10–18</small></div>'
  }
  const mouse=/gesture|Magnet|ClickSpark|GlareHover|BorderGlow|SpecularButton|PixelCard|state/.test(name)
  const kind=mouse?'hover':/Gradient|Shiny|StarBorder|Aurora/.test(name)?'shine':
    /Glitch|Fuzzy|Echo|Decrypted/.test(name)?'echo':/Grid|Lattice|SplitFlap/.test(name)?'grid':'rise'
  const tag=mouse?'button':'span'
  return '<'+tag+' class="design-motion design-'+kind+'">'+name+'</'+tag+'>'
}

export async function openDesignLibrary(app,id) {
  const allowed=()=>Object.hasOwn(repos,id) && app.s.installed.includes(id) && pluginAllowed(app.s.config.model,id)
  if (!allowed()) return
  const lib=await import('./design-sources-lib.mjs')
  if (!allowed() || $('#plugin-details')?.dataset.plugin!==id) return
  const {name,author,license}=lib.sources[id]
  const [find,add,undo]=designLabels(locale())
  const en=locale()!=='ru'
  const ui=(ru,english)=>en?english:ru
  const count=lib.count(id),available=lib.availableCount(id)
  const help=id==='reactbits'?ui('Компонент можно включить в ваш сайт. Отдельно распространять его нельзя. При добавлении Free Code скачает выбранный файл из GitHub.','For use in your site only. No standalone redistribution. Adding downloads the selected file directly from GitHub.'):''
  modal(name,'<div class="design-library">'+
    '<div class="design-meta"><strong>'+esc(author)+'</strong><span>'+esc(license)+'</span>'+link(lib.origin(id),'GitHub')+'</div>'+
    '<small>'+ui('В индексе ','Indexed ')+count+' · '+ui('Для установки ','Installable ')+available+(help?' · '+help:'')+'</small>'+
    '<input type="search" id="design-find" placeholder="'+esc(find+' · RU / EN')+'" aria-label="'+esc(find)+'" autofocus>'+
    '<div class="design-columns"><div class="design-list" id="design-list"></div><section id="design-detail"></section></div>'+
    '<details><summary>'+esc(license)+'</summary><pre>'+esc(licenses[id])+'</pre></details></div>','wide','plugins')
  const query=$('#design-find'),list=$('#design-list'),detail=$('#design-detail')
  let matches=[],limit=36
  function select(item) {
    for (const tile of list.querySelectorAll('[data-key]')) tile.setAttribute('aria-pressed',String(tile.dataset.key===item?.name))
    if (!item) {detail.textContent='';return}
    const react=lib.isReact(id),src=lib.origin(id,item.file)
    const path='fc-design/'+id+'/'+item.name
    const info=id==='awesome'?lib.reference(item,en):id==='lucide'?item.tags.split(' ').slice(0,10).join(' · '):
      item.linkOnly?ui('Только ссылка. Не проверены все ресурсы и зависимости.','Link only. Assets or dependencies need review.'):
      ui('Здесь показана иллюстрация. После установки откройте живой пример из проекта. Для сборки нужен npm.','Illustrative preview. Open the live, built example after adding. Requires npm.')
    detail.innerHTML='<div class="design-demo">'+example(id,item,lib,en)+'</div><strong>'+esc(item.name)+'</strong>'+
      '<small>'+esc(info)+'</small><div>'+link(src,item.file)+'</div>'+
      (item.files?.length?'<small>'+esc(item.files.join(' · '))+'</small>':'')+
      (item.linkOnly?'':'<small>'+esc(path)+'</small>'+
      (id==='lucide'?'<input id="design-caption" maxlength="160" placeholder="'+ui('Доступная подпись','Accessible label')+'" aria-label="'+ui('Доступная подпись','Accessible label')+'">':'')+
      '<div class="design-meta"><button class="primary" data-op="add">'+esc(add)+'</button><button class="secondary" data-op="undo">'+esc(undo)+'</button></div>'+
      (react?'<button class="secondary" data-op="preview">'+ui('Открыть установленный пример','Open installed example')+'</button>':''))
    for (const el of detail.querySelectorAll('[data-color]')) el.style.backgroundColor='#'+el.dataset.color
    detail.onclick=async event=>{
      const tab=event.target.closest('[data-tab]')
      if (tab) {tab.parentElement.querySelector('p').textContent=tab.dataset.tab;return}
      const op=event.target.closest('[data-op]')?.dataset.op
      if (!op || !allowed() || item.linkOnly) return
      const args={item:item.name}
      const caption=$('#design-caption')?.value.trim()
      if (caption && op==='add') args.label=caption
      close()
      try {
        if (op==='preview') await app.submit('Открой сайт '+path+'/preview.html',[])
        else await app.submit((op==='add'?add:undo)+' · '+item.name,[],{action:{tool:id+'.'+op,args}})
      } catch (error) { failure(error) }
    }
  }
  function draw() {
    list.innerHTML=matches.slice(0,limit).map(item=>'<button data-key="'+esc(item.name)+'">'+
      (id==='lucide'?lib.iconSvg(item.name):'')+'<span>'+esc(item.name)+'</span>'+(item.linkOnly?'<small>GitHub ↗</small>':'')+'</button>').join('')||
      '<small>'+ui('Нет совпадений','No matches')+'</small>'
    if (matches.length>limit) list.insertAdjacentHTML('beforeend','<button class="secondary" data-next>+ '+Math.min(36,matches.length-limit)+'</button>')
  }
  list.onclick=event=>{
    const row=event.target.closest('button')
    if (!row) return
    if (row.hasAttribute('data-next')) {
      const current=list.querySelector('[aria-pressed=true]')?.dataset.key
      limit+=36
      draw()
      select(lib.findItem(id,current))
    } else select(lib.findItem(id,row.dataset.key))
  }
  function filter() {
    limit=36
    matches=lib.search(id,query.value,count)
    draw()
    list.scrollTop=0
    select(matches[0])
  }
  query.oninput=filter
  filter()
}
