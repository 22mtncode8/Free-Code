// Only the "custom" entry accepts an address from the user. The server
// resolves preset IDs to these constants independently of the browser.
export const apiServices = [
  {id:'openai',name:'OpenAI',base:'https://api.openai.com/v1'},
  {id:'openrouter',name:'OpenRouter',base:'https://openrouter.ai/api/v1'},
  {id:'groq',name:'Groq',base:'https://api.groq.com/openai/v1'},
  {id:'deepseek',name:'DeepSeek',base:'https://api.deepseek.com'},
  {id:'custom',name:'OpenAI-compatible',base:''}
]
