// BF16 byte counts from the pinned Safetensors headers. sharedBytes covers
// attention, norms and gates across all layers. expertBytes is one expert
// per layer across the model. The final norm is one embedding-width vector.
export const diskTargets=[
  {key:'tiny-moe',name:'TinyMoE 100M 2×8 Chat',template:'tiny-chat',layers:10,experts:8,selected:2,
    cacheMiB:48,kvMiB:60,timeoutSeconds:300,
    sharedBytes:8924160,expertBytes:17694720,vectorBytes:768,projectionBytes:24578304,
    note:'Тестовая англоязычная модель со слабым качеством диалога. Работают все 10 слоёв. Два из восьми экспертов выбираются на каждом слое. Поддержка Kimi K3 и Qwen3.8 2.4T здесь не заявляется.'},
  {key:'qwen3-30',name:'Qwen3 30B A3B Instruct 2507',template:'qwen3-instruct',layers:48,experts:128,selected:8,
    cacheMiB:768,kvMiB:768,timeoutSeconds:3600,
    sharedBytes:1837522944,expertBytes:452984832,vectorBytes:4096,projectionBytes:622329856,
    note:'Экспериментально. Для этой модели сверены конфигурация и заголовки всех 16 частей. Полный запуск 30B на тестовом ПК не выполнялся. 48 слоёв, 8 из 128 экспертов, контекст Free Code до 4096 токенов. Без попаданий в кэш чтение может превысить 6 ГБ на токен. Первый ответ может занять десятки минут.'}
]

// Two full chunks at the default width in disk_moe.py. Within each chunk
// the same expert is read once regardless of how many tokens selected it.
export function diskReadEstimate(target,mbps) {
  const tokens=32,batch=16
  const fixed=(tokens+1)*target.vectorBytes+target.projectionBytes
  const volume=unique=>(fixed+tokens/batch*(target.sharedBytes+unique*target.expertBytes))/1048576
  const minMiB=volume(target.selected)
  const maxMiB=volume(Math.min(target.experts,target.selected*batch))
  const range={tokens,batch,minMiB,maxMiB}
  if(Number.isFinite(mbps) && mbps>0) return {...range,minSeconds:minMiB/mbps,maxSeconds:maxMiB/mbps}
  return range
}

export function diskTarget(key='tiny-moe') {
  const target=diskTargets.find(row=>row.key===key)
  if(!target)throw Error('Для этой архитектуры не проверен запуск с диска')
  return target
}

export function diskOptionError({limitGiB,cacheMiB,kvMiB,prefetch,timeoutSeconds}) {
  if(![8,16,32].includes(limitGiB))return 'Выберите бюджет 8, 16 или 32 ГБ'
  if([[cacheMiB,0,8192],[kvMiB,4,8192],[prefetch,0,1],[timeoutSeconds,10,3600]].some(
    ([n,min,max])=>!Number.isSafeInteger(n) || n<min || n>max))return 'Проверьте параметры режима «С диска»'
  if(cacheMiB+kvMiB+256>=limitGiB*1024)return 'Кэш и контекст не помещаются в бюджет памяти'
  return ''
}

export function diskMemory(sourceBytes,options,target=diskTargets[0]) {
  const capacity=Math.min(options.cacheMiB,Math.ceil(sourceBytes/1048576))
  return (256+capacity+target.kvMiB)*1048576
}

export function diskPreview(plan,options) {
  const target=diskTarget(plan.key)
  const neededRam=diskMemory(plan.sourceBytes,options,target)
  const blocked=diskOptionError(options) ||
    (options.kvMiB<target.kvMiB?'Бюджет KV меньше необходимого для полного контекста модели.':
      plan.diskBlocked?'Недостаточно места на диске':
      neededRam>plan.ram*.88 || neededRam>plan.available*.93?'Недостаточно свободной оперативной памяти':'')
  return {neededRam,blocked}
}
