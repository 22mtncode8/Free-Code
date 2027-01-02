import { speechOptions } from './speech-models.mjs'
import { weights } from './media-assets.mjs'
import { diffusionWeights } from '../setup/diffusion.mjs'
import { GiB } from '../../public/model-sizes.mjs'

const MiB=1024**2
const runtime=298*MiB
function onnx(id,name,role,tier,ram,description) {
  const {license,source,...file}=weights[id]
  return {id,name,role,tier,description,ram:ram*MiB,vram:0,runtimeBytes:runtime,license,url:source,
    engine:'onnx',assets:[{...file,folder:'media-'+id,name}]}
}
function wan(id,name,tier,ram) {
  const model=weights[id]
  const assets=[model,weights.umt5,weights.wanVae].map(a=>({...a,name:a.file,folder:'wan21'}))
  return {id,name,role:'generateVideo',tier,engine:'diffusion',description:'Из английского текста в короткий ролик. CPU-режим может занять несколько часов. Нужны три файла и FFmpeg.',
    ram:ram*GiB,vram:0,runtimeBytes:130*MiB,license:model.license,url:model.source,assets}
}

export const visualOptions=[
  onnx('birefnet','BiRefNet Lite','background','quality',7168,'Подробная маска объекта при разрешении 1024. Для волос и сложных границ.'),
  onnx('modnet','MODNet','background','fit',1536,'Специализация на портретах. Лучше выбрать U²-NetP для предмета на столе.'),
  onnx('u2netp','U²-NetP','background','fast',768,'Лёгкое выделение главного объекта на CPU. Вход 320 × 320.'),
  onnx('swin2sr','Swin2SR ×2','editImage','quality',4096,'Увеличение и восстановление деталей по небольшим фрагментам. Полные веса.'),
  onnx('swin2sr-int8','Swin2SR ×2 · UINT8','editImage','fit',2048,'Тот же масштаб с компактными весами. Возможна потеря мелких деталей.'),
  onnx('espcn','Sub-pixel CNN ×3','editImage','fast',768,'Увеличение яркостного канала. Цвет восстанавливается интерполяцией.'),
  onnx('resnet50','ResNet-50 v2','videoAnalysis','quality',2048,'Сопоставляет признаки объектов в кадрах. Для более сложных сцен.'),
  onnx('mobilenet','MobileNet V2','videoAnalysis','fit',1024,'Компактная оценка смены содержимого кадра на CPU.'),
  onnx('squeezenet','SqueezeNet 1.0','videoAnalysis','fast',768,'Быстрый просмотр ключевых кадров. Может пропустить короткую склейку.'),
  wan('wan14','Wan 2.1 T2V · 14B','quality',62),
  wan('wan13','Wan 2.1 T2V · 1.3B','fast',22),
  {id:'sdxl',name:'SDXL Base 1.0',role:'generateImage',tier:'quality',ram:14*GiB,vram:0,runtimeBytes:130*MiB,
    engine:'diffusion',license:'OpenRAIL++',url:'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0',
    description:'Генерация изображений высокого разрешения. Подробное описание на английском.',
    assets:[{file:'sd_xl_base_1.0.safetensors',name:'SDXL Base 1.0',folder:'sdxl-base',bytes:6938078334,
      url:'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/resolve/462165984030d82259a11f4367a4eed129e94a7b/sd_xl_base_1.0.safetensors',
      sha:'31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b'}]},
  {id:'vision51',name:'Realistic Vision 5.1',role:'generateImage',tier:'fit',ram:6*GiB,vram:0,runtimeBytes:130*MiB,
    engine:'diffusion',license:'CreativeML Open RAIL-M · VAE MIT',url:'https://huggingface.co/SG161222/Realistic_Vision_V5.1_noVAE',
    description:'Фотографии и иллюстрации для сайтов. Модель и отдельный декодер. Лучше работает с английским описанием.',
    assets:diffusionWeights('photo')},
  {id:'sdxs',name:'SDXS 512',role:'generateImage',tier:'fast',ram:3*GiB,vram:0,runtimeBytes:130*MiB,
    engine:'diffusion',license:'OpenRAIL++',url:'https://huggingface.co/akleine/sdxs-512',
    description:'Быстрый эскиз в один шаг. Предпочтителен короткий текст по-английски.',assets:diffusionWeights('fast')}
]
export const mediaOptions=[...visualOptions,...speechOptions]

export function mediaSourceFor(files) {
  return mediaOptions.find(o=>o.assets.length===files.length && o.assets.length && o.assets.every(a=>files.some(f=>f.bytes===a.bytes && f.sha===a.sha)))
}
