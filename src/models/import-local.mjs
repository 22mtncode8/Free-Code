import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { localPath, splitPath } from '../paths.mjs'
import { choice, check } from '../validate.mjs'
import { modelSettings } from '../settings.mjs'
import { managedBuild, runtimeSizes, setupLlamaRuntime } from '../setup/llama-runtime.mjs'
import { enginePlan } from '../engines/isolate.mjs'
import { chat, listModels, stopModels } from './index.mjs'
import { diskSpace, fileInfo, safeDirectory, sameFile } from './storage.mjs'
import { modelAssets, models } from './catalog.mjs'
import { sourceForHash, sourceInfo } from './origins.mjs'
import { languageEntry, inspectLocalFile, registeredModels, registerLocal, verifyRegistered } from './local-registry.mjs'
import { ggufInfo, inspectGGUFHeader, orderedGGUF, originCandidates } from './gguf-import.mjs'
import { folderForPath } from './gguf-integrity.mjs'
import { reconnectRegistered } from './relocate.mjs'
import * as probes from './import-probes.mjs'
import { visualTrial } from './visual-runtime.mjs'
import { diskTargets } from '../../public/disk-targets.mjs'

const previews=new WeakMap()
const invalidSelection='Выберите локальный файл модели, полный комплект частей или одну папку.'
const changed='Состав модели изменился. Проверьте файлы ещё раз.'
const supported=/\.(?:gguf|safetensors|onnx|bin|json|txt|model|jinja)$/i
const projector=/(?:^|[-_.])mmproj(?:[-_.]|$)/i
const unsafe=/\.(?:pickle|pkl|pt|pth|ckpt|exe|dll|bat|cmd|ps1|py|pyc|js|mjs|vbs|sh|so|pyd)$/i

async function locate(input) {
  const kind=choice(input.kind,['file','parts','folder'],'Формат')
  check(Array.isArray(input.paths) && input.paths.length>=1 && input.paths.length<=1025 &&
    (kind==='parts'||input.paths.length===1),invalidSelection)
  const paths=input.paths.map(localPath)
  const folder=kind==='folder'
  const root=await safeDirectory(folder?paths[0]:path.dirname(paths[0]))
  check(root!==path.parse(root).root,'Выберите отдельную папку, а не корень диска.')
  if (!folder) check(paths.every(file=>sameFile(root,path.dirname(file))),'Все части должны быть в одной папке.')
  let files=folder?await readdir(root):paths.map(file=>path.basename(file))
  check(files.length>0 && files.length<=2048,'Выберите отдельную папку с одной моделью.')
  if (folder) files=files.filter(name=>!/^(?:README(?:\.md)?|LICENSE(?:\.txt)?|\.gitattributes)$/i.test(name))
  const gguf=files.filter(name=>/\.gguf$/i.test(name))
  if (gguf.length) {
    check(gguf.length===files.length,'Выберите только GGUF одной модели.')
    const projectors=gguf.filter(file=>projector.test(file))
    check(projectors.length<=1,'Выберите один совместимый проектор.')
    const weights=orderedGGUF(gguf.filter(file=>!projector.test(file)),kind==='file')
    files=[...weights,...projectors]
  } else {
    check(!files.some(name=>unsafe.test(name)),'Не загружаем код, исполняемые файлы и Pickle. Выберите отдельную папку с безопасными весами.')
    if (kind==='file' && /\.onnx$/i.test(files[0]) && await fileInfo(paths[0]+'.json')) files.push(files[0]+'.json')
    check(files.every(name=>supported.test(name)) && files.some(name=>/\.(?:safetensors|onnx|bin)$/i.test(name)),
      'Нужны GGUF, совместимый каталог Safetensors с конфигурацией и токенизатором или поддерживаемые веса медиамодели.')
    files.sort()
  }
  check(files.length<=1025 && new Set(files.map(n=>n.toLowerCase())).size===files.length,'Уберите повторяющиеся части.')
  for (const name of files) {
    check(splitPath(name).length===1,invalidSelection)
    const stat=await fileInfo(path.join(root,name))
    check(stat?.isFile() && !stat.isSymbolicLink() && stat.nlink===1 && stat.size>0,
      'Файл отсутствует, пуст или является ссылкой: '+name)
  }
  return {root,files,gguf:!!gguf.length}
}

