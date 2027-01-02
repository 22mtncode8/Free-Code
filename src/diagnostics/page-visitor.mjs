import { setTimeout as sleep } from 'node:timers/promises'

// These functions run in an isolated CDP world, with no closures. Return
// counters and booleans only. Never pass an expression or selector from chat.
async function motion(){
  const moving=document.getAnimations().filter(a=>a.playState==='running').slice(0,100)
  const times=moving.map(a=>a.currentTime)
  if(moving.length)await new Promise(resolve=>setTimeout(resolve,80))
  return moving.filter((animation,i)=>animation.currentTime>times[i]).length
}

async function action(label){
  const visible=element=>element.getClientRects().length && element.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})
  const focused=document.activeElement!==document.body && document.activeElement!==document.documentElement &&
    !!document.activeElement && !!visible(document.activeElement)
  const options=document.querySelectorAll('button,summary,[role="button"],[role="tab"],[data-filter],[data-category],a[href^="#"]')
  const candidates=[]
  const exclude='form,[inert],[hidden],:disabled,[aria-disabled="true"],[aria-hidden="true"],[download],[form],[popovertarget],[commandfor],[type="submit"],[type="reset"],[data-action],[data-url],[data-href],[formaction],[command]'
  const risky=/купить|записат|подписат|отправ|подтверди|оплат|заказ|заброни|удали|отправ|скачать|войти|регистрац|оформить|выйти|опубликов|сохранить|(?:^|[\s_-])(?:pay|purchase|buy|order|book|reserve|checkout|delete|remove|send|submit|sign|login|register|download|upload|save|reset|share)(?:$|[\s_-])/iu
  for(let i=0;i<Math.min(300,options.length);i++){
    const el=options[i]
    if(!visible(el) || el.closest(exclude) || el.closest('select') || el.closest('a') && el.localName!=='a' ||
        el.querySelector('button,a,input,select,textarea') || el.matches('[role="link"]'))continue
    const name=(el.innerText||el.getAttribute('aria-label')||el.title||'').trim().replace(/\s+/g,' ')
    if(!name || label && label.toLowerCase()!==name.toLowerCase() ||
        risky.test([name,el.title,el.id,el.getAttribute('aria-label')].join(' ')))continue
    const link=el.localName==='a'
    if(link && (el.target || !document.getElementById(el.hash.slice(1))))continue
    const active=el.matches('[aria-current],[aria-pressed=true],[aria-selected=true],.active,.selected,.is-active')
    const switcher=el.matches('[role="tab"],[data-filter],[data-category],[data-date],[data-day],[data-tab],[aria-pressed]')
    const score=(switcher?3:link?0:1)-(active?5:0)
    candidates.push({el,score})
  }
  // Only an explicit option name may change a native filter. Options of a
  // collapsed select have no DOM box, so hit-test the control itself below.
  const choice=()=>{
    const items=document.querySelectorAll('select option')
    if(items.length>300)return
    let match
    for(const option of items) {
      if(option.label.trim().replace(/\s+/g,' ').toLowerCase()!==label.toLowerCase())continue
      if(match)return
      match=option
    }
    if(!match || match.closest(exclude+',a,[role="link"],[aria-disabled="true" i],[aria-hidden="true" i]'))return
    const el=match.closest('select'),group=match.closest('optgroup')
    if(!el || el.multiple || el.form || !visible(el) || el.size>1 || match.disabled || group?.disabled)return
    for(const node of [match,group].filter(Boolean)){
      const style=getComputedStyle(node)
      if(style.display==='none' || style.visibility!=='visible' || style.opacity==='0')return
    }
    const fields=[el.name,group?.label,match.label,match.text,match.value,...Array.from(el.labels,l=>l.innerText)]
    for(const node of [el,match,group].filter(Boolean)){
      fields.push(node.id,node.title,node.getAttribute('aria-label'))
      const ids=node.getAttribute('aria-labelledby')?.trim().split(/\s+/) || []
      if(ids.length>20)return
      for(const id of ids)fields.push(document.getElementById(id)?.textContent)
    }
    const handlers=[el.getAttribute('onchange'),el.getAttribute('oninput')].join(' ')
    if(risky.test(fields.join(' ')) || /^(?:[a-z][\w+.-]*:|[\/\\#]|\.\.?[\/\\])/i.test(match.value.trim()) ||
        /\b(?:location|open|submit|requestSubmit|history|navigate)\b/i.test(handlers))return
    return {el,option:match}
  }
  const button=candidates.sort((a,b)=>b.score-a.score)[0]?.el
  const filter=!button && label ? choice():null
  const selected=button || filter?.el
  const report={focused,clicked:false,changed:false,keyboardTarget:null,available:candidates.length}
  if(!selected)return report
  if(filter)report.available=1
  const marker=[selected.localName,filter?.option.label??selected.innerText,selected.getAttribute('aria-label')].join('|').slice(0,200)
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(marker))
  report.target=Array.from(new Uint8Array(digest,0,10)).join('.')
  report.keyboardTarget=selected.tabIndex>=0
  selected.scrollIntoView({block:'center',inline:'center',behavior:'instant'})
  const rect=selected.getBoundingClientRect()
  const at=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)
  if(!at || !selected.contains(at))return report
  const panel=document.getElementById(selected.getAttribute('aria-controls')||'') || selected.nextElementSibling
  const height=()=>panel?.clientHeight||0
  const closed=height()
  const state=()=>[
    document.body.innerText.slice(0,80000),location.hash,
    selected.getAttribute('aria-expanded'),selected.getAttribute('aria-pressed'),
    selected.getAttribute('aria-selected'),selected.className,document.querySelectorAll('dialog[open],[popover]:popover-open,details[open]').length,
    document.querySelectorAll('[hidden]').length
  ].join('\n')
  const before=state()
  // Synthetic DOM events only. Do not send mouse input, submit a form, follow
  // an external link or provide a trusted activation to a site script.
  if(filter){
    if(filter.option.selected || choice()?.option!==filter.option || filter.option.closest('select')!==selected)return report
    selected.selectedIndex=filter.option.index
    selected.dispatchEvent(new Event('input',{bubbles:true}))
    if(filter.option.selected && filter.option.closest('select')===selected && choice()?.option===filter.option)
      selected.dispatchEvent(new Event('change',{bubbles:true}))
  }else selected.click()
  report.clicked=true
  await new Promise(resolve=>setTimeout(resolve,200))
  report.changed=before!==state() || Math.abs(height()-closed)>1
  if(panel && Math.abs(height()-closed)>1 && panel.getAnimations().length)
    await new Promise(resolve=>setTimeout(resolve,350))
  return report
}

export async function inspectVisitor({send,isolatedWorld,origin,check,signal,label,width}){
  const call=async(fn,...args)=>{
    check()
    const {executionContextId}=await isolatedWorld(send,origin)
    const result=await send('Runtime.callFunctionOn',{executionContextId,functionDeclaration:fn.toString(),
      returnByValue:true,awaitPromise:true,arguments:args.map(value=>({value}))})
    if(result.exceptionDetails)throw Error('Не удалось проверить действия на странице.')
    check()
    return result.result.value
  }
  const shot=async()=>{
    check()
    const {data}=await send('Page.captureScreenshot',{format:'jpeg',quality:78,captureBeyondViewport:false})
    if(!data?.startsWith('/9j/') || data.length>1_500_000)throw Error('Снимок страницы недоступен.')
    return data
  }
  const animations=await call(motion)
  const before=await shot()
  for(const type of ['rawKeyDown','keyUp']){
    check()
    await send('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
  }
  await sleep(60,null,{signal})
  const visitor=await call(action,label)
  const after=await shot()
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  await sleep(80,null,{signal})
  const reduced=await call(motion)
  await send('Emulation.setEmulatedMedia',{features:[]})
  return {visitor:{...visitor,animations,reduced},snapshot:{width,before,after}}
}
