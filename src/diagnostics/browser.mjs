import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { page, shutdownWorkbench } from '../plugins/workbench/browser.mjs'
import { serveGame } from './local.mjs'

// Sent as a fixed function to a CDP isolated world. Configuration is passed as values.
function inspectGame(start,expect) {
  const box=el=>{
    if (!el) return null
    const {left,top,width,height}=el.getBoundingClientRect()
    const x=left+width/2,y=top+height/2
    if (!width || !height || x<0 || y<0 || x>=innerWidth || y>=innerHeight) return null
    const hit=document.elementFromPoint(x,y)
    return hit && el.contains(hit) ? {x,y} : null
  }
  const body=(document.body?.innerText||'').trim()
  const canvas=[...document.querySelectorAll('canvas')].find(el=>box(el))
  const play=/^(?:▶\s*)?(?:играть|начать(?: игру)?|старт|вперёд|play(?: now)?|start(?: game)?|begin|spielen|jugar|jouer)[! ▶]*$/i
  const button=start ? document.querySelector(start) : document.querySelector('[data-playtest-start]') ||
    [...document.querySelectorAll('button,[role="button"]')].find(el=>box(el) && play.test((el.innerText||el.getAttribute('aria-label')||'').trim()))
  return {ready:document.readyState==='complete',button:box(button),canvas:box(canvas),text:body.slice(0,300),
    matches:!expect||body.includes(expect),game:!!(canvas||button||document.querySelector('[data-game]')||
      /(?:score|нажмите пробел|счёт|press space|use arrow keys)/i.test(body))}
}

async function inspect(send,origin,plan) {
  const {frameTree:{frame}}=await send('Page.getFrameTree')
  if (new URL(frame.url).origin!==origin || frame.unreachableUrl) throw Error('Страница игры не загрузилась в локальном профиле.')
  const {executionContextId}=await send('Page.createIsolatedWorld',{frameId:frame.id,worldName:'free-code-playtest'})
  const result=await send('Runtime.callFunctionOn',{
    executionContextId, functionDeclaration:inspectGame.toString(),
    arguments:[{value:plan.start},{value:plan.expect}],returnByValue:true
  })
  if (result.exceptionDetails || !result.result.value) throw Error('Проверьте селектор кнопки в free-code.playtest.json.')
  return result.result.value
}

async function click(send,point) {
  const params={...point,button:'left',clickCount:1}
  await send('Input.dispatchMouseEvent',{...point,type:'mouseMoved'})
  await send('Input.dispatchMouseEvent',{...params,type:'mousePressed',buttons:1})
  await send('Input.dispatchMouseEvent',{...params,type:'mouseReleased',buttons:0})
}

async function press(send,code,signal) {
  const virtual={ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40,Space:32,Enter:13,Escape:27}
  const letter=code.startsWith('Key') ? code.at(-1) : ''
  const key=letter?letter.toLowerCase():code==='Space'?' ':code
  const params={key,code,windowsVirtualKeyCode:virtual[code]||letter.charCodeAt(0)}
  await send('Input.dispatchKeyEvent',{type:'keyDown',...params})
  await sleep(145,null,{signal})
  await send('Input.dispatchKeyEvent',{type:'keyUp',...params})
  await sleep(60,null,{signal})
}