async function cpuRuntime(store,signal) {
  const folder=path.join(store.home,'runtime')
  const dirs=(await readdir(folder).catch(()=>[])).filter(n=>/^llama-b\d+-cpu$/.test(n))
  const options=[store.config().model.llamaPath,...dirs.map(f=>path.join(folder,f,'llama-server.exe'))]
  for (const file of options) {
    if (!file || !path.isAbsolute(file) || path.basename(file).toLowerCase()!=='llama-server.exe') continue
    if (await managedBuild(file,signal).catch(()=>null)==='cpu') return file
    signal.throwIfAborted()
  }
}

function identifyGGUF(files,info) {
  const weights=files.filter(f=>!projector.test(f.file))
  const vision=files.find(f=>projector.test(f.file))
  const known=models.find(m=>{
    const specs=modelAssets(m).weights
    return specs.length===weights.length && specs.every((s,i)=>s.sha===weights[i].sha && s.bytes===weights[i].bytes)
  })
  check(!vision || known?.projector?.sha===vision.sha && known.projector.bytes===vision.bytes,
    'Для зрения нужен подтверждённый mmproj этой версии. Выберите один GGUF для текстового режима.')
  const origin=weights.length===1?sourceForHash(weights[0].sha):undefined
  const source=origin && sourceInfo(origin.key)
  const name=source?.id.split('/').pop() || known?.name || info.name || path.basename(weights[0].file,'.gguf')
  return {provider:'llama',name,vision:vision?.file,source:origin?.key,candidates:!origin && !known?originCandidates(info):[],
    context:known?.context||source?.context||info.context,parameters:source?.parameters,
    verified:!!(origin||known),publisher:origin?.publisher||known?.repo,revision:origin?.revision||known?.revision}
}

async function duplicate(store,files,signal) {
  const hashes=files.map(f=>f.sha).sort()
  let reconnect
  for (const item of registeredModels(store)) {
    if (item.files.length!==files.length || !isDeepStrictEqual(hashes,item.files.map(f=>f.sha).sort())) continue
    try {
      await verifyRegistered(store,item,signal)
      return {existing:item}
    } catch {
      signal.throwIfAborted()
      reconnect??=item
    }
  }
  return {reconnect}
}

export async function inspectImport(store,input,progress,signal) {
  check(input.confirmRead===true,'Подтвердите проверку выбранных весов.')
  signal.throwIfAborted()
  previews.delete(store)
  const selection=await locate(input)
  const {root}=selection
  const folderId=(await folderForPath(store,root))?.id
  let info
  if (selection.gguf) {
    const headers=[]
    for (const name of selection.files.filter(f=>!projector.test(f))) headers.push(await inspectGGUFHeader(path.join(root,name),signal))
    info=ggufInfo(headers)
  }
  const files=[]
  for (const file of selection.files) {
    signal.throwIfAborted()
    progress({phase:'verify',component:file,index:files.length+1,count:selection.files.length})
    files.push(await inspectLocalFile(root,file,signal))
  }
  const bytes=files.reduce((total,file)=>total+file.bytes,0)
  const {existing:found,reconnect}=await duplicate(store,files,signal)
  let summary
  if (info) {
    const llamaPath=await cpuRuntime(store,signal)
    summary={...identifyGGUF(files,info),architecture:info.arch,download:llamaPath?0:runtimeSizes.cpu,
      estimatedParameters:info.elements,roles:['default','analysis','code'],llamaPath}
    if (summary.vision) summary.roles.push('vision')
  } else {
    const key=probes.originOfSafeFiles(files)
    if (key) {
      const known=sourceInfo(key)
      check(files.length===known.files.length,'В папке исходных весов есть лишние файлы. Выберите отдельный каталог без посторонних ресурсов.')
      const disk=diskTargets.some(row=>row.key===key)
      const plan=await enginePlan(store,disk?'disk':'heretic')
      summary={provider:disk?'disk':'transformers',source:key,name:known.id.split('/').pop(),verified:true,
        architecture:known.arch,parameters:known.parameters,roles:['default','analysis','code'],download:plan.download,
        publisher:known.id,revision:known.revision}
    } else {
      const media=probes.mediaSourceFor(files)
      check(media,'Не удалось подтвердить модель по SHA-256. Для Safetensors выберите совместимую папку с config.json, токенизатором и всеми частями. Для медиа нужен поддерживаемый набор весов.')
      check(media.assets.length===files.length,'Выберите только файлы одной медиамодели.')
      summary={provider:'media',name:media.name,verified:true,roles:[media.role],
        download:(await probes.mediaRuntimePlan(store,media,signal)).download,publisher:media.url,...visualTrial(media)}
    }
  }
  const ticket=randomUUID()
  const plan={...summary,files,root,folderId,ticket,bytes,created:Date.now(),duplicate:found?.id,reconnect}
  signal.throwIfAborted()
  previews.set(store,plan)
  const {llamaPath,created,reconnect:old,...view}=plan
  return {...view,reconnect:old?.root,free:await diskSpace(store.home),freeRam:os.freemem()}
}

