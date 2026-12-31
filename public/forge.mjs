import {$, $$, api, close, esc, icon, modal, panel} from './ui.mjs'
import {t} from './i18n.mjs'

const btn=(id,label,primary=false)=>'<button type="button" data-do="'+id+'" class="'+(primary?'primary':'secondary')+'">'+esc(label)+'</button>'
const field=(id,label,value='',attrs='')=>'<label class="field">'+esc(label)+'<input dir="ltr" id="forge-'+id+'" value="'+esc(value)+'" '+attrs+'></label>'
const link=(url,label)=>/^https:\/\//i.test(url)?'<a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">'+esc(label)+' ↗</a>':''
const back=()=>btn('home',t('Назад'))
const pageLabel=()=>t('Опубликовать сайт')
const siteFile=/\.(?:html?|css|js|mjs|png|jpe?g|gif|webp|avif|ico|svg|woff2?|ttf|otf|mp4|webm|ogg|mp3|wav|webmanifest|json|txt|xml|wasm)$/i

export async function openForge(project,fill) {
  const info=await api('forge',{action:'info',project})
  const controller=new AbortController()
  let service=info.profile?.service || 'github',profile=info.profile,branch='',draft=info.draft
  modal('GitHub / GitLab','<section class="forge"><div class="forge-tabs">'+
    btn('home',t('Репозиторий'))+btn('browser',t('Через браузер'))+
    '</div><div data-card></div><div role="status" aria-live="polite"></div></section>','wide')
  const root=$('.forge',panel),card=$('[data-card]',root),status=$('[role=status]',root)
  const get=id=>$('#forge-'+id,card)
  const val=id=>get(id).value.trim()
  const on=(id,fn)=>{const b=$('[data-do="'+id+'"]',root);if(b)b.onclick=()=>work(fn)}
  const send=(action,data={})=>api('forge',{project,action,...data},controller.signal)
  panel.addEventListener('close',()=>{
    controller.abort()
    if(get('token')) get('token').value=''
  },{once:true})
  async function work(fn) {
    if(root.inert || !root.isConnected)return
    root.inert=true
    card.setAttribute('aria-busy','true')
    status.className=''
    status.textContent=t('Подождите…')
    try {
      await fn()
      status.textContent=''
    } catch (e) {
      status.className='danger'
      const [message,http]=e.message.split(' · HTTP ')
      const invalid=/^Проверьте поле «(.+)» \(до (\d+) символов\)$/.exec(message)
      if(invalid) status.textContent=t('Проверьте поле «{field}» (до {length} символов)').replace('{field}',()=>t(invalid[1])).replace('{length}',invalid[2])
      else if (/^(?:ENOENT|ENOTDIR|EACCES)\b/.test(message)) status.textContent=t('Недоступная папка или файл')
      else status.textContent=t(message)+(http?' · HTTP '+http:'')
    } finally {root.inert=false;card.removeAttribute('aria-busy')}
  }
  function show(content,browser=false) {
    if(get('token'))get('token').value=''
    card.innerHTML=content
    for(const tab of $$('.forge-tabs button',root)) tab.setAttribute('aria-pressed',String((tab.dataset.do==='browser')===browser))
    on('home',home)
    on('browser',desktop)
    const go=$('[data-do=home]',card)
    if(go)go.onclick=()=>work(home)
  }
  function identity(){
    return '<div class="forge-line">'+icon('git',18)+'<strong dir="ltr">'+link(profile.url,profile.name)+'</strong>'+
      '<span class="spacer"></span>'+btn('disconnect',t('Отключить'))+'</div>'
  }
  function address(){
    return '<div class="forge-line"><label class="field">'+t('Сервис')+'<select id="forge-service">'+
      ['github','gitlab'].map((k,i)=>'<option value="'+k+'" '+(service===k?'selected':'')+'>'+(i?'GitLab.com':'GitHub.com')+'</option>').join('')+
      '</select></label>'+field('repo',t('Репозиторий'),profile?.name,'placeholder="owner/project" maxlength="400"')+'</div>'
  }
  function connect(){
    show('<div class="forge-panel">'+address()+field('token',t('Токен доступа'),'',
      'type="password" maxlength="4096" autocomplete="off" spellcheck="false" placeholder="••••••••••"')+
      '<p id="forge-help"></p></div><p>'+t('Используйте существующий репозиторий с первым коммитом. Токен не передаётся модели.')+' '+
      (info.persistent?t('Windows зашифрует токен для вашей учётной записи.'):
        t('Ключ хранится только до закрытия приложения.'))+'</p>'+
      '<div class="actions">'+btn('connect',t('Проверить и подключить'),true)+'</div>')
    get('service').onchange=()=>{
      get('token').value=''
      service=val('service')
      get('help').innerHTML=service==='github'?
        link('https://github.com/settings/personal-access-tokens/new',t('Создать токен'))+
        ' · Contents (read/write) · '+t('для создания Pages также')+' Pages + Administration (write)':
        link('https://gitlab.com/-/user_settings/personal_access_tokens',t('Создать токен'))+
        ' · api · Pages (Maintainer)'
    }
    get('service').onchange()
    on('connect',async()=>{
      const token=val('token')
      get('token').value=''
      const data=await send('connect',{service,repository:val('repo'),token})
      profile={name:data.repository,url:data.url,service}
      branch=data.defaultBranch
      home()
    })
  }
  function home(){
    if(!profile)return connect()
    show(identity()+'<div class="forge-panel"><h3>'+t('Файлы проекта')+'</h3><p>'+
      t('Создайте коммит в выбранной ветке или опубликуйте статический сайт в отдельной ветке free-code-pages.')+
      '</p><div class="forge-line">'+btn('commit',t('Отправить файлы'))+btn('pages',pageLabel(),true)+'</div></div>'+
      (draft?'<div class="forge-panel"><strong>'+t('Предложение модели')+' · '+draft.paths.length+'</strong>'+
        '<p>'+esc(draft.message)+'</p>'+btn('draft',t('Проверить подборку'))+'</div>':'')+
      '<div class="forge-line">'+btn('status',t('Ветки и файлы'))+btn('check',t('Проверить Pages'))+'</div><div id="forge-result"></div>')
    on('disconnect',async()=>{await send('disconnect');profile=null;draft=null;branch='';connect()})
    on('status',()=>browse(branch))
    on('check',async()=>{
      const pages=await send('pages')
      const states={built:'Сайт опубликован',deployed:'Сайт опубликован',building:'Идёт сборка сайта',
        pending:'Ожидает публикации',errored:'Ошибка сборки сайта'}
      const state=Object.hasOwn(states,pages?.status)?t(states[pages.status]):pages?.status
      get('result').innerHTML=pages?.url?link(pages.url,pages.url)+(state?' · '+esc(state):''):t('Публичная ссылка пока недоступна.')
    })
    on('pages',()=>choose('pages'))
    on('commit',()=>choose('commit'))
    on('draft',()=>choose(draft.kind,draft))
  }
  async function browse(ref) {
    const data=await send('status',{branch:ref})
    branch=data.branch
    show('<div class="forge-line">'+back()+'<strong dir="ltr">'+esc(profile.name)+'</strong><code>'+esc(data.head.slice(0,10))+'</code></div>'+
      '<label class="field">'+t('Ветка')+'<select id="forge-ref" dir="ltr"></select></label>'+
      '<label class="field">'+t('Файл в репозитории')+' · '+data.files.length+' / '+data.total+
      '<select id="forge-file" dir="ltr"></select></label><div class="forge-line">'+btn('read',t('Прочитать файл'))+
      link(profile.url,t('Открыть репозиторий'))+'</div><pre id="forge-content" hidden dir="auto"></pre>')
    for(const name of new Set([branch,...data.branches.map(b=>b.name)]))get('ref').add(new Option(name,name))
    for(const name of data.files)get('file').add(new Option(name,name))
    get('ref').onchange=()=>work(()=>browse(val('ref')))
    on('read',async()=>{
      const result=await send('read',{branch,path:get('file').value})
      get('content').textContent=result.content
      get('content').hidden=false
    })
  }
  async function choose(kind,initial={}) {
    const site=kind==='pages'
    if(!site && !branch)branch=(await send('status')).defaultBranch
    show('<div class="forge-line">'+back()+'<strong>'+esc(profile.name)+'</strong></div>'+
      '<div class="forge-line">'+field('folder',site?t('Папка сайта с index.html'):t('Локальная папка'),
        initial.folder || '','placeholder="."')+field('branch',t('Ветка'),site?'free-code-pages':initial.branch||branch,site?'readonly':'')+'</div>'+
      '<div class="forge-line">'+btn('load',t('Показать файлы'))+btn('all',t('Выбрать все'))+
      btn('none',t('Снять выбор'))+'<strong class="last" id="forge-count"></strong></div>'+
      '<div class="forge-list" id="forge-pick"></div>'+field('message',t('Сообщение коммита'),
        initial.message || t(site?'Опубликовать сайт через Pages':'Обновить проект'),'maxlength="200"')+
      '<p>'+t('До 120 файлов, до 5 МБ каждый и 16 МБ суммарно. Проверьте, что в них нет личных данных и ключей.')+'</p>'+
      '<div class="actions">'+btn('preview',t('Проверить перед отправкой'),true)+'</div>')
    const checks=()=>$$('input[type=checkbox]',get('pick'))
    const chosen=()=>checks().filter(c=>c.checked).map(c=>c.value)
    const update=()=>{get('count').textContent=chosen().length+' / '+checks().length}
    async function load(selected=[]) {
      const paths=await send('local',{folder:val('folder')})
      const list=paths.filter(p=>!site || siteFile.test(p))
      get('pick').innerHTML=list.map(p=>'<label><input type="checkbox" value="'+esc(p)+'" '+(selected.includes(p)?'checked':'')+'><bdi dir="ltr">'+esc(p)+'</bdi></label>').join('')
        || '<p>'+t('Подходящих файлов нет.')+'</p>'
      update()
    }
    get('folder').oninput=()=>{get('pick').replaceChildren();update()}
    get('pick').onchange=update
    on('load',()=>load())
    for(const key of ['all','none'])on(key,()=>{for(const c of checks()) c.checked=key==='all';update()})
    on('preview',async()=>{
      const options={kind,folder:val('folder'),branch:val('branch'),message:val('message'),paths:chosen()}
      confirm(await send('preview',options),options)
    })
    await load(initial.paths)
  }
  function confirm(plan,options) {
    const site=plan.kind==='pages'
    const kinds={create:t('Добавить'),same:t('Совпадает'),update:t('Обновить')}
    show('<h3>'+t('Проверка отправки')+'</h3><strong dir="ltr">'+esc(plan.repository)+' → '+esc(plan.branch)+'</strong>'+
      '<p>'+esc(plan.message)+' · '+(plan.public?t('Публичный репозиторий'):t('Закрытый репозиторий'))+'</p>'+
      '<ul class="forge-list">'+plan.files.map(f=>'<li title="SHA-256 · '+esc(f.hash)+'"><bdi dir="ltr">'+
        (f.path && f.path!==f.target?esc(f.path)+' → ':'')+esc(f.target)+'</bdi><small>'+kinds[f.action]+' · '+f.bytes+' B</small></li>').join('')+'</ul>'+
      plan.files.filter(f=>f.generated).map(f=>'<pre dir="ltr">'+esc(f.generated)+'</pre>').join('')+
      '<label class="forge-check"><input id="forge-allow" type="checkbox"><span>'+
      (site?t('Подтверждаю отправку этих файлов в отдельную ветку и публикацию сайта в интернете.'):
        t('Подтверждаю отправку этих файлов в указанную ветку. Это может запустить CI.'))+
      '</span></label><div class="actions">'+btn('edit',t('Изменить выбор'))+btn('submit',site?pageLabel():t('Отправить коммит'),true)+'</div>')
    const submit=$('[data-do=submit]',root)
    submit.disabled=true
    get('allow').onchange=()=>{submit.disabled=!get('allow').checked}
    on('edit',()=>choose(options.kind,options))
    on('submit',async()=>{
      submit.disabled=true
      const result=await send('submit',{approved:get('allow').checked,ticket:plan.ticket,repository:plan.repository,branch:plan.branch})
      draft=null
      if(!site)branch=result.branch
      show('<h3>'+t('Коммит отправлен')+'</h3><p>'+link(result.url,result.branch+' · '+result.commit.slice(0,10))+'</p>'+
        (site?'<p>'+esc(t(result.warning) || t('Публикация может занять несколько минут. Проверьте сборку и доступ по ссылке.'))+'</p><div class="forge-line">'+
          (result.pages?.url?link(result.pages.url,result.pages.url):'')+link(result.settings,'Pages')+link(result.pipeline,'CI')+'</div>':'')+
        '<div class="actions">'+back()+'</div>')
    })
  }
  function desktop() {
    show('<p>'+t('Откройте репозиторий в браузере с вашим аккаунтом. Включите плагин «Рабочий стол». Приложение не копирует cookies или пароль.')+
      '</p>'+address()+'<div class="forge-line">'+btn('open',t('Открыть репозиторий'))+
      btn('prompt',t('Подготовить запрос в чат'),true)+'</div>'+
      '<p>'+t('Перед отправкой запроса укажите файлы и ветку. Для управления компьютером верните фокус окну браузера. Esc останавливает работу.')+'</p>',true)
    function url(){
      const gh=val('service')==='github'
      const base=gh?'https://github.com/':'https://gitlab.com/'
      const name=val('repo').replace(base,'').replace(/\.git$/,'').replace(/\/$/,'')
      const parts=name.split('/')
      if(!(gh?parts.length===2:parts.length>=2)||parts.some(p=>!/^[\w-][\w.-]*$/.test(p)||p.includes('..')))throw Error(t('Введите owner/project'))
      return base+name
    }
    on('open',()=>window.open(url(),'_blank','noopener,noreferrer'))
    on('prompt',()=>{
      if($('#prompt').value.trim())throw Error(t('Сохраните текущий черновик чата перед заменой.'))
      const target=url()
      close()
      fill(t('Используй плагин «Рабочий стол» и открытый браузер для работы с {repo}. Проверь активное окно. Подготовь публикацию статического сайта через Pages. Перед коммитом или публикацией покажи мне ветку и список файлов и дождись моего подтверждения. Не запрашивай пароль, токен или cookies.').replace('{repo}',()=>target)+' ')
    })
  }
  home()
}
