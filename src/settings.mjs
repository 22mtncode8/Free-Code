import { check, choice, localUrl, number, object, string } from './validate.mjs'
import { directMLModel } from './models/directml-runtime.mjs'
import { remoteSettings } from './models/remote-config.mjs'
import { cloudInUse, continuousAllowed, localOnlyNotice } from '../public/capabilities.mjs'
import { languages } from '../public/languages.mjs'
import { efforts, taskModes } from '../public/choices.mjs'

export const permissions = {
  read: ['Чтение проекта', 'Список папок, чтение файлов и поиск текста'],
  write: ['Изменение файлов', 'Создание, редактирование и перенос внутри проекта'],
  remove: ['Удаление', 'Перемещение файлов проекта в корзину Free Code'],
  shell: ['Терминал', 'Команды с правами текущего пользователя, включая доступ за пределами проекта и к сети'],
  screen: ['Экран', 'Снимки экрана могут содержать личные данные'],
  mouse: ['Мышь', 'Перемещение, нажатия и прокрутка в активном окне'],
  keyboard: ['Клавиатура', 'Ввод текста и сочетаний клавиш в активном окне'],
  launch: ['Приложения', 'Запуск программ и управление окнами с правами пользователя'],
  web: ['Интернет', 'Запросы к веб-страницам и загрузка их содержимого'],
  browser: ['Управление браузером', 'Переходы, ввод данных и клики в отдельном профиле'],
  media: ['Обработка медиа', 'Локальные генераторы, FFmpeg и синтез речи'],
  imageApi: ['Генератор изображений', 'Генерация по описанию в локальном Stable Diffusion']
}

export const defaults = {
  responseLanguage: 'auto', customLanguage: '', projectContext: true, quickSites:false,
  model: { provider: 'ollama', url: 'http://127.0.0.1:11434', model: '', gguf: '', llamaPath: 'llama-server',
    temperature: 0.3, context: 8192, vision: false, mmproj:'', device:'auto', gpuLayers:'auto' },
  routing: { enabled:true, code:null, analysis:null, vision:null },
  paths: { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', piper: '', piperModel: '', sdUrl: 'http://127.0.0.1:7860',
    browserPath: '', unityPath: '', robloxPath: '', git: '', sdEngine: 'auto', imageQuality:'fast', imageDevice:'auto' },
  permissions: Object.fromEntries(Object.keys(permissions).map(k => [k, k === 'read' ? 'allow' : 'ask'])),
  videoAds:{placement:'end',interval:30}, continuousMinutes:60,
  theme: 'dark', mode: 'agent', taskMode:'normal', effort:'medium', steps: 10, instructions: ''
}

function fields(data, keys, max = 4096) {
  return Object.fromEntries(keys.map(k => [k, string(data[k], k, max, true).trim()]))
}

export function modelSettings(input, base = defaults.model) {
  const data = { ...defaults.model, ...base, ...object(input) }
  if (data.provider==='remote') return remoteSettings(data,defaults.model)
  if (data.provider==='disk' || data.provider==='transformers') {
    check(typeof data.engineId==='string' && /^[a-f0-9-]{36}$/.test(data.engineId),'Выберите локальную модель из библиотеки')
    check(Number.isSafeInteger(data.parameterCount) && data.parameterCount>0,'Проверьте число параметров модели')
    return {...defaults.model,provider:data.provider,engineId:data.engineId,model:string(data.model,'Модель',240),
      context:Math.floor(number(data.context,1024,32768)),parameterCount:data.parameterCount,temperature:0,device:'cpu'}
  }
  if (data.provider==='directml') {
    check(data.model===directMLModel.name,'Выберите модель из списка')
    check(!data.folderId || data.folderId==='profile' || /^[a-f0-9-]{36}$/.test(data.folderId),'Выберите зарегистрированную папку моделей')
    return {...defaults.model,provider:'directml',model:directMLModel.name,device:'gpu',context:4096,
      ...(data.folderId && data.folderId!=='profile'?{folderId:data.folderId}:{}),
      temperature:number(data.temperature,0,2)}
  }
  const device = choice(data.device,['auto','gpu','cpu'],'CPU / GPU')
  check(data.gpuLayers==='auto' || Number.isInteger(data.gpuLayers) && data.gpuLayers>=1 && data.gpuLayers<=1024,'GPU layers')
  const same=['provider','model','gguf','url'].every(key=>base[key]===data[key])
  const count=Object.hasOwn(input,'parameterCount') || same ? data.parameterCount : undefined
  const accessSource=Object.hasOwn(input,'accessSource') || same ? data.accessSource : undefined
  return {
    ...fields(data, ['model', 'gguf', 'llamaPath','mmproj']),
    ...(Number.isSafeInteger(count) && count>0 ? {parameterCount:count} : {}),
    ...(['engine','catalog','registry','unknown'].includes(accessSource)?{accessSource}:{}),
    device, gpuLayers:data.gpuLayers,
    provider: choice(data.provider, ['ollama', 'openai', 'llama'], 'Движок'),
    url: localUrl(data.url),
    temperature: number(data.temperature, 0, 2),
    context: Math.floor(number(data.context, 1024, 262144)),
    vision: data.vision === true
  }
}

