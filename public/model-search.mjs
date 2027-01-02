import { $, button, esc, hint, icon, modal, panel, post } from './ui.mjs'
import { modelNav } from './model-nav.mjs'

function card(model) {
  const {id,purpose,size,hardware,efficiency,downloads,likes,gated}=model
  const url='https://huggingface.co/'+id.split('/').map(encodeURIComponent).join('/')
  const link=(path,label)=>'<a target="_blank" rel="noopener noreferrer" href="'+esc(url+path)+'">'+esc(label)+'</a>'
  const stat=(label,value)=>'<dt>'+label+'</dt><dd>'+esc(value)+'</dd>'
  return '<li><div class="hf-head">'+link('',id)+'<small>'+icon('download',14)+Number(downloads).toLocaleString()+
    ' · ♥ '+Number(likes).toLocaleString()+'</small></div><p>'+esc(purpose)+'</p><dl>'+
    stat('Размер',size)+stat('Оборудование',hardware)+stat('Эффективность',efficiency)+
    stat('Цензура',model.censorship?.label || 'Не указана')+'</dl>'+
    (gated?hint('Для загрузки может потребоваться разрешение автора.'):'')+
    '<div class="hf-links">'+link('','Карточка модели ↗')+link('/tree/main','Выбрать файл и скачать ↗')+'</div></li>'
}

export function searchModels() {
  modal('Модели',modelNav('search')+'<section id="hf-search">'+
    '<form><label class="weight-search">'+icon('search',17)+
    '<input type="search" aria-label="Поиск моделей" placeholder="Название, автор или задача" maxlength="120" value="GGUF" autofocus></label>'+
    '<label>Цензура <select aria-label="Цензура" name="censorship"><option value="all">Любая</option>'+
    '<option value="uncensored">Без цензуры — заявлено автором</option>'+
    '<option value="moderated">С модерацией — заявлено автором</option>'+
    '<option value="unknown">Не указана</option></select></label>'+
    '<button class="primary" type="submit">Найти на Hugging Face</button></form>'+
    '<p class="hint">Фильтр цензуры проверяет название и метки автора среди первых 50 результатов поиска. Поведение модели отдельно не проверялось.</p>'+
    '<p class="hint">Скачайте модель на компьютер через браузер. Для локального чата выберите совместимый файл GGUF и подключите его через «Своя модель».</p>'+
    '<div class="hf-links">'+button('advanced-models','folder','Своя модель','','secondary')+
    '<a href="https://huggingface.co/models" target="_blank" rel="noopener noreferrer">Весь каталог ↗</a></div>'+
    '<div role="status"></div><ul></ul></section>','wide')
  const root=$('#hf-search')
  const form=$('form',root), input=$('input',root), censorship=$('select[name=censorship]',root)
  const status=$('[role=status]',root), results=$('ul',root)
  let current
  const stop=()=>current?.abort()
  panel.addEventListener('close',stop,{once:true})
  const observer=new MutationObserver(()=>{
    if (!root.isConnected) {
      stop()
      observer.disconnect()
      panel.removeEventListener('close',stop)
    }
  })
  observer.observe(panel,{childList:true})
  async function search() {
    stop()
    const controller=current=new AbortController()
    const query=input.value.trim()
    results.replaceChildren()
    status.textContent='Поиск на Hugging Face…'
    try {
      const {models}=await (await post('/hf-search',{query,censorship:censorship.value},controller.signal)).json()
      if (controller.signal.aborted) return
      status.textContent=models.length?'Моделей в подборке · '+models.length+' · Память указана ориентировочно. Загрузки и отметки «Нравится» показывают популярность.':'Модели не найдены. Попробуйте другое название.'
      results.innerHTML=models.map(card).join('')
    } catch (error) {
      if (!controller.signal.aborted) status.textContent=error.message+' Повторите поиск или откройте каталог в браузере.'
    }
  }
  form.onsubmit=event=>{
    event.preventDefault()
    event.stopPropagation()
    search()
  }
  censorship.onchange=()=>search()
  input.select()
  status.textContent='Для поиска в сети нажмите «Найти на Hugging Face». Локальные файлы доступны в разделе «Загруженные».'
}
