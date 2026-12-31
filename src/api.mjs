import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import { catalog } from './catalog.mjs'
import { forgeAction } from './forge/index.mjs'
import { SitePreviews } from './site-previews.mjs'
import { Assistant, context } from './assistant.mjs'
import { customSkill, parseSkill, skillText } from './skills.mjs'
import { defaults, modelSettings, permissions, settings } from './settings.mjs'
import { checkRemoteChange, remoteAction, remoteState } from './models/remote.mjs'
import { library, activateLocal, disconnectLocal, downloadLocal, removeLocal } from './models/library.mjs'
import { pluginAllowed, limitedNotice } from '../public/capabilities.mjs'
import { profileFor } from './models/router.mjs'
import { check, choice, number, object, string } from './validate.mjs'
import { files, paths, readSmall } from './paths.mjs'
import { pick, reveal } from './native.mjs'
import { importModel, listModels, pullModel, stopModels } from './models/index.mjs'
import { shutdownWorkbench } from './plugins/workbench/index.mjs'
import { restore, revisions } from './plugins/development.mjs'
import { installFFmpeg } from './plugins/media/install.mjs'
import { installStarter } from './starter.mjs'
import { configuredModels, modelOptions, installModels, upgradeRuntime } from './setup/model-set.mjs'
import { plans, setupLanguage, setupPlugin } from './setup/index.mjs'
import { launchEditorSetup } from './setup/editors.mjs'

const support = JSON.parse(await readFile(new URL('../support.json', import.meta.url), 'utf8'))
const donation = support.url && new URL(support.url).protocol === 'https:' ? support.url : ''
const windows = process.platform === 'win32'

