// Internal wire formats for local providers. Chat settings, plugins, and
// browser input cannot supply a schema. The caller still validates replies.
const text={type:'string'}
const shape=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
const step=shape({title:text,check:text,requiresAction:{type:'boolean'}})
const yes={const:true},no={const:false}
const formats=new Map([
  ['patch',shape({edits:{type:'array',items:shape({before:text,after:text}),minItems:1,maxItems:8}})],
  ['action',{oneOf:[shape({tool:text,args:{type:'object',additionalProperties:true}}),shape({blocked:text})]}],
  ['plan',shape({brief:text,tasks:{type:'array',items:step,minItems:1,maxItems:10}})],
  ['review',{oneOf:[shape({ok:yes,summary:text}),shape({ok:no,feedback:text,check:text})]}],
  ['audit',{oneOf:[shape({ok:yes,answer:text}),shape({ok:no,next:step})]}]
])

export function structuredReply(provider,kind) {
  const schema=formats.get(kind)
  if (!schema) return {}
  if (provider==='ollama') return {format:schema}
  if (provider==='llama') return {response_format:{type:'json_object',schema}}
  return {}
}
