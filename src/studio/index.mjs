import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { paths } from '../paths.mjs'
import { check, string } from '../validate.mjs'
import { renderImage, saveImage, trimTool } from '../plugins/media/editor.mjs'
import { checkContents, maxFile, safeName } from '../../public/studio-files.mjs'
import { backgroundProvider, enhanceProvider } from './background-provider.mjs'
import { clipboard, readSelection } from './clipboard.mjs'
import { pythonOptions, pythonPlan, runPython } from './python.mjs'

// A ticket never contains a path supplied back by the browser. Pin the reviewed
// operation to the local API instance, project root and action for five minutes.
const pending=new WeakMap()
const running=new WeakMap()
function remember(ctx,kind,data){
  if(!pending.has(ctx.api))pending.set(ctx.api,new Map())
  const map=pending.get(ctx.api)
  const ticket=randomUUID()
  if(map.size>=4)map.delete(map.keys().next().value)
  map.set(ticket,{kind,data,id:ctx.id,root:ctx.root})
  setTimeout(()=>map.delete(ticket),300000).unref()
  return ticket
}
function take(ctx,kind,ticket){
  const map=pending.get(ctx.api)
  const item=map?.get(ticket)
  check(item && item.kind===kind && item.id===ctx.id && item.root===ctx.root,
    'Подтверждение устарело. Повторите предпросмотр или выбор.')
  map.delete(ticket)
  return item.data
}

function context(api,input,signal,kind){
  const {store}=api
  const {id,root}=store.project(input.project)
  const settings=store.config().paths
  const required=kind==='python'?['read','shell']:kind==='clipboard'?['read','write']:['read','write','media']
  function assertSiteAccess(){
    signal.throwIfAborted()
    const config=store.config()
    check(!api.maintenance && store.project(id).root===root,'Проект или состояние приложения изменились.')
    check((kind==='clipboard' || config.mode==='agent') && required.every(key=>['allow','ask'].includes(config.permissions[key])),
      'Проверьте режим агента и разрешения ('+required.join(', ')+').')
    if(kind==='python')check(store.get('installed').includes('terminal'),'Подключите плагин «Терминал».')
    if(kind==='media')check(isDeepStrictEqual(settings,config.paths),'Пути программ изменились. Повторите операцию.')
  }
  assertSiteAccess()
  return {api,id,root,...paths(root),settings,signal,assertSiteAccess}
}

async function attach(ctx,selection,batch=randomUUID()){
  check(typeof batch==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(batch),'Некорректная группа вложений.')
  const files=[]
  for(const item of selection) {
    ctx.assertSiteAccess()
    const name='Вложения/'+batch+'/'+item.name
    await writeFile(await ctx.output(name),item.data,{flag:'wx'})
    files.push(name)
  }
  return files
}

export async function studioCall(api,input,signal=new AbortController().signal) {
  const {action}=input
  if(action==='pythonStop'){
    const active=running.get(api)?.get(input.ticket)
    if(active && active.id===input.project)active.cancel.abort()
    return true
  }
  const kind=['pythonOptions','pythonPlan'].includes(action)?'python':
    ['clipboard','clipboardSave','importFile'].includes(action)?'clipboard':'media'
  const ctx=context(api,input,signal,kind)
  if(action==='pythonOptions')return pythonOptions(ctx)
  if(action==='pythonPlan'){
    const plan=await pythonPlan(ctx,input)
    return {ticket:remember(ctx,'python',plan),interpreter:plan.binary.file,
      args:plan.args,cwd:plan.cwd,timeout:plan.timeout,sha:plan.sha}
  }
  if(action==='clipboard'){
    const listing=await clipboard(signal)
    if(!listing)return null
    ctx.assertSiteAccess()
    return {...listing,entries:listing.entries.map(({name,size})=>({name,size})),ticket:remember(ctx,'clipboard',listing)}
  }
  return api.agent.serialized(ctx.id,signal,async()=>{
    ctx.assertSiteAccess()
    switch(action){
      case 'clipboardSave': {
        const listing=take(ctx,'clipboard',input.ticket)
        return attach(ctx,await readSelection(listing,input.indices,signal))
      }
      case 'importFile': {
        check(safeName(input.name),'Служебное или закрытое имя файла.')
        const data=Buffer.from(string(input.data,'Вложение',12_000_000,true),'base64')
        check(data.length<=maxFile,'Вложение больше 8 МБ.')
        checkContents(data)
        return attach(ctx,[{name:input.name,data}],input.batch)
      }
      case 'imagePreview': {
        ctx.backgroundRemoval=backgroundProvider(api.store)
        ctx.enhancement=enhanceProvider(api.store)
        const result=await renderImage(input,ctx)
        return {...result,data:result.data.toString('base64'),ticket:remember(ctx,'image',result)}
      }
      case 'imageSave': return saveImage(ctx,input.output,take(ctx,'image',input.ticket))
      case 'trim': return trimTool.run(input,ctx)
      default: throw Error('Неизвестная операция с файлом.')
    }
  })
}

export async function studioStream(api,input,send,signal=new AbortController().signal){
  const cancel=new AbortController()
  const combined=AbortSignal.any([signal,cancel.signal])
  const ctx=context(api,input,combined,'python')
  const plan=take(ctx,'python',input.ticket)
  if(!running.has(api))running.set(api,new Map())
  const active=running.get(api)
  active.set(input.ticket,{id:ctx.id,cancel})
  try {
    send({type:'starting'})
    await api.agent.serialized(ctx.id,combined,async()=>{
      ctx.assertSiteAccess()
      check(isDeepStrictEqual(plan,await pythonPlan(ctx,plan.request)),'Файл или интерпретатор изменился. Проверьте запуск заново.')
      await runPython(ctx,plan,send)
    })
  } catch(error) {
    if(!cancel.signal.aborted)throw error
    send({type:'exit',reason:'cancel',code:null})
  } finally {active.delete(input.ticket)}
}
