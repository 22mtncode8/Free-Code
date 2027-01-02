import { landingIntent, briefObject, briefMessages, parseBrief } from './brief.mjs'
import { renderLanding } from './render.mjs'

// A content brief never picks a path, an action or a script. Do not start a
// second provider or send local requests to the cloud on this optional path.
export async function buildLanding({create,text,config,analysis,generate,send,signal}) {
  if (!create || !/\.html?$/i.test(create.path) || config.taskMode!=='normal' || config.instructions.trim()) return null
  const task=create.standalone?text:create.task
  const plan=landingIntent(task,config)
  if (!plan) return null
  const useAuthor=['high','max'].includes(config.effort) && ['llama','openai','ollama'].includes(analysis.model.provider)
  const model=useAuthor?analysis.model:config.model
  const messages=briefMessages(task,plan,useAuthor?'full':'short')
  if (messages[0].content.length+task.length>model.context) return null
  send({type:'working',label:'Готовлю содержание сайта'})
  const options={...model,structuredReply:plan.kind==='menu'?'menu':'showcase',
    temperature:Math.min(.3,model.temperature),outputLimit:960}
  // Show activity without ever streaming unvalidated JSON into the chat.
  let stream='',count=0
  const progress=chunk=>{
    stream+=chunk
    const items=stream.match(/"description"\s*:\s*"(?:[^"\\]|\\.)*"/g)?.length||0
    if (items<=count) return
    count=items
    send({type:'working',label:'Готовлю содержание сайта · '+items})
  }
  let data
  try {
    const answer=await generate(options,messages,progress,signal,useAuthor)
    signal.throwIfAborted()
    data=parseBrief(answer,plan)
    // Retry once only when the model actually understood the JSON task.
    // Keep malformed content out of the next prompt. Unsupported providers
    // and ordinary source-code replies go directly to the standard route.
    if (!data && Array.isArray(briefObject(answer)?.items)) {
      const retry=briefMessages(task,plan,'retry')
      if (retry[0].content.length+task.length<=model.context) {
        send({type:'working',label:'Уточняю содержание сайта'})
        stream=''
        count=0
        data=parseBrief(await generate({...options,temperature:0},retry,progress,signal,useAuthor),plan)
      }
    }
  } catch (error) {
    signal.throwIfAborted()
    if (!error.modelUnavailable && error.code!=='MODEL_TRUNCATED' &&
        !/schema|response_format|grammar|json_object/i.test(error.message)) throw error
  }
  signal.throwIfAborted()
  if (!data) {
    send({type:'working',label:'Перехожу к генерации HTML'})
    return null
  }
  send({type:'working',label:'Собираю адаптивную страницу'})
  return renderLanding(data,plan)
}
