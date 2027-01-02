import { Telegram } from './telegram.mjs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import { catalog, telegramGuide } from './catalog.mjs'
import { forgeAction } from './forge/index.mjs'
import { SitePreviews } from './site-previews.mjs'
import { studioCall, studioStream } from './studio/index.mjs'
import { visitorCheck } from './diagnostics/visitor.mjs'
import { Assistant, context } from './assistant.mjs'
import { customSkill, parseSkill, skillText } from './skills.mjs'
import { defaults, modelSettings, permissions, settings } from './settings.mjs'
import { checkRemoteChange, prepareCloud, remoteAction, remoteState } from './models/remote.mjs'
import { selectCloudService } from './models/cloud-chain.mjs'
import { mediaCatalog, downloadMedia } from './models/media-library.mjs'
import { activeMedia } from './models/media-inference.mjs'
import { enginePlan, prepareEngine, runEngine } from './engines/isolate.mjs'
import { diskTest, labPlan, runLab } from './models/lab.mjs'
import { validateRegistered, assignRegistered, forgetRegistered, registeredView, restoreRegistered } from './models/local-registry.mjs'
import { addFolder, setDefaultFolder, modelFolder, defaultFolder, folderList } from './models/storage.mjs'
import { library, activateLocal, disconnectLocal, downloadLocal, removeLocal, relocateLocal, relocateRegistered } from './models/library.mjs'
import { cloudInUse, remoteRecipients, pluginAllowed, limitedNotice } from '../public/capabilities.mjs'
import { checkedSettings, rememberModels } from './model-access.mjs'
import { verifyChangedProfiles } from './models/gguf-integrity.mjs'
import { check, choice, number, object, string } from './validate.mjs'
import { files, paths, readSmall } from './paths.mjs'
import { pick, reveal } from './native.mjs'
import { importModel, listModels, pullModel, stopModels } from './models/index.mjs'
import { shutdownWorkbench } from './plugins/workbench/index.mjs'
import { restore, revisions } from './plugins/development.mjs'
import { taskHistory, taskDiff, undoTask } from './history-task.mjs'
import { installFFmpeg } from './plugins/media/install.mjs'
import { installStarter } from './starter.mjs'
import { configuredModels, modelOptions, installModels, upgradeRuntime, checkModelKit } from './setup/model-set.mjs'
import { plans, setupLanguage, setupPlugin } from './setup/index.mjs'
import { launchEditorSetup } from './setup/editors.mjs'
import { Updates } from './updates.mjs'
import { comparisonChoices, compareModels, assignWinner } from './models/compare.mjs'
import { estimateTask } from './task-estimate.mjs'
import { pcDiagnostics } from './benchmark.mjs'
import { inspectImport, finishImport } from './models/import-local.mjs'

const support = JSON.parse(await readFile(new URL('../support.json', import.meta.url), 'utf8'))
const donation = support.url && new URL(support.url).protocol === 'https:' ? support.url : ''
const windows = process.platform === 'win32'

