export function interactive(text) {
  if (/только (?:просмотр|статическ)|\b(?:(?:view|read)[ -]only|static checks? only)\b/iu.test(text) ||
      /(?<!\p{L})(?:без|никаких|не|запрещаю) (?:(?:автоматическ\p{L}*|использ\p{L}*|имитир\p{L}*|эмулир\p{L}*|тестов\p{L}*|надо|нужно|стоит|делай|делать|совершай|выполняй|ничего|следует) ){0,3}(?:автоклик|клик|наж|мыш|взаимодейств|трога|провер|тестир|переключ|фильтр|вклад|браузер|открыва|запуска)/iu.test(text) ||
      /\b(?:no|never|without|do not|don['’]t|avoid|skip) (?:(?:any|the|a|automatic(?:ally)?|automated|button|user|use|using|simulat\w*|emulat\w*|synthetic) ){0,4}(?:click|press|interact|touch|mouse|test|check|switch|filter|tab|browser|open|launch)\w*/i.test(text)) return false
  return true
}

// Require a brightness request as well as a slider. Preferences can veto
// the test, but never activate it on their own.
export function wantsLightCheck(task,instructions='') {
  if (typeof task!=='string' || !/ползун|слайдер|\bslider\b/iu.test(task) ||
      !/яркост|свечени|интенсивност\p{L}* света|\b(?:brightness|glow|light intensity)\b/iu.test(task)) return false
  const text=(task+' '+instructions).replace(/\s+/g,' ')
  return interactive(text) && !/(?:без|никаких|не (?:двигай|двигать|меняй|изменяй|используй|тестируй)) (?:\p{L}+ ){0,3}(?:ползун|слайдер)|обратн\p{L}* шкал|уменьша\p{L}* яркост|\b(?:no|never|avoid|without|do not|don['’]t) (?:\w+ ){0,4}sliders?\b|\b(?:inverse|inverted|decrease|dimmer)\b/iu.test(text)
}

// Only the brief can request a data switch. Preferences may veto a check.
export function wantsSwitchCheck(task,instructions='') {
  if (typeof task!=='string') return false
  const brief=task.replace(/\s+/g,' ')
    .replace(/в (?:новых|отдельных|других) вкладках|\bin (?:new|separate|other) tabs\b/giu,' ')
  const text=brief+' '+String(instructions).replace(/\s+/g,' ')
  if (!interactive(text)) return false
  // Text is not an oracle for a requested image, theme or color swap.
  if (/только (?:фото|картин|изображ|иллюстрац|цвет|фон|рисун)|текст.{0,18}(?:без измен|не меня|одинаков)|не меня\p{L}* текст/iu.test(text) ||
      /\b(?:switch (?:the )?|only )(?:photos?|images?|pictures?|colou?rs?)\b|\b(?:photos?|images?|pictures?) only\b|\btext (?:identical|unchanged|the same)\b/i.test(text)) return false
  return /(?:переключ\p{L}*|выбор\p{L}*|выбира\p{L}*|смен\p{L}*|клик\p{L}*|нажати\p{L}*) (?:между |на |по |нужн\p{L}* )?(?:дат|дн|день|вклад|категори)|вклад(?:ки|ками|ок|ах)(?!\p{L})/iu.test(brief) ||
    /фильтр\p{L}* (?:по |для )?(?:категори|услуг|товар|меню|спис|работ|блюд|цен|жанр|раздел|тип|дат|цвет|направлен|коллекци)|(?:меню|галере\p{L}*|каталог\p{L}*|спис\p{L}*) с фильтр/iu.test(brief) ||
    /\b(?:tabs|tabbed|(?:switch\w*|select\w*|choose|toggle\w*|change|click) (?:(?:between|on|a|the|different) ){0,2}(?:days?|dates?|tabs?|categories)|(?:day|date|tab)s? (?:switch\w*|selector|picker|is selected))\b/i.test(brief) ||
    /\b(?:(?:category|date|menu|product|list) filters?|filter(?:s|ing|able)? (?:the |a |by )?(?:categor\w*|catalog\w*|products?|list|menu|gallery|items?|prices?|events?|dates?|types?|collections?))\b/i.test(brief)
}

// Executed in a fresh isolated browser world on a disposable draft only.
// Never return page content, and never rely on closures or a trusted event.
export async function probeSwitches() {
  const marker=el=>/(?:^|[\s_-])(tab|filter|date|day|categor)(?:s|y|ies)?(?:$|[\s_-])/i.exec(el.className+' '+el.id)?.[1].toLowerCase()
  const visible=el=>el.offsetWidth && el.offsetHeight && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})
  const data='[data-day],[data-date],[data-filter],[data-category],[data-cat],[data-tab]'
  const handler=el=>/^\s*(?:show|set|switch|select|choose|filter)(day|date|tab|category|filter)\(\s*(?:this|\d+|['"][\w -]+['"])\s*\)\s*;?\s*$/i.exec(el.getAttribute('onclick')||'')?.[1].toLowerCase()
  const eligible=el=>el.matches('button,[role="tab"]') || handler(el) ||
    el.matches(data) && getComputedStyle(el).cursor==='pointer'
  const forbidden='a,form,nav,dialog,[role="navigation"],[role="link"],[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"]'
  const action=/(?:купить|заказ|оплат|корзин|заброни|удали|отправ|записат|скачать|открыть|перейти|войти|назад|далее|впер[её]д|(?:^|[\s_-])(?:buy|pay|purchase|order|book|reserve|checkout|cart|delete|remove|send|submit|sign|login|register|download|upload|save|reset|open|go|next|prev|previous|back)(?:$|[\s_-]))/iu
  let trigger
  function group() {
    const buttons=document.querySelectorAll('button,:is(div,span,li):is([role="tab"],[onclick],'+data+')')
    if (buttons.length>200) return
    const parents=new Set()
    for (const b of buttons) {
      if(b===trigger)continue
      const p=b.parentElement
      if (p && visible(b) && eligible(b) && (marker(b) || marker(p) || p.matches('[role="tablist"]') ||
        handler(b) || b.matches('[role="tab"],'+data))) parents.add(p)
    }
    if (parents.size!==1) return
    const [parent]=parents
    const options=[...buttons].filter(b=>b.parentElement===parent && eligible(b))
    if (options.length<2 || options.length>6 || parent.closest(forbidden) ||
        parent.querySelector('a,form,input,select,textarea') ||
        !options.every(el=>el.localName===options[0].localName)) return
    if (!marker(parent) && !parent.matches('[role="tablist"]') &&
        !(handler(options[0]) && options.every(b=>handler(b)===handler(options[0]))) &&
        !(marker(options[0]) && options.every(b=>marker(b)===marker(options[0]))) &&
        !['role="tab"','data-day','data-date','data-tab','data-category','data-cat','data-filter']
          .some(key=>options.every(b=>b.matches('['+key+']')))) return
    const labels=[]
    for (const b of options) {
      if (!visible(b) || b.form || b.closest(forbidden) ||
          b.matches(':disabled,[type="submit"],[type="reset"],[form],[popovertarget],[command],[commandfor],[data-action],[data-href],[data-url],[aria-haspopup]') ||
          b.querySelector('a,button,input,[role="link"]')) return
      const label=(b.innerText || b.getAttribute('aria-label') || '').trim().toLowerCase()
      const words=[label,b.title,b.getAttribute('aria-label'),b.id,b.className].join(' ').replace(/([a-z])([A-Z])/g,'$1 $2')
      if (!label || label.length>80 || action.test(words)) return
      const js=b.getAttribute('onclick')
      if (js && !handler(b) && !/^\s*(?:filter|toggle)\(\s*(?:this|\d+|['"][\w -]+['"])?\s*\)\s*;?\s*$/i.test(js)) return
      labels.push(label)
    }
    if (new Set(labels).size!==options.length) return
    return {options,key:JSON.stringify([parent.localName,parent.id,labels])}
  }
  try {
    const url=location.href
    // A disclosure is only opened for one unambiguous in-page filter.
    // A clipped menu is never probed through its closed parent.
    const panels=document.querySelectorAll('.filter-panel')
    if(panels.length===1 && panels[0].clientHeight===0){
      const panel=panels[0]
      trigger=panel.previousElementSibling
      if(!trigger?.matches('button.filter-trigger') || !visible(trigger) || trigger.form || trigger.closest(forbidden) ||
        trigger.matches(':disabled,[type=submit],[type=reset],[form],[onclick],[command],[commandfor],[popovertarget],[data-action],[data-href],[data-url]') ||
        trigger.querySelector('a,button,input,[role=link]') || panel.closest(forbidden) ||
        !/^(?:фильтр(?:ы| услуг| товаров)?|filters?|service filters?)$/iu.test(trigger.innerText.trim()) ||
        action.test([trigger.title,trigger.id,trigger.getAttribute('aria-label')].join(' ')) ||
        panel.querySelectorAll(data).length<2 || !group())return null
      const box=trigger.getBoundingClientRect()
      if(!trigger.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)))return null
      trigger.click()
      await new Promise(resolve=>setTimeout(resolve,560))
      if(location.href!==url || !panel.clientHeight)return null
    }
    let current=group()
    if (!current) return null
    const {key,options:{length:tested}}=current
    const states=new Set()
    let firstImages,changedImages=false
    for (let i=0;i<tested;i++) {
      const option=current.options[i]
      const box=option.getBoundingClientRect()
      const x=box.left+box.width/2,y=box.top+box.height/2
      if (x>=0 && x<innerWidth && y>=0 && y<innerHeight && !option.contains(document.elementFromPoint(x,y))) return null
      option.click()
      await new Promise(resolve=>setTimeout(resolve,130))
      current=group()
      if (location.href!==url || current?.key!==key) return null
      const text=document.body.innerText.trim().replace(/\s+/g,' ')
      if (!text || text.length>65536) return null
      states.add(text.toLowerCase())
      if (document.images.length>100) return null
      const images=[...document.images].filter(visible)
      if (!firstImages) firstImages=images.map(img=>[img,img.currentSrc])
      else if (images.length!==firstImages.length ||
        images.some((img,n)=>img!==firstImages[n][0] || img.currentSrc!==firstImages[n][1])) changedImages=true
    }
    if (states.size===1 && changedImages) return null
    return {tested,distinct:states.size}
  } catch { return null }
}
