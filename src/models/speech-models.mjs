import { activeMedia, verifyRegistered } from './local-registry.mjs'
import { requireRole } from '../../public/model-roles.mjs'
import { repository, russianVoice } from '../plugins/media/voice-setup.mjs'
import { speechBytes, speechRuntime } from '../plugins/media/speech-runtime.mjs'
import { probeSpeech, runSpeech } from '../plugins/media/speech-inference.mjs'
import { check } from '../validate.mjs'

const MiB=1024**2
function piper(tier,speaker,[voice,bytes,sha,configBytes,configSha]) {
  const part=voice.split('-')[1]
  const id='piper-ru-'+part
  const name='Piper · '+speaker
  const path='ru/ru_RU/'+part+'/medium/'
  const asset=(suffix,bytes,sha)=>{
    const file=voice+'.onnx'+suffix
    return {name,file,folder:id,bytes,sha,url:repository+path+file}
  }
  return {id,name,role:'tts',tier,ram:512*MiB,vram:0,runtimeBytes:speechBytes.tts,
    description:'Русский голос, 22,05 кГц. Обе модели Piper одного размера и уровня medium. Выберите по тембру.',
    license:'Piper MIT · данные Nabu Casa CC0 · eSpeak NG GPL-3.0',
    url:repository.replace('/resolve/','/blob/')+path+'MODEL_CARD',
    assets:[asset('',bytes,sha),asset('.json',configBytes,configSha)]}
}

const whisperRepo='https://huggingface.co/ggerganov/whisper.cpp'
const revision='5359861c739e955e79d9a303bcbc70fb988958b1'
function whisper(tier,size,ram,description,bytes,sha) {
  const file='ggml-'+size+'-q5_1.bin'
  const id='whisper-'+size+'-q5'
  const name='Whisper '+size+' · Q5_1'
  return {id,name,role:'asr',tier,ram:ram*MiB,vram:0,runtimeBytes:speechBytes.asr,
    description,license:'MIT · OpenAI Whisper, ggml-org/whisper.cpp',url:whisperRepo+'/blob/'+revision+'/'+file,
    assets:[{name,file,folder:id,bytes,sha,url:whisperRepo+'/resolve/'+revision+'/'+file}]}
}

export const speechOptions=[
  piper('fit','Денис',russianVoice),
  piper('quality','Дмитрий',['ru_RU-dmitri-medium',63201294,'f073356ebc4bd0f80c5af58df2953a5988bd5bdab1eb38635ce960b071fbefcb',
    4824,'667ef3117bc642c2892dff7690d8bdc8ca4228aeaa783b2dc1416df632855e0d']),
  whisper('fast','tiny',512,'Для коротких записей и слабых ПК. Шум и имена часто требуют ручной проверки.',
    32152673,'818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7'),
  whisper('fit','base',768,'Многоязычное распознавание на процессоре, включая русский язык.',
    59707625,'422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898'),
  whisper('quality','small',1536,'Старшая из трёх локальных моделей для расшифровки. Требует больше памяти и времени.',
    190085487,'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb')
]

function match(item,role) {
  const option=speechOptions.find(o=>o.id===item.provider)
  check(option && option.role===role,'Выберите совместимую речевую модель')
  requireRole(item,role)
  check(item.files?.length===option.assets.length && option.assets.every(a=>item.files.some(f=>
    typeof f.file==='string' && !/[\\/:]/.test(f.file) && f.file!=='.' && f.file!=='..' &&
    f.bytes===a.bytes && f.sha===a.sha)),'Состав речевой модели не совпадает с выбранным пакетом')
  return option
}

export async function prepareSpeech(store,item,progress=()=>{},signal) {
  const option=match(item,item.roles?.[0])
  await verifyRegistered(store,item,signal)
  const program=await speechRuntime(store.home,option.role,signal,progress,true)
  progress({phase:'test',component:option.name})
  await probeSpeech({home:store.home,item,option,program,signal})
}

export function speechProviders(store) {
  function provider(role) {
    const item=activeMedia(store,role)
    if (!item) return
    const option=match(item,role)
    return async (args,ctx)=>{
      const assertAccess=()=>{
        ctx.signal?.throwIfAborted()
        ctx.assertSiteAccess?.()
        const config=store.config()
        const needs=role==='tts'?['media','write']:['media','read','write']
        check(needs.every(k=>['ask','allow'].includes(config.permissions[k])) &&
          activeMedia(store,role)?.id===item.id,'Изменилось назначение речевой модели или доступ к файлам')
      }
      assertAccess()
      await verifyRegistered(store,item,ctx.signal)
      const program=await speechRuntime(store.home,role,ctx.signal)
      return runSpeech({home:store.home,item,option,program,signal:ctx.signal,assertAccess},args,ctx)
    }
  }
  return {get systemVoice(){return store.get('speechUseSystem')===true},get tts(){return provider('tts')},get asr(){return provider('asr')}}
}
