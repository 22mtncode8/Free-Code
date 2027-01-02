// Internal wire formats for local providers. Chat settings, plugins, and
// browser input cannot supply a schema. The caller still validates replies.
const text={type:'string'}
const shape=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
const step=shape({title:text,check:text,requiresAction:{type:'boolean'}})
const showcase=price=>shape({brand:text,category:text,intro:text,items:{
  type:'array',minItems:4,maxItems:8,items:shape({name:text,group:text,description:text,
    ...(price?{price:{type:'integer',minimum:1,maximum:1000000}}:{})})
}})
const yes={const:true},no={const:false}
const siteConcept={concept:text,composition:text,artwork:text,palette:text,typography:text,interaction:text,illustrate:{type:'boolean'}}
const formats=new Map([
  ['siteConcept',shape(siteConcept)],
  ['siteConceptPhoto',shape({...siteConcept,photograph:{type:'boolean'}})],
  ['artSubject',shape({seen:text,matches:{type:'boolean'},prompt:text})],
  ['copyProof',{type:'array',items:text,minItems:1,maxItems:6}],
  ['responsiveCSS',shape({css:text})],
  ['menu',showcase(true)],
  ['showcase',showcase(false)],
  ['sourceReview',{oneOf:[shape({ok:yes}),shape({ok:no,defect:text,
    edits:{type:'array',items:shape({before:text,after:text}),minItems:1,maxItems:6}})]}],
  ['sitePatch',shape({edits:{type:'array',items:shape({path:text,before:text,after:text}),minItems:1,maxItems:32}})],
  ['repair',{oneOf:[shape({tool:{const:'code.edit'},args:shape({path:text,before:text,after:text})}),shape({})]}],
  ['patch',shape({edits:{type:'array',items:shape({before:text,after:text}),minItems:1,maxItems:8}})],
  ['action',{oneOf:[shape({tool:text,args:{type:'object',additionalProperties:true}}),shape({blocked:text})]}],
  ['agentTurn',{oneOf:[shape({tool:text,args:{type:'object',additionalProperties:true}}),shape({answer:text}),shape({blocked:text})]}],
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
