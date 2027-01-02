// Only the "custom" entry accepts an address from the user. The server
// resolves preset IDs to these constants independently of the browser.
export const apiServices = [
  {id:'openai',name:'OpenAI',base:'https://api.openai.com/v1'},
  {id:'openrouter',name:'OpenRouter',base:'https://openrouter.ai/api/v1'},
  {id:'groq',name:'Groq',base:'https://api.groq.com/openai/v1'},
  {id:'google',name:'Google AI Studio',base:'https://generativelanguage.googleapis.com/v1beta/openai'},
  {id:'zai',name:'Z.ai (Zhipu AI)',base:'https://api.z.ai/api/paas/v4'},
  {id:'nvidia',name:'NVIDIA NIM',base:'https://integrate.api.nvidia.com/v1'},
  {id:'deepseek',name:'DeepSeek',base:'https://api.deepseek.com'},
  {id:'custom',name:'OpenAI-compatible',base:''}
]
