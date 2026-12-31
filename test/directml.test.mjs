import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { directMLModel, directMLChat, directMLStatus, setupDirectML, stopDirectML } from '../src/models/directml.mjs'
import { directMLDownloads, verifiedPaths } from '../src/models/directml-runtime.mjs'

const prompt=[{role:'user',content:'Respond with the capital of Italy, in English. One word.'}]

test('DirectML offers a fixed hardware model with a full download size',()=>{
  assert.equal(directMLModel.id,'phi-dml')
  assert.match(directMLModel.name,/Phi-3.+DirectML/)
  assert.equal(directMLModel.bytes,2166349835)
  assert.equal(directMLDownloads.reduce((sum,file)=>sum+file.bytes,0),directMLModel.bytes)
  assert.equal(directMLDownloads.filter(file=>file.folder==='phi3-dml-5f5f794').length,9)
  assert.ok(directMLDownloads.every(file=>Object.isFrozen(file) && /^[a-f0-9]{64}$/.test(file.sha)))
  assert.ok(Object.isFrozen(directMLModel))
})

test('DirectML rejects invalid input and image attachments before GPU or network access',async()=>{
  for (const messages of [[],[{role:'developer',content:'hi'}],[{role:'user',content:{}}]]) {
    await assert.rejects(directMLChat({},messages),/сообщени/)
  }
  await assert.rejects(directMLChat({},[{...prompt[0],images:['AQ==']}]),/только текст/)
  await assert.rejects(directMLChat({temperature:NaN},prompt),/Температура/)
  await assert.rejects(directMLChat({temperature:3},prompt),/Температура/)
  await assert.rejects(directMLChat({maxTokens:4097},prompt),/Длина ответа/)
  await assert.rejects(directMLChat({model:'other.onnx',path:'x',executable:'other.exe'},prompt),/Windows x64|папка данных/)
})

test('DirectML propagates cancellation before setup, runtime start and token generation',async()=>{
  const reason=Error('cancelled')
  const signal=AbortSignal.abort(reason)
  await assert.rejects(setupDirectML({signal}),error=>error===reason)
  await assert.rejects(directMLStatus({signal}),error=>error===reason)
  await assert.rejects(directMLChat({},prompt,assert.fail,signal),error=>error===reason)
  await stopDirectML()
  await stopDirectML()
})

test('DirectML refuses a linked runtime or an unexpected library before spawning a helper',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'fc-dml-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const other=path.join(home,'other')
  const bin=path.join(home,'runtime','dml-1.24.4','onnxruntime','capi')
  await mkdir(other)
  await symlink(other,path.join(home,'runtime'),process.platform==='win32'?'junction':'dir')
  await assert.rejects(verifiedPaths(home),/Небезопасный путь/)
  await rm(path.join(home,'runtime'),{recursive:true})
  await mkdir(bin,{recursive:true})
  await writeFile(path.join(bin,'rogue.dll'),'untrusted')
  await assert.rejects(verifiedPaths(home),/Неизвестный модуль/)
})

// Match both function declarations and arrow functions. Require the actual
// doubling expression rather than accepting a mention of the function name.
function doublesInput(code) {
  const arrow=/\b(?:const|let|var)\s+twice\s*=\s*\(?(\w+)\)?\s*=>\s*\(?\s*(?:2\s*\*\s*\1|\1\s*\*\s*2|\1\s*\+\s*\1)\s*\)?\s*;?\s*$/m
  const declaration=/\bfunction\s+twice\s*\(\s*(\w+)\s*\)\s*\{\s*return\s+\(?\s*(?:2\s*\*\s*\1|\1\s*\*\s*2|\1\s*\+\s*\1)\s*\)?\s*;?\s*\}/
  return arrow.test(code) || declaration.test(code)
}

test('DirectML code check accepts both function forms and rejects unfinished or wrong output',()=>{
  assert.ok(doublesInput(' const twice = (n) => 2 * n;\n\nfunction using two-liners in JS:'))
  assert.ok(doublesInput('function twice(x) { return x * 2; }'))
  assert.ok(!doublesInput('Here is the twice function.\nfunction'))
  assert.ok(!doublesInput('const twice = (n) => 2 * x;'))
})

// Opt in with an already installed, verified profile. This test never downloads
// files or executes code returned by the model.
test('DirectML on Windows generates streamed text and code, then honours cancellation',
  {skip:!process.env.FREE_CODE_DIRECTML_TEST_HOME || process.platform!=='win32',timeout:600000},async t=>{
    const config={home:process.env.FREE_CODE_DIRECTML_TEST_HOME,temperature:0,maxTokens:32}
    t.after(stopDirectML)
    assert.deepEqual(await directMLStatus(config),{name:directMLModel.name,device:'gpu',context:4096})
    let streamed=''
    const result=await directMLChat({...config,maxTokens:8},prompt,token=>{streamed+=token})
    t.diagnostic('Phi-3 · '+result)
    assert.equal(result,streamed)
    assert.match(result,/Rome/i)
    const code=await directMLChat(config,[
      {role:'system',content:'Return only JavaScript code. No comments, no markdown and no explanation.'},
      {role:'user',content:'Implement function twice(x) that returns double the number x. Use one line.'}
    ])
    t.diagnostic('Phi-3 · '+code)
    assert.ok(doublesInput(code))
    const controller=new AbortController()
    await assert.rejects(directMLChat(config,prompt,()=>controller.abort(),controller.signal),{name:'AbortError'})
  })
