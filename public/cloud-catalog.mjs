// Deliberately small allowlist. Free cloud never accepts an arbitrary URL or
// a paid OpenRouter slug. A Groq organization must be on the free tier.
const groq=(id,name)=>({id,name,context:131072,output:65536,vision:false,efforts:['low','medium','high']})
export const cloudProviders=[
  {id:'openrouter',name:'OpenRouter',keysUrl:'https://openrouter.ai/keys',models:[
    {id:'openrouter/free',name:'OpenRouter Free',context:200000,output:8192,vision:true,efforts:[]},
    {id:'google/gemma-4-31b-it:free',name:'Gemma 4 31B',context:262144,output:32768,vision:true,efforts:[],reasoningSwitch:true}
  ]},
  {id:'groq',name:'Groq',keysUrl:'https://console.groq.com/keys',freeTierRequired:true,models:[
    groq('openai/gpt-oss-120b','GPT-OSS 120B'),
    groq('openai/gpt-oss-20b','GPT-OSS 20B')
  ]},
  {id:'google',name:'Google AI Studio',keysUrl:'https://aistudio.google.com/apikey',freeTierRequired:true,
    accessNote:{ru:'Используйте ключ Gemini API проекта без платного тарифа. Доступ зависит от региона и квоты.',
      en:'Use a Gemini API key from a free-tier project. Region and quota limits apply.'},models:[
    {id:'gemini-3.1-flash-lite',name:'Gemini 3.1 Flash-Lite',context:262144,output:65536,vision:true,efforts:['low','medium','high']}
  ]},
  {id:'zai',name:'Z.ai (Zhipu AI)',keysUrl:'https://z.ai/manage-apikey/apikey-list',
    accessNote:{ru:'Нужен ключ международной платформы Z.ai. В очередь входят только версии Flash.',
      en:'Use a key from the international Z.ai platform. Only Flash models are in this list.'},models:[
    {id:'glm-4.7-flash',name:'GLM-4.7-Flash',context:200000,output:8192,vision:false,efforts:[]},
    {id:'glm-4.6v-flash',name:'GLM-4.6V-Flash',context:128000,output:8192,vision:true,efforts:[]}
  ]},
  {id:'nvidia',name:'NVIDIA NIM',keysUrl:'https://build.nvidia.com/explore/discover?modal=api-key',freeTierRequired:true,
    accessNote:{ru:'Бесплатный доступ для разработки зависит от квоты NVIDIA. Каталог публичный, доступ ключа проверяется при первом запросе.',
      en:'Free developer access depends on NVIDIA quotas. The catalog is public. Your key is checked on the first request.'},models:[
    {id:'nvidia/nemotron-3.5-lightning-30b-a3b',name:'Nemotron 3.5 Lightning 30B',context:262144,output:32768,vision:false,efforts:[]}
  ]}
]

export function cloudSpec(service,model) {
  return cloudProviders.find(p=>p.id===service)?.models.find(m=>m.id===model)
}

export function cloudKeySupports(profile,service,model) {
  return profile.service===service && Array.isArray(profile.models) &&
    (model?profile.models.includes(model):profile.models.length>0)
}

// The same view drives the composer, queued recipients and the server's model.
// Only a service ID is saved per chat. Keys and approved order stay in the plan.
export function cloudChatConfig(config,plan,chat) {
  const model=config.model
  if(!chat || !plan || !model.cloudId || model.cloudId!==plan.id)return config
  const service=plan.choices?.[chat]
  if(!service)return {...config,model:{...model,cloudChatId:chat}}
  const routes=plan.routes.filter(r=>r.service===service)
  const specs=routes.map(r=>cloudSpec(service,r.model))
  if(!routes.length || !specs.every(Boolean))throw Error('Выберите облачный сервис заново.')
  return {...config,model:{...model,cloudChatId:chat,cloudService:service,
    model:routes[0].model,profileId:routes[0].keyIds[0],vision:specs.some(m=>m.vision),
    context:Math.max(...specs.map(m=>m.context))}}
}