export async function playBrowser(plan,ctx,captureOnly=false) {
  const signal=AbortSignal.any([ctx.signal,AbortSignal.timeout(32000)])
  const local={...ctx,signal,chatId:'playtest-'+randomUUID()}
  const site=await serveGame(local,plan.entry)
  let send,blocked=0,stopping=false
  const errors=new Set()
  const record=msg=>{
    if (!stopping && errors.size<5) errors.add(String(msg).replaceAll(site.origin,'').slice(0,320))
  }
  const fail=err=>record(err.message)
  function onEvent(method,data) {
    if (!send || stopping || signal.aborted) return
    if (method==='Fetch.requestPaused') {
      const {requestId,request}=data
      if (!request.url.startsWith(site.origin+'/') || !['HEAD','GET'].includes(request.method)) {
        blocked++
        send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'}).catch(fail)
      } else {
        const headers=Object.entries({...request.headers,...site.headers}).map(([name,value])=>({name,value}))
        send('Fetch.continueRequest',{requestId,headers}).catch(fail)
      }
    } else if (method==='Runtime.exceptionThrown') {
      const e=data.exceptionDetails
      record((e.exception?.description||e.text)+' '+(e.url||'')+':'+(e.lineNumber+1))
    } else if (method==='Runtime.consoleAPICalled' && ['error','assert'].includes(data.type)) {
      const frame=data.stackTrace?.callFrames?.[0]
      record('console.'+data.type+' '+(frame?frame.url+':'+(frame.lineNumber+1)+' ':'')+
        data.args.slice(0,4).map(arg=>String(arg.value??arg.description??arg.type).slice(0,150)).join(' '))
    } else if (method==='Page.javascriptDialogOpening') {
      record('Блокирующее окно '+data.type)
      send('Page.handleJavaScriptDialog',{accept:false}).catch(fail)
    } else if (method==='Network.loadingFailed' && data.blockedReason==='csp') {
      blocked++
    } else if (method==='Network.responseReceived' && data.response.status>=400) {
      const file=new URL(data.response.url).pathname
      if (file!=='/favicon.ico') record('HTTP '+data.response.status+' '+file)
    }
  }
  try {
    send=await page(local,true,true,onEvent)
    await send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]})
    for (const domain of ['Network','Page','Runtime']) await send(domain+'.enable')
    await send('Emulation.setDeviceMetricsOverride',{width:captureOnly?1280:960,height:captureOnly?800:600,deviceScaleFactor:1,mobile:false})
    const {errorText}=await send('Page.navigate',{url:site.origin+'/'})
    if (errorText) throw Error(errorText)
    const snapshot=()=>inspect(send,site.origin,plan)
    const capture=async()=> (await send('Page.captureScreenshot',{format:'jpeg',quality:45})).data
    let before
    for (let i=0;i<36;i++) {
      await sleep(115,null,{signal})
      before=await snapshot()
      if (before.ready) break
    }
    if (!before?.ready) throw Error('Не удалось дождаться загрузки игры.')
    await sleep(plan.waitMs,null,{signal})
    before=await snapshot()
    if (captureOnly) {
      const {data}=await send('Page.captureScreenshot',{format:'jpeg',quality:86})
      if (!data || data.length>4_000_000) throw Error('Не удалось получить снимок страницы')
      return {screenshot:'data:image/jpeg;base64,'+data}
    }
    const frame=await capture()
    const point=before.button || (!plan.start && before.canvas)
    if (plan.start && !before.button) record('Не найдена кнопка старта '+plan.start)
    if (point) {
      await click(send,point)
      await sleep(260,null,{signal})
    }
    const keys=before.game||plan.expect||plan.explicitKeys ? plan.keys : []
    let frameChanged=false
    for (const key of keys) {
      await press(send,key,signal)
      if (!frameChanged) frameChanged=frame!==await capture()
    }
    await sleep(plan.waitMs,null,{signal})
    const after=await snapshot()
    frameChanged ||= frame!==await capture()
    if (!after.matches) record('Не появился ожидаемый текст «'+plan.expect+'»')
    const evidence=frameChanged || before.text!==after.text || !!(plan.expect && after.matches)
    const ok=errors.size ? false : blocked || !evidence ? null : true
    const lines=[
      'Браузерный плейтест '+plan.entry+'. '+(point?'Клик по '+(before.button?'старту.':'холсту.'):'Без клика.'),
      'Клавиши: '+(keys.join(', ')||'нет')+'. Кадр '+(frameChanged?'изменился.':'не изменился.'),
      blocked?'Отклонены запросы вне локального теста: '+blocked+'.':'',
      ...errors,
      'После действий: '+(after.text||'видимого текста нет.'),
      ok===null?'Результат не подтверждён. Уточните сценарий в free-code.playtest.json.':
        ok?'Проверка запуска пройдена. Полное прохождение не проверялось.':'Обнаружены ошибки при проверке.'
    ]
    return {ok,frameChanged,blocked,summary:lines.filter(Boolean).join('\n')}
  } catch (error) {
    ctx.signal.throwIfAborted()
    const message=signal.aborted || error.name==='TimeoutError'?'Игра не отвечает в отведённое время.':error.message
    return {ok:errors.size||error.name==='TimeoutError'?false:null,summary:[message,...errors].join('\n')}
  } finally {
    stopping=true
    await Promise.all([shutdownWorkbench(local),site.close()])
  }
}
