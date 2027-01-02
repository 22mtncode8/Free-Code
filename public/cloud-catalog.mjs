// Deliberately small allowlist. Free cloud never accepts an arbitrary URL or
// a paid OpenRouter slug. A Groq organization must be on the free tier.
const groq=(id,name)=>({id,name,context:131072,output:65536,vision:false,efforts:['low','medium','high']})
export const cloudProviders=[
  {id:'openrouter',name:'OpenRouter',keysUrl:'https://openrouter.ai/keys',models:[
    {id:'openrouter/free',name:'OpenRouter Free',context:200000,output:8192,vision:true,efforts:[]},
    {id:'google/gemma-4-31b-it:free',name:'Gemma 4 31B',context:262144,output:32768,vision:true,efforts:[],reasoningSwitch:true}
  ]},
  {id:'groq',name:'Groq',keysUrl:'https://console.groq.com/keys',models:[
    groq('openai/gpt-oss-120b','GPT-OSS 120B'),
    groq('openai/gpt-oss-20b','GPT-OSS 20B')
  ]}
]

export function cloudSpec(service,model) {
  return cloudProviders.find(p=>p.id===service)?.models.find(m=>m.id===model)
}

export function cloudKeySupports(profile,service,model) {
  return profile.service===service && Array.isArray(profile.models) &&
    (model?profile.models.includes(model):profile.models.length>0)
}
