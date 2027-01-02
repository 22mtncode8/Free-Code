import test from 'node:test'
import assert from 'node:assert/strict'
import { structuredReply } from '../src/models/structured.mjs'

test('only scheduled local stages constrain JSON on the wire',()=>{
  for (const kind of ['plan','review','audit','action','agentTurn','repair','sourceReview']) {
    assert.deepEqual(structuredReply('remote',kind),{})
    assert.deepEqual(structuredReply('openai',kind),{})
    const {response_format:llama}=structuredReply('llama',kind)
    assert.equal(llama.type,'json_object')
    const {format}=structuredReply('ollama',kind)
    assert.deepEqual(llama.schema,format)
    if(kind==='sourceReview') {
      const [accept,fix]=format.oneOf
      assert.deepEqual(accept.required,['ok'])
      assert.equal(accept.properties.ok.const,true)
      assert.equal(fix.properties.ok.const,false)
      assert.deepEqual(fix.required,['ok','defect','edits'])
      assert.equal(fix.properties.edits.minItems,1)
    }
    if(kind==='repair') {
      const [edit,empty]=format.oneOf
      assert.equal(edit.properties.tool.const,'code.edit')
      assert.deepEqual(edit.properties.args.required,['path','before','after'])
      assert.equal(edit.properties.args.additionalProperties,false)
      assert.deepEqual(empty,{type:'object',properties:{},required:[],additionalProperties:false})
    }
    if(kind==='action') {
      assert.deepEqual(format.oneOf[0].required,['tool','args'])
      assert.equal(format.oneOf[0].properties.args.additionalProperties,true)
      assert.equal(format.oneOf[0].additionalProperties,false)
      assert.deepEqual(format.oneOf[1].required,['blocked'])
    }
    if(kind==='agentTurn') {
      assert.deepEqual(format.oneOf.map(branch=>branch.required),[['tool','args'],['answer'],['blocked']])
      assert.ok(format.oneOf.every(branch=>branch.additionalProperties===false))
    }
  }
  for(const kind of ['chat','constructor',undefined,'arbitrary',{}]) assert.deepEqual(structuredReply('llama',kind),{})
  assert.equal(structuredReply('ollama','plan').format.properties.tasks.maxItems,10)
  assert.deepEqual(structuredReply('llama','review').response_format.schema.oneOf[0].required,['ok','summary'])
  assert.deepEqual(structuredReply('llama','audit').response_format.schema.oneOf[0].required,['ok','answer'])
})
