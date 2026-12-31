(() => {
  'use strict'
  const $ = (selector, root = document) => root.querySelector(selector)
  const list = (selector, root = document) => [...root.querySelectorAll(selector)]
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const theme = $('#theme')
  const header = $('.topbar')
  const burger = $('#burger')
  const chooser = $('#language')
  const catalogLocales = JSON.parse($('#catalog-locales').textContent)
  const description = $('meta[name=description]')
  const defaultTitle = document.title
  const defaultDescription = description.content
  const localeKey = 'free-code-site-language'
  const counts = document.body.dataset
  let strings = {}
  const t = (id,original) => strings[id] ?? original

  // Keep original text nodes, icons, focus, filter state and event handlers in place.
  const labelsToTranslate = []
  for (const root of [document, ...list('template').map(template=>template.content)]) {
    for (const el of list('[data-i18n]',root)) {
      const node = [...el.childNodes].find(child=>child.nodeType===Node.TEXT_NODE && child.data.trim())
      const original = node.data
      labelsToTranslate.push(()=>{
        node.data = t(el.dataset.i18n,original).replaceAll('{n}',counts.plugins).replaceAll('{tools}',counts.tools)
      })
    }
    for (const el of list('[data-aria]',root)) {
      const original = el.getAttribute('aria-label')
      labelsToTranslate.push(()=>el.setAttribute('aria-label',t(el.dataset.aria,original)))
    }
  }

  function paint(value) {
    const light = value === 'light'
    document.documentElement.dataset.theme = light ? 'light' : 'dark'
    $('meta[name=theme-color]').content = light ? '#f6f6f8' : '#070708'
    theme.title = light ? t('dark','Включить тёмную тему') : t('light','Включить светлую тему')
    theme.setAttribute('aria-label', theme.title)
    $('use',theme).setAttribute('href',light ? '#icon-moon' : '#icon-sun')
  }
  try { paint(localStorage.getItem('free-code-site-theme')) } catch { paint('dark') }
  theme.addEventListener('click', () => {
    paint(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')
    try { localStorage.setItem('free-code-site-theme',document.documentElement.dataset.theme) } catch { /* Optional in private mode. */ }
  })

  function menu(open) {
    header.classList.toggle('is-open',open)
    burger.setAttribute('aria-expanded',String(open))
    burger.setAttribute('aria-label',open ? t('menuClose','Закрыть меню') : t('menuOpen','Открыть меню'))
    $('use',burger).setAttribute('href',open ? '#icon-close' : '#icon-menu')
  }
  burger.addEventListener('click',() => menu(!header.classList.contains('is-open')))
  document.addEventListener('click',event => {
    if (header.classList.contains('is-open') && !burger.contains(event.target)) menu(false)
  })
  document.addEventListener('keydown',event => {
    if (event.key === 'Escape' && header.classList.contains('is-open')) {
      menu(false)
      burger.focus()
    }
  })
  matchMedia('(max-width: 790px)').addEventListener('change',() => menu(false))

  function openDialog(dialog) {
    dialog.showModal()
    dialog.scrollTop = 0
  }
  for (const dialog of list('dialog')) {
    dialog.addEventListener('click',event => {
      if (event.target.closest('[data-close]')) dialog.close()
      if (event.target !== dialog) return
      const box = dialog.getBoundingClientRect()
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close()
    })
  }
  for (const link of list('[data-info]')) {
    link.addEventListener('click',event => {
      event.preventDefault()
      openDialog(document.getElementById(link.dataset.info))
    })
  }

  const slides = [
    ['free-code.png','Главное окно','Выберите проект и начните чат. Внизу видны активная модель и режим доступа.'],
    ['demo-project.png','Задача для модели','Попросим локальную модель написать функцию расчёта цены со скидкой.'],
    ['demo-approval.png','Проверка правки','Посмотрите предложенный код и решите, разрешить ли запись файла price.py.'],
    ['demo-result.png','Готовый файл','После подтверждения откройте price.py в проекте и проверьте результат.'],
    ['demo-plugins.png','Установка плагинов','Установите нужные плагины и опишите задачу в чате обычными словами.'],
    ['demo-language.png','Язык приложения и ответов','Выберите язык в настройках. Интерфейс и следующие ответы модели переключатся на него.']
  ]
  const tour = $('.tour')
  const preview = $('.preview')
  const thumbnail = $('.screen')
  const labels = ['Главная','Задача','Проверка','Результат','Плагины','Язык']
  const ids = ['home','task','check','result','plugins','language']
  function slideText(index) {
    const [src,title,caption] = slides[index]
    return [src,t(index===4?'pluginsPageTitle':ids[index]+'Title',title),t(ids[index]+'Caption',caption)]
  }
  function showPreview(index,animate=true) {
    const [src,title,caption] = slideText(index)
    preview.dataset.demo = String(index)
    preview.setAttribute('aria-label',t('zoom','Увеличить экран')+' · '+title)
    if (thumbnail.getAttribute('src')!==src) thumbnail.src = src
    thumbnail.alt = title+' Free Code'
    $('.tour-caption').textContent = caption
    for (const [i,choice] of [...tour.children].entries()) choice.setAttribute('aria-pressed',String(i===index))
    if (animate && !reduced.matches) {
      thumbnail.getAnimations().forEach(animation => animation.cancel())
      thumbnail.animate([{opacity:.42},{opacity:1}],{duration:330,easing:'ease-out'})
    }
  }
  for (const [index,label] of labels.entries()) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.setAttribute('aria-pressed',String(index===0))
    button.addEventListener('click',() => showPreview(index))
    tour.append(button)
  }
  $('.tour-caption').textContent = slides[0][2]
  const gallery = $('#gallery')
  const frame = $('#slide')
  const screen = $('img',frame)
  const dots = $('.dots')
  const magnify = $('#magnify')
  let current = 0
  let swipe
  for (const [i, slide] of slides.entries()) {
    const dot = document.createElement('button')
    dot.type = 'button'
    dot.setAttribute('aria-label',slide[1])
    dot.addEventListener('click', () => go(i))
    dots.append(dot)
  }
  function zoom(large,x=.5,y=.5) {
    frame.classList.toggle('enlarged',large)
    screen.setAttribute('aria-pressed',String(large))
    screen.title = large ? t('unzoom','Уменьшить экран') : t('zoom','Увеличить экран')
    magnify.setAttribute('aria-pressed',String(large))
    magnify.setAttribute('aria-label',screen.title)
    magnify.title = screen.title
    frame.scrollLeft = large ? frame.scrollWidth*x-frame.clientWidth/2 : 0
    frame.scrollTop = large ? frame.scrollHeight*y-frame.clientHeight/2 : 0
  }
  function go(index) {
    current = (index + slides.length) % slides.length
    const [src,title,caption] = slideText(current)
    zoom(false)
    screen.src = src
    screen.alt = title+' Free Code'
    $('#slide-title').textContent = title
    $('.caption').textContent = caption
    $('#counter').textContent = (current+1)+' / '+slides.length
    for (const [i,dot] of [...dots.children].entries()) dot.setAttribute('aria-current',String(i===current))
    if (gallery.open && !reduced.matches) {
      screen.getAnimations().forEach(animation => animation.cancel())
      screen.animate([{opacity:.45,transform:'scale(.995)'},{opacity:1,transform:'scale(1)'}],{duration:285,easing:'ease-out'})
    }
  }
  for (const trigger of list('[data-demo]')) {
    trigger.addEventListener('click',() => {
      go(Number(trigger.dataset.demo))
      openDialog(gallery)
    })
  }
  $('#prev').addEventListener('click',() => go(current-1))
  $('#next').addEventListener('click',() => go(current+1))
  magnify.addEventListener('click',()=>zoom(!frame.classList.contains('enlarged')))
  gallery.addEventListener('keydown',e => {
    if (!['ArrowLeft','ArrowRight'].includes(e.key) || frame.classList.contains('enlarged')) return
    e.preventDefault()
    go(current + (e.key === 'ArrowLeft' ? -1 : 1))
  })
  screen.setAttribute('tabindex','0')
  screen.setAttribute('role','button')
  screen.addEventListener('click',event => {
    const rect = screen.getBoundingClientRect()
    zoom(!frame.classList.contains('enlarged'),(event.clientX-rect.x)/rect.width,(event.clientY-rect.y)/rect.height)
  })
  screen.addEventListener('keydown',event => {
    if (!['Enter',' '].includes(event.key)) return
    event.preventDefault()
    zoom(!frame.classList.contains('enlarged'))
  })
  frame.addEventListener('touchstart',event => {
    swipe = event.touches.length === 1 && !frame.classList.contains('enlarged') ? event.touches[0] : null
  },{passive:true})
  frame.addEventListener('touchend',event => {
    if (!swipe) return
    const dx = event.changedTouches[0].clientX - swipe.clientX
    const dy = event.changedTouches[0].clientY - swipe.clientY
    if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy)*1.5) go(current+(dx<0?1:-1))
    swipe = null
  },{passive:true})

  const cards = list('.catalog article')
  const filters = list('[data-filter]')
  const all = $('#all')
  const batch = 6
  function select(group,expanded=false,animate=true) {
    const full = group==='Все'
    let count = 0
    for (const button of filters) button.setAttribute('aria-pressed',String(group===button.dataset.filter))
    for (const card of cards) {
      card.hidden = full ? !expanded && count >= batch : card.dataset.category !== group
      if (card.hidden) continue
      if (animate && !reduced.matches) {
        card.getAnimations().forEach(animation => animation.cancel())
        card.animate([{opacity:.45,transform:'translateY(7px)'},{opacity:1,transform:'translateY(0)'}],
          {duration:300,easing:'ease-out',delay:Math.min(count,5)*24,fill:'backwards'})
      }
      count++
    }
    all.hidden = !full || cards.length <= batch
    all.setAttribute('aria-expanded',String(expanded))
    all.firstChild.textContent = expanded ? t('collapse','Свернуть каталог') : t('expand','Показать все плагины')
    $('#filter-status').textContent = t('shown','Показано {count} из {n}').replace('{count}',count).replace('{n}',cards.length)
  }
  let updateDownloads
  function setLanguage(code) {
    const lang = Object.hasOwn(siteLocales,code) && Object.hasOwn(catalogLocales,code) ? code : 'ru'
    strings = {...siteLocales[lang], ...catalogLocales[lang]}
    document.documentElement.lang = lang
    document.documentElement.dir = lang==='ar' ? 'rtl' : 'ltr'
    chooser.value = lang
    $('#locale-code').textContent = lang.toUpperCase()
    for (const translate of labelsToTranslate) translate()
    chooser.parentElement.title = chooser.getAttribute('aria-label')
    document.title = strings.pageTitle ? strings.pageTitle+' | Free Code' : defaultTitle
    description.content = t('meta',defaultDescription)
    $('#download-size').textContent = (Number(counts.bytes)/1e6).toLocaleString(lang,{minimumFractionDigits:1,maximumFractionDigits:1})+' '+t('size','МБ')
    paint(document.documentElement.dataset.theme)
    menu(false)
    for (const [i,id] of ids.entries()) {
      tour.children[i].textContent = t(id+'Label',labels[i])
      dots.children[i].setAttribute('aria-label',slideText(i)[1])
    }
    showPreview(Number(preview.dataset.demo),false)
    updateDownloads?.()
    select($('[data-filter][aria-pressed=true]').dataset.filter,all.getAttribute('aria-expanded')==='true',false)
  }
  let savedLanguage
  try { savedLanguage = localStorage.getItem(localeKey) } catch { /* Optional on disk. */ }
  setLanguage(savedLanguage)
  updateDownloads = globalThis.freeCodeDownloads.attach(t)
  chooser.addEventListener('change',()=>{
    setLanguage(chooser.value)
    try { localStorage.setItem(localeKey,chooser.value) } catch { /* Keep this page translated. */ }
  })
  for (const button of filters) button.addEventListener('click',() => select(button.dataset.filter))
  for (const feature of list('[data-group]')) feature.addEventListener('click',() => select(feature.dataset.group))
  all.addEventListener('click',() => {
    const expand = all.getAttribute('aria-expanded') !== 'true'
    select('Все',expand)
    if (!expand) $('.filters').scrollIntoView({block:'start'})
    else cards[batch].querySelector('button').focus({preventScroll:true})
  })
  for (const card of list('[data-plugin]')) {
    card.addEventListener('click',() => {
      const dialog = $('#detail')
      const id = card.dataset.plugin
      $('#detail-body').replaceChildren(document.getElementById('about-'+id).content.cloneNode(true))
      dialog.setAttribute('aria-labelledby','plugin-title-'+id)
      openDialog(dialog)
    })
  }

  const feedback = $('#feedback')
  let feedbackTimer
  function notice(button,message) {
    const dialog = button.closest('dialog')
    const parent = dialog || document.body
    if (feedback.parentElement!==parent) parent.append(feedback)
    feedback.textContent = message
    feedback.classList.add('visible')
    clearTimeout(feedbackTimer)
    feedbackTimer = setTimeout(()=>feedback.classList.remove('visible'),1900)
  }
  document.addEventListener('click',async event => {
    const button = event.target.closest('[data-copy]')
    if (!button) return
    const target = button.previousElementSibling
    const text = target.textContent.trim()
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const range = document.createRange()
      range.selectNodeContents(target)
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      let copied = false
      try { copied = document.execCommand('copy') } catch { /* Leave the selection ready to copy. */ }
      if (!copied) { notice(button,t('manualCopy','Текст выделен. Нажмите Ctrl+C')); return }
      selection.removeAllRanges()
    }
    const icon = $('use',button)
    icon.setAttribute('href','#icon-check')
    button.classList.add('copied')
    notice(button,button.dataset.copy === 'hash' ? t('hashCopied','SHA-256 скопирован') : t('promptCopied','Пример скопирован'))
    setTimeout(() => {
      icon.setAttribute('href','#icon-copy')
      button.classList.remove('copied')
    },1700)
  })

  if (!reduced.matches && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        entry.target.classList.remove('pending')
        observer.unobserve(entry.target)
      }
    },{rootMargin:'0px 0px -3% 0px'})
    for (const item of list('[data-reveal]')) {
      if (item.getBoundingClientRect().top < innerHeight) continue
      item.classList.add('pending')
      observer.observe(item)
      item.addEventListener('focusin',()=>item.classList.remove('pending'))
    }
  }
  if (matchMedia('(hover:hover)').matches) {
    for (const card of list('.feature,.preview')) card.addEventListener('pointermove',event => {
      if (reduced.matches) return
      const rect = card.getBoundingClientRect()
      card.style.setProperty('--x',(event.clientX - rect.x)+'px')
      card.style.setProperty('--y',(event.clientY - rect.y)+'px')
    })
  }
})()