export class API {
  constructor(store, generate, setup = setupPlugin) {
    this.store = store
    this.agent = new Assistant(store, catalog, generate)
    this.previews = new SitePreviews(store)
    this.setup = setup
    this.transferring = false
    this.maintenance = false
  }
  state() {
    const s = this.store
    const config=s.config()
    const starter=windows && process.arch==='x64'
    const welcome=starter && !s.get('modelWelcome') &&
      (!config.model.model || /^qwen2\.5[- ]coder[- ]0\.5b/i.test(config.model.model))
    return {
      config, welcome, projects: s.projects(), chats: s.chats(), permissions,
      installed: s.get('installed'), catalog: [...catalog, ...s.skills()], donation,
      plans, components: s.get('components') || {},
      windows, starter, remote:remoteState(s), active: [...this.agent.active.keys()]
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
    check(pluginAllowed(store.config().model,id),limitedNotice)
    const plugin=catalog.find(p=>p.id===id)
    if (!plugin) {
      check(store.skills().some(p=>p.id===id),'Плагин не найден')
      return this.toggle(id,true)
    }
    check(!this.transferring,'Дождитесь окончания загрузки')
    this.transferring = id
    try {
      const config=store.config()
      const language=setupLanguage(config,locale)
      const image=store.get('components')?.image
      if (cpuFallback) check(id==='image' && store.get('installed').includes('image') &&
        image?.engine==='directml' && image.quality==='photo' && config.paths.imageDevice==='auto' &&
        config.paths.imageQuality==='photo' && config.paths.sdEngine!=='webui','Настройки изменились. Повторите установку.')
      const request=cpuFallback?{...config,paths:{...config.paths,sdEngine:'native',imageDevice:'cpu'}}:config
      const {paths={},...metadata}=await this.setup(id,{home:store.home,config:request,language,progress,signal})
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
      case 'apiSave': case 'apiRemove': case 'apiModels': return remoteAction(s,input,signal)
      case 'apiDisconnect': {
        check(!this.transferring && !this.agent.active.size,'Сначала остановите выполняющиеся задачи')
        const before=s.config()
        check(before.model.provider==='remote','Выберите модель из списка')
        const patch=s.get('beforeApi') || {model:defaults.model,routing:defaults.routing}
        checkRemoteChange(s,before,settings(patch,before))
        return s.transaction(()=>{s.set('beforeApi',null);return s.configure(patch)})
      }
      case 'library': return library(s)
      case 'disconnectLocal': case 'removeLocal': {
        check(!this.transferring,'Дождитесь окончания загрузки')
        check(!this.agent.active.size,'Сначала остановите выполняющиеся задачи')
        this.transferring=this.maintenance=true
        try { return await (op==='removeLocal'?removeLocal:disconnectLocal)(s,input) }
        finally { this.transferring=this.maintenance=false }
      }
      case 'state': return this.state()
      case 'forge': return forgeAction(s,input,signal)
      case 'sitePreview': return this.previews.open(input,signal)
      case 'recommendations': return {...await modelOptions(s.home,{refresh:input.refresh===true}),configured:configuredModels(s)}
      case 'dismissWelcome': s.set('modelWelcome',true); return true
      case 'settings': {
        const original = s.config()
        const next = settings(input.patch,original)
        checkRemoteChange(s,original,next,input.consent)
        // A newly enabled API must never inherit a long local run.
        const newRemote=['default','code','analysis','vision'].some(role=>{
          const before=profileFor(original,role), after=profileFor(next,role)
          return after.provider==='remote' && (before.provider!=='remote' ||
            before.profileId!==after.profileId || before.model!==after.model)
        })
        if (newRemote && next.taskMode==='continuous') next.taskMode='normal'
        if (JSON.stringify(original.model) !== JSON.stringify(next.model) ||
          JSON.stringify(original.routing) !== JSON.stringify(next.routing)) {
          check(!this.maintenance,'Дождитесь окончания загрузки')
          if (newRemote || next.model.provider==='remote' || original.model.provider==='remote')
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
        return s.configure(input.patch)
      }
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
        if (kind==='project') await this.previews.clear(id)
        await s.remove(kind, id)
        if (kind==='project') s.set('repository:'+id,null)
        await shutdownWorkbench(filter)
        return true
      }
      case 'reveal': await reveal(s.project(project).root); return true
      case 'launchEditorSetup': return launchEditorSetup(s,id,input.approved,signal)
      case 'pick': return pick(input.kind, signal)
      case 'files': {
        const { root } = s.project(project)
        return files({ ...paths(root), root }, input.path)
      }
      case 'attach': {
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
      case 'restore': {
        const ctx = context(s, s.chat(chat), signal)
        return this.agent.serialized(ctx.projectId, signal, () => restore(ctx, id))
      }
      case 'toggle': {
        if (input.enabled===true) return this.install(id,input.locale,()=>{},signal)
        check(this.transferring!==id,'Дождитесь окончания загрузки')
        const installed = this.toggle(id, input.enabled)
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
      case 'decide': this.agent.approvals.decide(id, input.allow); return true
      case 'stop': this.agent.active.get(chat)?.abort(); return true
      case 'models': return listModels({...modelSettings(input.config || {}, s.config().model),home:s.home,remoteStore:s}, signal, {identify:true})
      case 'unload': await stopModels(); return true
      default: throw new Error('Неизвестная операция')
    }
  }
  async stream(input, send, signal) {
    const { op, name } = object(input)
    if (op === 'run') {
      check(!this.maintenance,'Дождитесь окончания загрузки')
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
      if (op==='downloadLocal' || op==='activateLocal') {
        if (op==='activateLocal') {
          check(!this.agent.active.size,'Сначала остановите выполняющиеся задачи')
          this.maintenance=true
        }
        const work=op==='downloadLocal'?downloadLocal:activateLocal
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
    const { root } = this.store.project(project)
    const type = new Map([
      ['.png', 'image/png'], ['.apng', 'image/apng'], ['.webp', 'image/webp'], ['.gif', 'image/gif'],
      ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.mp4', 'video/mp4'], ['.webm', 'video/webm'],
      ['.wav', 'audio/wav'], ['.mp3', 'audio/mpeg'], ['.ogg', 'audio/ogg']
    ]).get(path.extname(string(file, 'Файл', 2048)).toLowerCase())
    const data = await readSmall(await paths(root).input(file), type ? 100e6 : 1e6)
    if (!type) check(!data.includes(0), 'Нет предпросмотра для этого типа файла')
    return { type: type || 'text/plain; charset=utf-8', data }
  }
}