async function probeGGUF(store,plan,progress,signal) {
  const {files,root,vision,name,context,parameters,source,candidates}=plan
  const engine=plan.llamaPath?{llamaPath:plan.llamaPath}:await setupLlamaRuntime({home:store.home,device:'cpu',progress,signal})
  check(await managedBuild(engine.llamaPath,signal)==='cpu','Нужен подтверждённый CPU-движок llama.cpp.')
  progress({phase:'test',component:name})
  const profile=modelSettings({provider:'llama',model:name,gguf:path.join(root,files[0].file),context,
    device:'cpu',llamaPath:engine.llamaPath,vision:!!vision,mmproj:vision?path.join(root,vision):''})
  const [status]=await listModels(profile,signal,{identify:true})
  check(status?.device==='cpu' && !status.offloadedLayers,'Не удалось подтвердить запуск модели на CPU.')
  let text=''
  try {
    await chat({...profile,temperature:0,outputLimit:12},[{role:'user',content:'Reply with the single word OK.'}],part=>{text+=part},signal)
  } catch (error) {
    if (error.code!=='MODEL_TRUNCATED' || !text.trim()) throw error
  }
  signal.throwIfAborted()
  check(text.trim(),'Движок не вернул текст. Проверьте, что это языковая модель с шаблоном диалога.')
  const parameterCount=status.parameterCount||parameters
  return languageEntry({name,source,candidates,root,files,external:true,
    profile:modelSettings({...profile,parameterCount,accessSource:parameterCount?'registry':'unknown'})})
}

export async function finishImport(store,input,progress,signal) {
  signal.throwIfAborted()
  const plan=previews.get(store)
  check(plan && plan.ticket===input.ticket && Date.now()-plan.created<30*60000,'Повторите проверку модели.')
  check(input.approved===true,'Подтвердите проверку модели.')
  previews.delete(store)
  await verifyRegistered(store,plan,signal)
  const {existing,reconnect}=await duplicate(store,plan.files,signal)
  if (existing) {
    return {id:existing.id,name:existing.name,duplicate:true,roles:existing.roles}
  }
  check(!plan.duplicate && isDeepStrictEqual(reconnect,plan.reconnect),changed)
  if (reconnect) {
    check(input.reconnect===true,'Подтвердите смену папки существующей модели.')
    await reconnectRegistered(store,reconnect,plan,signal)
    return {id:reconnect.id,name:reconnect.name,reconnected:true,roles:reconnect.roles}
  }
  await stopModels()
  try {
    const run=plan.provider==='llama'?probeGGUF:plan.provider==='media'?probes.probeMediaImport:probes.probeSafeImport
    const entry=await run(store,plan,progress,signal)
    check(sameFile(entry.root,plan.root) && entry.files.length===plan.files.length &&
      plan.files.every(f=>entry.files.some(item=>isDeepStrictEqual(f,item))),changed)
    await verifyRegistered(store,entry,signal)
    signal.throwIfAborted()
    const saved=registerLocal(store,plan.folderId?{...entry,folderId:plan.folderId}:entry)
    return {id:saved.id,name:saved.name,duplicate:false,roles:saved.roles,
      ...(saved.probe?.configurationOnly?{configurationOnly:true}:{}),
      ...(saved.probe?.trialImageSize?{trialImageSize:saved.probe.trialImageSize}:{})}
  } finally { await stopModels() }
}
