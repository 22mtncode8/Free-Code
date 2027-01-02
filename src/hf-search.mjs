const tasks={
  'text-generation':'Генерация текста и ответы на вопросы',
  'text2text-generation':'Преобразование текста',
  'image-text-to-text':'Ответы по изображениям и тексту',
  'text-to-image':'Рисование по описанию',
  'image-to-image':'Обработка изображений',
  'text-to-video':'Видео по описанию',
  'text-to-speech':'Озвучивание текста',
  'automatic-speech-recognition':'Расшифровка речи',
  'feature-extraction':'Представление данных для поиска и сравнения',
  'sentence-similarity':'Смысловой поиск и сравнение предложений',
  'fill-mask':'Заполнение пропусков в тексте',
  'translation':'Перевод',
  'summarization':'Краткое изложение текста',
  'object-detection':'Поиск объектов на изображении',
  'image-classification':'Классификация изображений',
  'text-classification':'Классификация текста'
}

async function read(url,signal,request) {
  const response=await request(url,{signal,redirect:'error'})
  if (response.status===429) throw Error('Лимит запросов Hugging Face. Повторите поиск позже.')
  if (!response.ok) throw Error('Hugging Face · HTTP '+response.status)
  return response.json()
}

function description(model,files) {
  const {id,downloads=0,likes=0,gated,pipeline_tag:task}=model
  const url='https://huggingface.co/'+id
  // Some GGUF repositories index the vision projector instead of the full model.
  const billions=id.match(/(?:^|[-_ /])(\d+(?:\.\d+)?)b(?:[-_.]|$)/i)?.[1]
  const params=model.gguf?Math.max(model.gguf.total || 0,Number(billions || 0)*1e9):model.safetensors?.total
  // A tree can contain auxiliary encoders or only part of a sharded model.
  // Do not present those as a complete runnable model's memory requirements.
  const weights=files.filter(f=>/\.gguf$/i.test(f.path) &&
    !/mmproj|projector|vision|encoder|decoder|draft|mtp|of-\d+\.gguf/i.test(f.path) &&
    f.size>0 && (!params || f.size>=params/8))
  const sample=weights.find(f=>/q4_k_m/i.test(f.path)) || weights[0]
  const measured=sample?.size || (!model.gguf && model.safetensors?.totalFileSize)
  const bytes=measured || (params && params*(model.gguf?0.65:2))
  const format=sample?.path.match(/(?:IQ|Q|F|BF)\d[\w_]*(?=\.gguf$)/i)?.[0] ||
    (model.gguf?'GGUF, около 5 бит':model.safetensors?.totalFileSize?'Safetensors':'16 бит')
  const size=bytes?format+' · ≈ '+(bytes/1e9).toLocaleString('ru',{maximumSignificantDigits:3})+' ГБ'+
    (measured?'':' · расчётная оценка, проверьте размер выбранного файла'):'Размеры файлов на сайте'
  const gb=bytes/2**30
  const hardware=bytes?'Ориентир для CPU · от '+Math.ceil(4+gb*1.35)+' ГиБ ОЗУ с запасом на ОС. Для GPU — от '+
    Math.ceil(1+gb*1.25)+' ГиБ видеопамяти при полном размещении. Контекст увеличивает расход.':'Требования зависят от выбранных весов и движка'
  const result=model.evalResults?.find(r=>r.data?.dataset?.id && Number.isFinite(r.data.value))
  let efficiency='Нет результатов тестов в каталоге'
  if (result) efficiency=result.data.dataset.id+' · '+result.data.value+(result.verified?'':' (без подтверждения)')
  else if (params && measured) efficiency='Плотность весов · ≈ '+(bytes*8/params).toFixed(1)+' бит на параметр. Качество не измерено.'
  const purpose=/coder|starcoder|codegemma/i.test(id)?'Написание и анализ кода':tasks[task] || task || 'Назначение уточняйте в карточке'
  return {id,url,filesUrl:url+'/tree/main',task:task||'',purpose,size,hardware,efficiency,downloads,likes,gated:!!gated,censorship:censorshipInfo(model)}
}

function censorshipInfo(model) {
  const declarations=[model.id.split('/').at(-1),...(model.tags || [])]
  const uncensored=declarations.find(text=>/(?:^|[-_\s])(?:uncensored|abliterated)(?:$|[-_\s])/i.test(text))
  const moderated=declarations.find(text=>/^(?:moderated|censored)$/i.test(text))
  if (uncensored && !moderated) return {value:'uncensored',label:'Без цензуры — заявление автора',evidence:uncensored}
  if (moderated && !uncensored) return {value:'moderated',label:'С ограничениями — заявление автора',evidence:moderated}
  return {value:'unknown',label:'Нет однозначного заявления о цензуре'}
}

export async function searchModels({query='',censorship='all'},signal,request=fetch) {
  if (typeof query!=='string' || query.length>180) throw Error('Введите до 180 символов')
  if (!['all','uncensored','moderated','unknown'].includes(censorship)) throw Error('Выберите фильтр цензуры')
  const url=new URL('https://huggingface.co/api/models')
  url.searchParams.set('search',query.trim())
  url.searchParams.set('limit',censorship==='all'?'12':'50')
  url.searchParams.set('sort','downloads')
  for (const field of ['downloads','likes','pipeline_tag','gated','gguf','safetensors','evalResults','tags']) url.searchParams.append('expand[]',field)
  const timeout=AbortSignal.timeout(15000)
  const combined=signal?AbortSignal.any([signal,timeout]):timeout
  const rows=await read(url,combined,request).catch(error=>{
    if (error instanceof TypeError) throw Error('Не удалось подключиться к Hugging Face. Проверьте подключение к интернету.')
    throw error
  })
  const candidates=rows.filter(m=>/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)?$/.test(m.id) &&
    (censorship==='all' || censorshipInfo(m).value===censorship)).slice(0,12)
  const models=await Promise.all(candidates.map(async model=>{
    const files=model.gguf && !model.gated?
      await read('https://huggingface.co/api/models/'+model.id+'/tree/main',combined,request).catch(()=>[]):[]
    return description(model,Array.isArray(files)?files:[])
  }))
  return {models}
}
