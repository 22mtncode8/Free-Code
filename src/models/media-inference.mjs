import path from 'node:path'
import { freemem } from 'node:os'
import { mediaOptions } from './media-options.mjs'
import { activeMedia as selectedMedia, verifyRegistered } from './local-registry.mjs'
import { requireRole } from '../../public/model-roles.mjs'
import { runEngine } from '../engines/isolate.mjs'
import { check } from '../validate.mjs'

// A filename, extension or task label alone never authorizes loading a graph.
// Compare the whole pinned set and its order, including decoders and tokenizers.
export function mediaSpec(item,role) {
  requireRole(item,role)
  const spec=mediaOptions.find(o=>o.id===item.provider && o.role===role)
  check(spec && spec.assets.length===item.files?.length && spec.assets.every((a,i)=>
    a.sha===item.files[i].sha && a.bytes===item.files[i].bytes),
    'Набор файлов не подходит для выбранной задачи. Подключите проверенную версию модели.')
  return spec
}

export function requireMemory(spec) {
  check(spec.ram<=freemem()*.9,
    'Для '+spec.name+' мало свободной RAM. Закройте другие программы или выберите более компактную модель.')
}

export async function activeMedia(store,role,signal) {
  const item=selectedMedia(store,role)
  if (!item) return
  const spec=mediaSpec(item,role)
  requireMemory(spec)
  await verifyRegistered(store,item,signal)
  signal?.throwIfAborted()
  check(selectedMedia(store,role)?.id===item.id,'Назначение модели изменилось. Повторите операцию.')
  return item
}

export async function runMedia(store,item,role,{probe,frames,input,output},signal,progress=()=>{}) {
  const spec=mediaSpec(item,role)
  check(spec.engine==='onnx','Выберите совместимую модель ONNX')
  requireMemory(spec)
  if (!probe) {
    check(selectedMedia(store,role)?.id===item.id,'Назначение модели изменилось.')
    if (role==='videoAnalysis') check(Array.isArray(frames) && frames.length>0 && frames.length<=256,
      'Выберите от одного до 256 кадров')
    else check(input && output,'Нужен снимок для обработки')
  }
  await verifyRegistered(store,item,signal)
  const graph=path.join(item.root,item.files[0].file)
  const result=await runEngine(store,'media','media',{provider:spec.id,role,graph,probe:!!probe,input,output,frames},
    {signal,memoryMiB:Math.ceil(spec.ram/1048576),onEvent:progress,timeout:role==='editImage'?3600000:900000})
  if (!probe) check(selectedMedia(store,role)?.id===item.id,'Модель отключена во время обработки.')
  return result
}