export class API {
  constructor(store, generate, setup = setupPlugin, { updates, onUpdate } = {}) {
    this.store = store
    this.agent = new Assistant(store, catalog, generate)
    this.previews = new SitePreviews(store)
    this.agent.previews = this.previews
    this.setup = setup
    this.transferring = false
    this.maintenance = false
    this.updates = new Updates(store, updates)
    this.backgroundActions = 0
    this.onUpdate = onUpdate
    if (store.get('telegram') && !store.get('installed').includes('telegram')) this.toggle('telegram',true)
    this.telegram = new Telegram(this)
  }
  state() {
    const s = this.store
    const config=s.config()
    const starter=windows && process.arch==='x64'
    const welcome=starter && !s.get('modelWelcome') &&
      (!config.model.model || /^qwen2\.5[- ]coder[- ]0\.5b/i.test(config.model.model))
    return {
      config, welcome, pythonWindows:this.pythonWindows(), projects: s.projects().map(p=>{
        const pin=s.get('pin:'+p.id)
        if(!pin)return p
        const matched=s.pinnedModel(config,pin)
        return {...p,pin:pin.model || pin.gguf,pinProvider:pin.provider,
          ...(!matched || matched.provider==='remote'?{pinMissing:true}:{})}
      }), chats: s.chats(), permissions,
      installed: s.get('installed'), catalog: [...catalog, ...s.skills()], donation,
      plans, components: s.get('components') || {},
      windows, starter, remote:remoteState(s), active: [...this.agent.active.keys()], updates:this.updateState()
    }
  }
  pythonWindows() {
    if(!this.agent.pythonWindows.active) return []
    return this.store.projects().flatMap(({id})=>{
      const state=this.agent.pythonWindows.status(id)
      return state?[{project:id,...state}]:[]
    })
  }
  updateState() {
    const state=this.updates.state()
    return {...state,canInstall:state.canInstall && typeof this.onUpdate==='function'}
  }
  // Studio processes and manual operations can outlive their dialog. Count
  // them separately from chats and transfers until their actual completion.
  async backgroundAction(run) {
    check(!this.updates.installing,'Дождитесь окончания обновления')
    this.backgroundActions++
    try { return await run() }
    finally { this.backgroundActions-- }
  }
  async installUpdate(signal, progress=()=>{}) {
    check(typeof this.onUpdate==='function','Обновление с перезапуском недоступно для этого сеанса')
    check(!this.agent.pythonWindows.active,'Сначала остановите открытые в Free Code окна Python.')
    check(!this.transferring && !this.maintenance && !this.agent.active.size && !this.backgroundActions,'Сначала остановите выполняющиеся задачи')
    this.transferring=this.maintenance=true
    let launched=false
    try {
      const result=await this.updates.install({signal,progress})
      launched=result.launched===true
      if (launched) setTimeout(()=>Promise.resolve(this.onUpdate()).catch(console.error),1000).unref()
      return {...this.updateState(),launched}
    } finally {
      if (!launched) this.transferring=this.maintenance=false
    }
  }
  toggle(id, enabled) {
    const ids = new Set(this.store.get('installed'))
    check([...catalog, ...this.store.skills()].some(p => p.id === id), 'Плагин не найден')
    check(typeof enabled === 'boolean', 'Укажите состояние плагина')
    if (enabled) check(pluginAllowed(this.store.config().model,id),limitedNotice)
    if (enabled) ids.add(id)
    else ids.delete(id)
    this.store.set('installed', [...ids])
    return [...ids]
  }
  async install(id, locale, progress, signal = new AbortController().signal, cpuFallback=false) {
    const store=this.store
    const plugin=catalog.find(p=>p.id===id)
    if (id==='telegram' || !plugin) return this.toggle(id,true)
    check(pluginAllowed(store.config().model,id),limitedNotice)
    check(!this.transferring,'Дождитесь окончания загрузки')
    this.transferring = id
    try {
      const config=store.config()
      const selected=store.get('mediaModels')||{}
      const role=id==='speech'?(selected.tts?'tts':'asr'):id==='image'?'generateImage':null
      if (id==='speech' && !cpuFallback && store.get('speechUseSystem')===true) return this.toggle(id,true)
      if (!cpuFallback && role && selected[role]) {
        await activeMedia(store,role,signal)
        return this.toggle(id,true)
      }
      const language=setupLanguage(config,locale)
      const image=store.get('components')?.image
      if (cpuFallback) check(id==='image' && store.get('installed').includes('image') &&
        image?.engine==='directml' && image.quality==='photo' && config.paths.imageDevice==='auto' &&
        config.paths.imageQuality==='photo' && config.paths.sdEngine!=='webui','Настройки изменились. Повторите установку.')
      const request=cpuFallback?{...config,paths:{...config.paths,sdEngine:'native',imageDevice:'cpu'}}:config
      const location=id==='image'?await modelFolder(store,cpuFallback?image.folderId:undefined):null
      const {paths={},...metadata}=await this.setup(id,{home:store.home,modelHome:location?.home,config:request,language,progress,signal})
      if (location && location.id!=='profile' && metadata.backend==='native') metadata.folderId=location.id
      signal.throwIfAborted()
      const latest=store.config()
      check(pluginAllowed(latest.model,id),limitedNotice)
      check(Object.keys(paths).every(key=>config.paths[key]===latest.paths[key])
        && (id!=='image' || (['sdUrl','sdEngine','imageQuality','imageDevice'].every(key=>latest.paths[key]===config.paths[key])))
        && (id!=='speech' || language===setupLanguage(latest,locale)),'Настройки изменились. Повторите установку.')
      if (cpuFallback) {
        check(metadata.device==='cpu' && metadata.backend==='native' && metadata.quality==='photo' &&
          isDeepStrictEqual(image,store.get('components')?.image) && store.get('installed').includes('image'),
          'Настройки изменились. Повторите установку.')
        return store.installPlugin('image',{},{...metadata,requestedDevice:'auto',fallback:'directml'})
      }
      return store.installPlugin(id,paths,metadata)
    } finally { this.transferring=false }
  }
  async call(input, signal) {
    const s = this.store
    const { op, chat, project, id } = object(input)
    switch (op) {
      case 'ping': return true
      case 'pythonWindows': return this.pythonWindows()
      case 'stopPythonWindow': return this.agent.pythonWindows.stop(s.project(project).id)
      case 'updateState': return this.updateState()
      case 'checkUpdates':
        await this.updates.check({force:input.force===true,signal})
        return this.updateState()
      case 'dismissWhatsNew': this.updates.dismissWhatsNew(); return this.updateState()
      case 'installUpdate': return this.installUpdate(signal)
      case 'telegramStatus': return this.telegram.status()
      case 'telegramConfirm': return this.telegram.confirm(input.owner,input.device)
      case 'telegramAccess':
        check(this.telegram.device?.id===input.device && this.telegram.device?.owner===input.owner,'Обновите окно Telegram')
        return this.telegram.access(input.profile)
      case 'telegramPair':
        check(s.get('installed').includes('telegram'),'Установите плагин «Управление с телефона»')
        return this.telegram.pair(input.url)
      case 'telegramGuide': {
        check(s.get('installed').includes('telegram'),'Установите плагин Telegram')
        const row=s.createChat(project)
        s.add(row.id,'user','Как подключить управление с телефона через Telegram?')
        s.add(row.id,'assistant',telegramGuide,{telegramGuide:true})
        return row.id
      }
      case 'telegramDisconnect': return this.telegram.disconnect()
      case 'cloudKey': case 'apiSave': case 'apiRemove': case 'apiModels': return remoteAction(s,input,signal)
      case 'cloudService': {
        signal?.throwIfAborted()
        check(!this.transferring && !this.maintenance && !this.agent.active.has(input.chat),
          'Дождитесь завершения задачи в этом чате.')
        return selectCloudService(s,input)
      }
      case 'cloudConnect': {
        check(!this.transferring && !this.maintenance && !this.agent.active.size,'Сначала остановите выполняющиеся задачи')
        signal?.throwIfAborted()
        const commit=prepareCloud(s,input)
        this.maintenance=this.transferring=true
        try {
          await stopModels()
          signal?.throwIfAborted()
          check(!this.agent.active.size,'Сначала остановите выполняющиеся задачи')
          return commit()
        } finally { this.maintenance=this.transferring=false }
      }
      case 'apiDisconnect': {
        check(!this.transferring && !this.agent.active.size,'Сначала остановите выполняющиеся задачи')
        const before=s.config()
        check(before.model.provider==='remote','Выберите модель из списка')
        const patch=s.get('beforeApi') || {model:defaults.model,routing:defaults.routing}
        checkRemoteChange(s,before,settings(patch,before))
        return s.transaction(()=>{s.set('beforeApi',null);return s.configure(patch)})
      }
      case 'modelFolders': return {folders:await folderList(s),defaultFolder:defaultFolder(s)}
      case 'addModelFolder': {
        const selected=await pick('folder',signal)
        return selected?addFolder(s,selected):null
      }
      case 'defaultModelFolder': {
        check(!this.transferring,'Дождитесь окончания загрузки')
        return setDefaultFolder(s,input.folderId)
      }
      case 'mediaCatalog': return mediaCatalog(s,input.folderId,signal)
      case 'labPlan': return labPlan(s,input,signal)
      case 'diskTest': return diskTest(s,input.folderId,signal,input.id)
      case 'engineRepairPlan': return enginePlan(s,input.kind,{repair:true,signal})
      case 'library': return {...await library(s,input),registered:registeredView(s)}
      case 'assignRegistered': case 'restoreRegistered': case 'forgetRegistered': {
        check(!this.transferring && !this.agent.active.size,'Сначала остановите выполняющиеся задачи')
        this.transferring=this.maintenance=true
        try {
          await stopModels()
          if(op==='restoreRegistered')return await restoreRegistered(s,input,signal)
          return op==='assignRegistered'?await assignRegistered(s,input,signal):forgetRegistered(s,input)
        } finally { this.transferring=this.maintenance=false }
      }
      case 'disconnectLocal': case 'removeLocal': {
        check(!this.transferring,'Дождитесь окончания загрузки')
        check(!this.agent.active.size,'Сначала остановите выполняющиеся задачи')
        this.transferring=this.maintenance=true
        try { return await (op==='removeLocal'?removeLocal:disconnectLocal)(s,input) }
        finally { this.transferring=this.maintenance=false }
      }
      case 'state': return this.state()
      case 'forge': return this.backgroundAction(()=>forgeAction(s,input,signal))
      case 'sitePreview': return this.previews.open(input,signal)
      case 'taskEstimate': return estimateTask(s,input)
      case 'comparisonChoices':
        check(!this.maintenance,'Дождитесь окончания загрузки')
        return comparisonChoices(s,signal)
      case 'comparisonWinner': {
        check(!this.maintenance && !this.transferring && !this.agent.active.size,'Сначала остановите выполняющиеся задачи')
        this.transferring=this.maintenance=true
        try { return await assignWinner(s,input,signal) }
        finally { this.transferring=this.maintenance=false }
      }
      case 'pcDiagnostics':
      case 'recommendations': {
        const started=performance.now()
        const folders=await folderList(s)
        const id=input.folderId ?? defaultFolder(s)
        const folder=await modelFolder(s,folders.some(f=>f.id===id && f.online)?id:'profile')
        const options=await modelOptions(s.home,{refresh:input.refresh===true || op==='pcDiagnostics',modelHome:folder.home,
          tests:s.get('testedModelKits')||{}})
        if (op==='pcDiagnostics') return pcDiagnostics(options,performance.now()-started)
        const configured=configuredModels(s,folder.id)
        const configuredFolderId=configured?folder.id:folders.find(f=>f.id!==folder.id && configuredModels(s,f.id))?.id
        return {...options,configured,configuredFolderId,folders,folderId:folder.id,defaultFolder:defaultFolder(s)}
      }
      case 'dismissWelcome': s.set('modelWelcome',true); return true
      case 'settings': {
        const original = s.config()
        const next = checkedSettings(s,input.patch,original)
        if (input.patch.model || input.patch.routing) {
          await verifyChangedProfiles(s,original,next,signal)
          check(isDeepStrictEqual(s.config(),original),'Настройки изменились. Повторите выбор.')
        }
        checkRemoteChange(s,original,next,input.consent)
        if (JSON.stringify(original.model) !== JSON.stringify(next.model) ||
          JSON.stringify(original.routing) !== JSON.stringify(next.routing)) {
          check(!this.maintenance,'Дождитесь окончания загрузки')
          if (cloudInUse(original) || cloudInUse(next))
            check(!this.agent.active.size,'Сначала остановите выполняющиеся задачи')
          s.transaction(()=>{
            const {model,routing}=original
            if (next.model.provider==='remote' && model.provider!=='remote') {
              const localRoutes=Object.values(routing).some(p=>p?.provider==='remote')?defaults.routing:routing
              s.set('beforeApi',{model,routing:localRoutes})
            } else if(next.model.provider!=='remote') s.set('beforeApi',null)
            s.configure(next)
          })
          if (!this.agent.active.size && !this.transferring) await stopModels()
          return next
        }
        return s.configure(next)
      }
      case 'pinModel': {
        s.project(project)
        const config=s.config()
        if(cloudInUse(config)) check(!this.maintenance && !this.agent.active.size,'Сначала остановите выполняющиеся задачи')
        check(['default','code','analysis','vision','auto'].includes(input.role),'Выберите профиль модели')
        const profile=input.role==='default'?config.model:config.routing[input.role]
        check(input.role==='auto' || (profile && profile.provider!=='remote' && (profile.model || profile.gguf)),'Выберите локальную модель')
        s.set('pin:'+project,input.role==='auto'?null:profile)
        return true
      }
      case 'unfinished': return this.agent.active.has(chat)?null:s.unfinished(chat)
      case 'checkpoint': return this.agent.resumable(chat)?.state ?? null
      case 'messages': return s.messages(chat, 60, input.before == null ? undefined : number(input.before, 1, Number.MAX_SAFE_INTEGER))
      case 'search': return s.search(input.query)
      case 'newProject': return s.createProject(input.name, input.folder)
      case 'newChat': return s.createChat(project)
      case 'rename': {
        s.rename(choice(input.kind, ['chat', 'project'], 'Тип'), id, input.name)
        return true
      }
      case 'remove': {
        const kind = choice(input.kind, ['chat', 'project'], 'Тип')
        const chats = kind === 'chat' ? [id] : s.chats().filter(c => c.project === id).map(c => c.id)
        check(!chats.some(c => this.agent.active.has(c)), 'Сначала остановите выполняющиеся задачи')
        const filter = kind === 'chat' ? { chatId: id } : { root: s.project(id).root }
        if (kind==='project') {
          await this.agent.pythonWindows.stop(id)
          await this.agent.servers.stop(id)
          await this.previews.clear(id)
        }
        await s.remove(kind, id)
        if (kind==='project') s.set('repository:'+id,null)
        await shutdownWorkbench(filter)
        return true
      }
      case 'reveal': await reveal(s.project(project).root); return true
      case 'launchEditorSetup': return launchEditorSetup(s,id,input.approved,signal)
      case 'pick': return pick(input.kind, signal)
      case 'studio': return this.backgroundAction(()=>studioCall(this,input,signal))
      case 'visitorCheck': return this.backgroundAction(()=>visitorCheck(this,input,signal))
      case 'files': {
        check(s.config().permissions.read!=='deny','Чтение проекта запрещено.')
        const { root } = s.project(project)
        return files({ ...paths(root), root }, input.path)
      }
      case 'attach': {
        check(s.config().permissions.write!=='deny','Запись в проект запрещена.')
        const { root } = s.project(project)
        const name = string(input.name, 'Имя файла', 160)
        check(!/[\\/]/.test(name), 'Укажите только имя файла')
        const file = 'Вложения/' + randomUUID().slice(0, 8) + '-' + name
        const data = Buffer.from(string(input.data, 'Вложение', 12000000, true), 'base64')
        check(data.length <= 8e6, 'Прикрепите файл до 8 МБ или добавьте папку как проект')
        await writeFile(await paths(root).output(file), data, { flag: 'wx' })
        return file
      }
      case 'revisions': {
        const { id } = s.project(project)
        const ctx = context(s, s.chats().find(c => c.project === id), signal)
        return { entries: await revisions(ctx), folder: path.join(s.home, 'history', id) }
      }
      case 'taskHistory':
      case 'taskDiff':
      case 'restoreTask': {
        const ctx=context(s,s.chat(chat),signal)
        const seq=number(input.seq,1,Number.MAX_SAFE_INTEGER)
        return this.agent.serialized(ctx.projectId,signal,async()=>{
          check(!this.agent.active.has(chat),'Сначала остановите задачу')
          if(op==='restoreTask') return undoTask(s,ctx,seq,{safeOnly:input.safeOnly===true,
            expected:input.expected,ticket:input.ticket,merge:input.merge===true})
          check(s.config().permissions.read!=='deny','Чтение проекта запрещено')
          return op==='taskDiff'?taskDiff(s,ctx,seq,input.path):taskHistory(s,ctx,seq)
        })
      }
      case 'restore': {
        const ctx = context(s, s.chat(chat), signal)
        return this.agent.serialized(ctx.projectId, signal, () => restore(ctx, id))
      }
      case 'toggle': {
        if (input.enabled===true) return this.install(id,input.locale,()=>{},signal)
        check(this.transferring!==id,'Дождитесь окончания загрузки')
        const installed = this.toggle(id, input.enabled)
        if (id==='telegram' && !input.enabled) await this.telegram.disconnect()
        if (id === 'web' && !input.enabled) await shutdownWorkbench()
        return installed
      }
      case 'parseSkill': return parseSkill(input.text)
      case 'saveSkill': {
        check(pluginAllowed(s.config().model,'custom'),limitedNotice)
        const skill = customSkill(object(input.skill), catalog)
        check(input.overwrite === true || !s.skills().some(x => x.id === skill.id), 'Этот навык уже существует. Выберите другую команду.')
        s.saveSkill(skill)
        this.toggle(skill.id, true)
        return skill
      }
      case 'exportSkill': {
        const skill = [...catalog, ...s.skills()].find(p => p.id === id)
        check(skill, 'Навык не найден')
        return skillText(skill)
      }
      case 'removeSkill': {
        check(s.skills().some(x => x.id === id), 'Навык не найден')
        this.toggle(id, false)
        s.removeSkill(id)
        return true
      }
      case 'decide': this.agent.approvals.decide(id, input.allow, input.selected); return true
      case 'stop': this.agent.active.get(chat)?.abort(); return true
      case 'models': {
        const profile=modelSettings(input.config || {},s.config().model)
        // The advanced picker starts with the previous draft. A new GGUF
        // must be identified from its own files rather than the old tier.
        if (profile.provider==='llama') delete profile.accessSource
        validateRegistered(profile,s)
        const found=await listModels({...profile,home:s.home,remoteStore:s},signal,{identify:true})
        return rememberModels(s,profile,found)
      }
      case 'unload': await stopModels(); return true
      default: throw new Error('Неизвестная операция')
    }
  }
  async stream(input, send, signal) {
    const { op, name } = object(input)
    if (op==='inspectLocalFiles' || op==='importLocalFiles') {
      check(!this.maintenance && !this.transferring && !this.agent.active.size,'Сначала остановите выполняющиеся задачи')
      this.transferring=this.maintenance=true
      try {
        const preview=op==='inspectLocalFiles'
        const result=await (preview?inspectImport:finishImport)(this.store,input,event=>send({type:'setup',...event}),signal)
        send({type:preview?'importPreview':'imported',result})
      } finally { this.transferring=this.maintenance=false }
      return
    }
    if (op==='compareModels') {
      check(!this.maintenance && !this.transferring && !this.agent.active.size,'Сначала остановите выполняющиеся задачи')
      this.transferring=this.maintenance=true
      try {
        const result=await compareModels(this.store,input,signal,this.agent.generate,send)
        send({type:'comparisonResult',result})
      } finally { this.transferring=this.maintenance=false }
      return
    }
    if (op==='studioPython') return this.backgroundAction(()=>studioStream(this,input,send,signal))
    if (op==='checkModelKit') {
      check(!this.maintenance && !this.transferring && !this.agent.active.size,'Сначала остановите выполняющиеся задачи')
      this.transferring=this.maintenance=true
      try {
        const result=await checkModelKit(this.store,input,event=>send({type:'kitCheck',...event}),signal)
        send({type:'kitResult',result})
      } finally { this.transferring=this.maintenance=false }
      return
    }
    if (op==='repairEngine') {
      check(input.confirm===true,'Подтвердите восстановление движка')
      check(!this.maintenance && !this.transferring && !this.agent.active.size,'Сначала остановите выполняющиеся задачи')
      this.transferring=this.maintenance=true
      try {
        await stopModels()
        await prepareEngine(this.store,input.kind,{signal,progress:e=>send({type:'setup',...e}),repair:true})
        await runEngine(this.store,input.kind,'verify',{},{signal})
        send({type:'repaired'})
      } finally { this.transferring=this.maintenance=false }
      return
    }
    if (op==='runLab' || op==='downloadMedia') {
      check(!this.maintenance && !this.transferring && !this.agent.active.size,'Сначала остановите выполняющиеся задачи')
      this.transferring=this.maintenance=true
      try {
        await stopModels()
        const run=op==='runLab'?runLab:downloadMedia
        const result=await run(this.store,input,event=>send({type:'setup',...event}),signal)
        send({type:op==='runLab'?'lab':'mediaAdded',result})
      } finally { this.transferring=this.maintenance=false }
      return
    }
    if (op==='installUpdate') {
      const result=await this.installUpdate(signal,event=>send({type:'updateProgress',...event}))
      send({type:'update',result})
      return
    }
    if (op === 'run') {
      check(!this.maintenance,'Дождитесь окончания загрузки')
      const project=this.store.chat(input.chat).project
      const recipients=remoteRecipients(this.store.projectConfig(project,input.chat))
      check((input.expectedRemote??'')===recipients,
        'Список получателей изменился. Проверьте выбранную модель и отправьте сообщение заново.')
      return this.agent.run(input, send, signal)
    }
    if (op === 'install') {
      const installed=await this.install(input.id,input.locale,event=>send({type:'setup',...event}),signal,input.cpuFallback===true)
      send({type:'installed',installed,paths:this.store.config().paths,components:this.store.get('components')||{}})
      return
    }
    check(!this.transferring, 'Дождитесь окончания загрузки')
    this.transferring = op==='modelSet' && input.selection?.image!=='none'?'image':true
    try {
      const progress = label => send({ type: 'working', label })
      const config = modelSettings(input.config || {}, this.store.config().model)
      const setup=event=>send({type:'setup',...event})
      if (op==='downloadLocal' || op==='activateLocal' || op==='relocateLocal' || op==='relocateRegistered') {
        if (op!=='downloadLocal') {
          check(!this.agent.active.size,'Сначала остановите выполняющиеся задачи')
          this.maintenance=true
        }
        const work={downloadLocal,activateLocal,relocateLocal,relocateRegistered}[op]
        send({type:'library',result:await work(this.store,input,setup,signal)})
      } else if (op==='modelSet') {
        const statuses=await installModels(this.store,input.selection,setup,signal,{setup:this.setup})
        send({type:'modelSet',statuses})
      } else if (op==='runtime') {
        const runtime=await upgradeRuntime(this.store,input.device,setup,signal)
        send({type:'runtime',runtime})
      } else if (op === 'ffmpeg') {
        const paths = await installFFmpeg(this.store.home, progress, signal)
        send({ type: 'paths', paths: this.store.configure({ paths }).paths })
      } else if (op === 'starter') {
        const before=this.store.config().model
        const starter=modelSettings(await installStarter(this.store.home,progress,signal))
        progress('Проверяю запуск модели…')
        await listModels(starter, signal)
        signal.throwIfAborted()
        check(isDeepStrictEqual(before,this.store.config().model),'Настройки изменились. Повторите установку.')
        this.store.installModels({model:starter})
        send({type:'model',config:starter})
      } else {
        if (op === 'import') await importModel(config, input.file, name, progress, signal)
        else if (op === 'pull') await pullModel(config, name, progress, signal)
        else throw new Error('Неизвестная операция')
        send({ type: 'model', config: { ...config, model: name } })
      }
    } finally { this.transferring = this.maintenance = false }
  }
  async preview({ project, path: file }) {
    check(this.store.config().permissions.read!=='deny','Чтение проекта запрещено.')
    const { root } = this.store.project(project)
    const type = new Map([
      ['.png', 'image/png'], ['.apng', 'image/apng'], ['.webp', 'image/webp'], ['.gif', 'image/gif'],
      ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.mp4', 'video/mp4'], ['.webm', 'video/webm'],
      ['.wav', 'audio/wav'], ['.mp3', 'audio/mpeg'], ['.ogg', 'audio/ogg'],
      ['.m4a','audio/mp4'], ['.flac','audio/flac'], ['.aac','audio/aac'], ['.opus','audio/ogg'],
      ['.mov','video/quicktime'], ['.mkv','video/x-matroska'], ['.avi','video/x-msvideo'], ['.m4v','video/mp4']
    ]).get(path.extname(string(file, 'Файл', 2048)).toLowerCase())
    const data = await readSmall(await paths(root).input(file), type ? 100e6 : 1e6)
    if (!type) check(!data.includes(0), 'Нет предпросмотра для этого типа файла')
    return { type: type || 'text/plain; charset=utf-8', data }
  }
}
