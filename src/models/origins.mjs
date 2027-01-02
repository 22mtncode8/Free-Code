import sources from '../engines/sources.json' with {type:'json'}
import { diskTarget } from '../../public/disk-targets.mjs'
import { check } from '../validate.mjs'
import { models, modelAssets } from './catalog.mjs'
import { describe, modelFolder, modelPath, verifyAsset } from './storage.mjs'
import { lookupLocal, verifyRegistered } from './local-registry.mjs'

const small=sources['smol-135'].ggufs[0]
const file=small.files.find(x=>x.file.endsWith('Q4_K_M.gguf'))
// Explicitly opt-in compatibility sample, never a recommended primary assistant.
export const sampleModel={id:'smol-135',name:'SmolLM2 135M Instruct',role:'analysis',context:4096,
  repo:small.id,revision:small.revision,filename:file.file,bytes:file.size,sha:file.sha256}
export const downloadable=[...models,sampleModel]

export function sourceForHash(hash) {
  for(const [key,source] of Object.entries(sources)) {
    const publisher=source.ggufs.find(repo=>repo.files.some(f=>f.sha256===hash))
    if (publisher) return {key,publisher:publisher.id,revision:publisher.revision}
  }
}

export const sourceChoices=Object.entries(sources).filter(([,source])=>source.ggufs.length>0).map(([key,s])=>
  ({key,name:s.id,revision:s.revision,parameters:s.parameters,architecture:s.arch,license:s.license}))

export function sourceInfo(key) {
  check(Object.hasOwn(sources,key),'Для этой модели нет проверенного источника исходных весов')
  return sources[key]
}

export function sourceAssets(key) {
  const {id,revision,files}=sourceInfo(key)
  return files.map(({file,size,sha256})=>({file,bytes:size,sha:sha256,folder:'hf-'+key+'-'+revision.slice(0,12),
    name:id+' · '+file,url:'https://huggingface.co/'+id+'/resolve/'+revision+'/'+file}))
}

export async function resolveOrigin(store,request,signal,verify=false) {
  if (request.kind==='disk') {
    const input=request.id?lookupLocal(store,request.id):undefined
    const {key,name}=diskTarget(request.diskKey??input?.source)
    const origin={key,name,ref:'disk:'+key}
    if (!input) return origin
    check(input.kind==='language' && input.source===origin.key && input.profile.provider==='disk',
      'Выберите совместимую модель для режима «С диска»')
    check(!request.folderId || !input.folderId || input.folderId===request.folderId,
      'Для выбора другой папки используйте «Перенести».')
    return {...origin,input}
  }
  check(request.kind==='heretic','Неизвестный вид обработки')
  const {id}=request
  const model=downloadable.find(m=>m.id===id)
  if (model) {
    const {home,id:location}=await modelFolder(store,request.originalFolder||'profile')
    const asset=modelAssets(model).weights[0]
    const exact=sourceForHash(asset.sha)
    check(exact?.key===id,'Не подтверждена исходная модификация для Heretic 1.1.0')
    check((await describe(home,asset)).ready,'Сначала скачайте оригинал модели')
    if (verify) await verifyAsset(home,asset,signal)
    return {key:id,name:model.name,ref:'catalog:'+location+':'+id,file:modelPath(home,asset),sha:asset.sha,
      publisher:exact.publisher,revision:exact.revision}
  }
  const item=lookupLocal(store,id)
  check(item.kind==='language' && !item.original && item.profile.provider!=='disk','Heretic нужен совместимый локальный оригинал')
  if (verify) await verifyRegistered(store,item,signal,{full:true})
  const exact=sourceForHash(item.files[0]?.sha)
  if (exact) return {...exact,name:item.name,ref:id,file:item.profile.gguf,sha:item.files[0].sha}
  if (item.profile.provider==='transformers' && item.source && Object.hasOwn(sources,item.source)) {
    const valid=sourceInfo(item.source).files.every(spec=>item.files.some(x=>x.file===spec.file && x.sha===spec.sha256))
    check(valid,'Исходные файлы изменены')
    return {key:item.source,name:item.name,ref:id,input:item}
  }
  const choices=sourceChoices.filter(x=>item.candidates?.includes(x.key))
  if (!choices.length) throw Error('Происхождение GGUF не подтверждено. Импортируйте точные исходные веса Safetensors вместе с конфигурацией.')
  const selected=choices.find(c=>c.key===request.sourceChoice)
  if (!selected || request.confirmSource!==true) return {ambiguous:true,choices,name:item.name,ref:id}
  return {key:selected.key,name:item.name,ref:id,file:item.profile.gguf,sha:item.files[0].sha,selectedByUser:true}
}
