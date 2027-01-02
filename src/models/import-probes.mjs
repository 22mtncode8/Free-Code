export { mediaSourceFor } from './media-options.mjs'
import sources from '../engines/sources.json' with {type:'json'}
import { check } from '../validate.mjs'
import { enginePlan, prepareEngine, runEngine } from '../engines/isolate.mjs'
import { languageEntry, verifyRegistered } from './local-registry.mjs'
import { diskTarget, diskTargets } from '../../public/disk-targets.mjs'
import { diskSettings } from './python-runtime.mjs'
import { resources } from './lab.mjs'
import { diskSpace } from './storage.mjs'

export function originOfSafeFiles(files) {
  return Object.keys(sources).find(key=>sources[key].files.every(spec=>
    files.some(f=>f.file===spec.file && f.sha===spec.sha256 && f.bytes===spec.size)))
}

export async function probeSafeImport(store,{root,files},progress,signal) {
  const key=originOfSafeFiles(files)
  check(key,'Не удалось подтвердить все файлы модели. Нужна совместимая ревизия с исходным config.json, токенизатором и всеми частями Safetensors.')
  const source=sources[key]
  const disk=diskTargets.some(t=>t.key===key)
  const target=disk?diskTarget(key):undefined
  const options=disk?diskSettings({},key):undefined
  const kind=disk?'disk':'heretic'
  const engine=await enginePlan(store,kind)
  const free=await diskSpace(store.home)
  const plan=resources({kind,sourceBytes:source.files.reduce((n,f)=>n+f.size,0),download:0,
    engine,free,profileFree:free,sameVolume:true,target,options})
  check(plan.neededRam<plan.available*.93,'Недостаточно свободной оперативной памяти')
  const required=source.files.map(spec=>files.find(f=>f.file===spec.file))
  const item=languageEntry({source:key,name:source.id.split('/').pop(),external:true,root,files:required,
    provider:disk?'disk':'transformers',parameters:source.parameters,context:source.context,options})
  await verifyRegistered(store,item,signal)
  await prepareEngine(store,kind,{signal,progress})
  progress({phase:'test',component:item.name})
  const result=await runEngine(store,kind,disk?'disk':'inference',{model:root,...options,context:source.context,
    template:target?.template,maxTokens:disk?4:10,messages:[{role:'user',content:'Hello!'}]},
    {signal,memoryMiB:disk?8192:Math.ceil(plan.neededRam/1048576),timeout:(target?.timeoutSeconds??900)*1000})
  if(target)check(result.layers===target.layers && result.expertCount===target.layers*target.experts &&
    result.rounds[0].routed===(result.promptTokens+result.rounds[0].tokens-1)*target.layers*target.selected,
    'Запуск охватил не все слои модели')
  check(result.text?.trim(),'Модель не ответила на контрольный запрос')
  return item
}

export { probeMediaImport, mediaRuntimePlan } from './media-library.mjs'
