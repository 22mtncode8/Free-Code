import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'

test('project model and interrupted task survive reopening the database',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'fc-task-'))
  let store=await openStore(dir,{model:{model:'main'},routing:{enabled:true,code:{model:'coder'}}})
  t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true})})
  const {id,project}=store.chats()[0]
  store.set('pin:'+project,store.config().routing.code)
  const request=store.add(id,'user','Объясни функцию')
  store.taskStage(id,request.seq,'Ответ')
  store.add(id,'tool','Готово',{tool:'code.edit',path:'app.js'})
  store.close()
  store=await openStore(dir)
  assert.deepEqual(store.unfinished(id).files,['app.js'])
  assert.equal(store.unfinished(id).step,'code.edit')
  assert.equal(store.projectConfig(project).model.model,'coder')
  assert.equal(store.config().model.model,'main')
  const agent=new Assistant(store,catalog,async model=>'Ответ '+model.model)
  await agent.run({chat:id,text:'Объясни функцию'},()=>{},AbortSignal.timeout(5000))
  assert.equal(store.unfinished(id),null)
  const last=store.messages(id).at(-1)
  assert.equal(last.content,'Ответ coder')
  assert.equal(last.detail.route.pinned,true)
  store.configure({routing:{code:null}})
  assert.throws(()=>store.projectConfig(project),/Закреплённая/)
})