function modelRouting(input,base) {
  const routes={...defaults.routing,...base,...object(input)}
  check(typeof routes.enabled==='boolean','Проверьте автоматический выбор моделей')
  const result={enabled:routes.enabled}
  for (const id of ['code','analysis','vision']) {
    const profile=routes[id]===null ? null : modelSettings(routes[id])
    if (profile) {
      check(profile.provider==='llama'?profile.gguf:profile.model,'Укажите модель')
      if (id==='vision') check(profile.vision,'Модель не принимает изображения')
    }
    result[id]=profile
  }
  return result
}

export function settings(input, base = defaults) {
  const data = { ...base, ...object(input) }
  const responseLanguage = choice(data.responseLanguage, languages.map(([code]) => code), 'Язык ответов')
  const customLanguage = string(data.customLanguage, 'Название языка', 64, true).trim()
  check(!customLanguage || /^\p{L}[\p{L}\p{M} ’'()-]*$/u.test(customLanguage), 'Введите название языка, например «Татарский»')
  check(responseLanguage !== 'custom' || customLanguage, 'Укажите название языка')
  check(typeof data.projectContext==='boolean','Проверьте настройку контекста проекта')
  check(typeof data.quickSites==='boolean','Проверьте настройку быстрой сборки сайтов')
  const ads={...defaults.videoAds,...base.videoAds,...object(input.videoAds===undefined?{}:input.videoAds)}
  choice(ads.placement,['end','middle','interval'],'Расположение рекламы')
  check(Number.isInteger(ads.interval) && ads.interval>=1 && ads.interval<=300,'Укажите интервал от 1 до 300 секунд')
  choice(data.continuousMinutes,[60,120],'Время работы')
  const access = { ...base.permissions, ...object(data.permissions) }
  const paths = fields({ ...base.paths, ...object(data.paths) }, Object.keys(defaults.paths))
  paths.sdUrl = localUrl(paths.sdUrl)
  choice(paths.sdEngine, ['auto','native','webui'], 'Stable Diffusion')
  choice(paths.imageQuality, ['fast','photo'], 'Stable Diffusion')
  choice(paths.imageDevice, ['auto','cpu','gpu'], 'CPU / GPU')
  check(Object.keys(access).every(k => Object.hasOwn(permissions, k)), 'Неизвестное разрешение')
  for (const [k,v] of Object.entries(access)) choice(v, ['allow', 'ask', 'deny'], permissions[k][0])
  const model=modelSettings(data.model,base.model)
  const routing=modelRouting(data.routing,base.routing)
  const taskMode=choice(data.taskMode,taskModes.map(([id])=>id),'Режим модели')
  const continuous=data.mode==='agent' && continuousAllowed({model,routing})
  if (input?.taskMode==='continuous') check(continuous,cloudInUse({model,routing})?localOnlyNotice:
    'Непрерывный режим доступен для средних и топовых моделей')
  return {
    model,routing,videoAds:{placement:ads.placement,interval:ads.interval},continuousMinutes:data.continuousMinutes,
    responseLanguage, customLanguage, projectContext:data.projectContext, quickSites:data.quickSites,
    paths, permissions: access,
    steps: Math.floor(number(data.steps, 1, 30)),
    theme: choice(data.theme, ['light', 'dark', 'system'], 'Тема'),
    mode: choice(data.mode, ['agent', 'readonly', 'chat'], 'Режим'),
    taskMode:taskMode==='continuous' && !continuous?'normal':taskMode,
    effort: choice(data.effort,efforts.map(([id])=>id),'Усилие'),
    instructions: string(data.instructions, 'Инструкции', 6000, true)
  }
}
