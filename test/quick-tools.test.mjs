import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { shortcut } from '../src/shortcuts.mjs'
import { selectSkills, missingPlugin } from '../src/skills.mjs'

test('named QA and symbol commands are single actions independent of the model',()=>{
  for (const [q,tool,args] of [
    ['Найди символ calculate','navigator.find',{query:'calculate'}],
    ['Find symbol calculate','navigator.find',{query:'calculate'}],
    ['Покажи структуру файла «исходники/мой код.ts»','navigator.outline',{path:'исходники/мой код.ts'}],
    ['Show outline src/math.js','navigator.outline',{path:'src/math.js'}],
    ['Проверь код index.html','quality.check',{path:'index.html'}],
    ['Проверь синтаксис файла js/app.js','quality.check',{path:'js/app.js'}],
    ['Check code index.html','quality.check',{path:'index.html'}],
    ['Проверь вёрстку index.html','layout.check',{path:'index.html'}],
    ['Check layout index.html','layout.check',{path:'index.html'}]
  ]){
    const planned=shortcut(q)
    assert.deepEqual(planned,{tool,args},q)
    const id=tool.split('.')[0]
    assert.equal(selectSkills(catalog,q)[0].id,id,q)
    assert.equal(missingPlugin(catalog,[],q,'',planned)?.id,id,q)
  }
  for(const q of ['Проверь вёрстку ../file.html','Проверь код https://example.com','Найди символ foo и запусти тест',
    'Проверь вёрстку index.html и отправь в сеть','Проверь вёрстку site.jsx','Что значит проверь вёрстку index.html?']){
    assert.equal(shortcut(q),null,q)
  }
})

test('one-click installation, read-only action, explicit denial and no code evaluation',async t=>{
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-short-'))
  const store=await openStore(home,{model:{model:'tiny 0.5B'}})
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true})})
  const chat=store.chats()[0].id
  const root=store.projects()[0].root
  await writeFile(path.join(root,'index.html'),'<html><script>throw new Error("never execute")</script><a href="#">More</a></html>')
  await writeFile(path.join(root,'a.js'),'function calculate() { return 4 }\ncalculate()')
  let generations=0
  const agent=new Assistant(store,catalog,async()=>{generations++;return 'wrong'})
  const run=async(text,options={})=>{
    await agent.run({chat,plain:true,text,...options},e=>{
      if(e.type==='approval') agent.approvals.decide(e.id,false)
    },AbortSignal.timeout(6000))
    return store.messages(chat).at(-1)
  }
  const task='Проверь код index.html'
  const note=await run(task)
  assert.equal(note.detail.plugin,'quality')
  store.set('installed',['files','code','quality','navigator','layout'])
  const result=await run(task,{resume:note.seq})
  assert.equal(result.detail.tool,'quality.check')
  assert.ok(JSON.parse(result.content).warnings.some(w=>w.code==='placeholder-link'))
  assert.equal(store.messages(chat).filter(m=>m.role==='user').length,1)
  store.configure({mode:'readonly'})
  const found=await run('Найди символ calculate')
  assert.equal(found.detail.tool,'navigator.find',found.content)
  assert.equal(JSON.parse(found.content).matches[0].path,'a.js')
  assert.equal((await run('Покажи структуру файла a.js')).detail.tool,'navigator.outline')
  store.configure({mode:'agent',permissions:{read:'deny'}})
  assert.equal((await run(task)).detail.blocked,true)
  store.configure({permissions:{read:'allow',browser:'deny'}})
  assert.equal((await run('Проверь вёрстку index.html')).detail.blocked,true)
  assert.equal(generations,0)
})
