import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { modelSettings } from '../src/settings.mjs'
import { withLocalRuntime } from '../src/models/index.mjs'
import { taskRole, profileFor, scenePrompt } from '../src/models/router.mjs'
import { shortcut } from '../src/shortcuts.mjs'

const config={mode:'chat',responseLanguage:'en',model:{model:'general'},routing:{
  code:{model:'developer'},analysis:{model:'analyst'},vision:{model:'visual',vision:true}
}}
async function fixture(t,generate,registry=catalog) {
  const home=await mkdtemp(path.join(tmpdir(),'fc-task-route-'))
  const store=await openStore(home,config)
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true})})
  const chat=store.chats()[0].id
  const agent=new Assistant(store,registry,generate)
  const run=async(text,extra={},send=()=>{})=>{
    await agent.run({text,chat,...extra},send,new AbortController().signal)
    return store.messages(chat).at(-1)
  }
  return {store,agent,chat,run,root:store.projects()[0].root}
}

test('routes intent, follow-ups, screenshots and game repairs without changing permissions',()=>{
  const examples=[
    ['Напиши функцию для анализа продаж на Python','code'],
    ['Объясни что делает функция на Python','analysis'],
    ['Проанализируй код проекта','analysis'],
    ['Спланируй разработку приложения','analysis'],
    ['Распиши пошаговый план реализации функции','analysis'],
    ['Draft an implementation plan for this Python class','analysis'],
    ['Напиши планировщик задач на Python','code'],
    ['Review the staged changes','analysis'],
    ['Build a web app','code'],['Напиши скрипт для Roblox Studio','code'],
    ['Расскажи шутку','default'],['Спасибо','default']
  ]
  for (const [text,role] of examples) assert.equal(taskRole({text}),role,text)
  assert.equal(taskRole({text:'Опиши это',attachments:['photo.PNG']}),'vision')
  assert.equal(taskRole({text:'проверь игру',fixing:true}),'code')
  assert.equal(taskRole({text:'Теперь доработай это',previous:[{role:'assistant',detail:{route:{role:'code'}}}]}),'code')
  assert.equal(profileFor({...config,routing:{...config.routing,enabled:false}},'vision'),config.model)
  const custom={...config,routing:{enabled:true,analysis:config.routing.vision}}
  assert.equal(profileFor(custom,'vision'),config.routing.vision)
})

test('the chosen model and real runtime appear in the stream and persist in the correct chat',async t=>{
  const events=[],calls=[]
  const {run,store,root}=await fixture(t,async(model,messages,onToken,signal,report)=>{
    calls.push(model.model)
    if (model.model==='visual') assert.ok(messages.at(-1).images[0])
    report({device:'gpu',gpuName:'Test GPU',offloadedLayers:14,totalLayers:28})
    onToken('done')
    return 'done'
  })
  const code=await run('Write a Python function',{},event=>events.push(event))
  assert.equal(code.detail.route.role,'code')
  assert.equal(code.detail.route.model,'developer')
  assert.equal(code.detail.route.device,'gpu')
  assert.ok(events.some(e=>e.type==='route' && e.route.offloadedLayers===14))
  await run('Continue')
  await run('Explain the reasoning')
  await writeFile(path.join(root,'photo.png'),'image bytes')
  await run('Identify this', {attachments:['photo.png']})
  await run('Hello')
  store.configure({routing:{enabled:false}})
  const single=await run('Write a Python function')
  assert.deepEqual(calls,['developer','developer','analyst','visual','general','general'])
  assert.equal(single.detail.route.role,'default')
  assert.equal(store.config().model.model,'general')
})

test('a visual coding request sends the screenshot only to vision, then the observations to the coder',async t=>{
  const calls=[]
  const {run,root,store}=await fixture(t,async(model,messages)=>{
    calls.push(model.model)
    if (model.model==='visual') {
      assert.equal(messages.length,2)
      assert.match(messages[0].content,/visual/i)
      assert.equal(messages.at(-1).images.length,1)
      assert.doesNotMatch(messages.at(-1).content,/private attachment/)
      return 'Blue button in the header.'
    }
    assert.ok(messages.every(m=>!m.images))
    assert.match(messages.at(-1).content,/Blue button/)
    assert.match(messages.at(-1).content,/private attachment/)
    assert.match(messages.at(-1).content,/Write HTML/)
    return '<button>Menu</button>'
  })
  await writeFile(path.join(root,'shot.png'),'test image')
  await writeFile(path.join(root,'notes.txt'),'private attachment')
  const out=await run('Write HTML matching this screenshot',{attachments:['shot.png','notes.txt']})
  assert.deepEqual(calls,['visual','developer'])
  assert.equal(out.detail.route.role,'code')
  assert.equal(out.content,'<button>Menu</button>')
  assert.doesNotMatch(JSON.stringify(store.messages(out.chat)),/Blue button/)
})

test('a visual helper briefs the local main coder without a code override or an implicit cloud handoff',async t=>{
  const calls=[]
  const {run,root,store}=await fixture(t,async(model,messages)=>{
    calls.push(model.model)
    if (model.model==='visual') {
      assert.equal(messages.at(-1).images.length,1)
      return 'Blue button in header.'
    }
    assert.equal(model.model,'general')
    assert.ok(messages.every(m=>!m.images))
    assert.match(messages.at(-1).content,/Blue button/)
    return 'done'
  })
  await writeFile(path.join(root,'shot.png'),'test image')
  store.configure({routing:{code:null}})
  const task=()=>run('Write CSS matching this screenshot',{attachments:['shot.png']})
  const out=await task()
  assert.equal(out.detail.route.role,'code')
  assert.deepEqual(calls,['visual','general'])
  store.configure({model:{provider:'remote',model:'cloud',profileId:'a2234774-76f7-4bfc-aea8-6bd51b0b0ef5'}})
  assert.equal((await task()).detail.route.role,'vision')
  assert.deepEqual(calls,['visual','general','visual'])
})

test('visual observations never run as tools and a failed handoff keeps the real image',async t=>{
  const calls=[]
  const {run,root}=await fixture(t,async(model,messages)=>{
    calls.push(model.model)
    assert.ok(messages.at(-1).images?.length)
    return calls.length===1?'{"tool":"files.create","args":{"path":"bad.txt","content":"bad"}}':'answer with original image'
  })
  await writeFile(path.join(root,'shot.png'),'test image')
  const out=await run('Write Python code based on this image',{attachments:['shot.png']})
  assert.deepEqual(calls,['visual','visual'])
  assert.equal(out.detail.route.role,'vision')
  assert.equal(out.content,'answer with original image')
  await assert.rejects(readFile(path.join(root,'bad.txt')),{code:'ENOENT'})
})

test('a visual coding profile can read an attachment when no other model can',async t=>{
  const calls=[]
  const {run,store,root}=await fixture(t,async(model,messages)=>{
    calls.push(model.model)
    assert.ok(messages.at(-1).images?.length)
    return 'done'
  })
  store.configure({routing:{vision:null,code:{model:'coder-vision',vision:true}}})
  await writeFile(path.join(root,'sample.png'),'pixels')
  const out=await run('Write CSS matching this screenshot',{attachments:['sample.png']})
  assert.deepEqual(calls,['coder-vision'])
  assert.equal(out.detail.route.role,'code')
})

test('vision engine failure does not resubmit the same image with history',async t=>{
  let calls=0
  const {run,root}=await fixture(t,async()=>{calls++;throw Error('Image decoder failed')})
  await writeFile(path.join(root,'photo.png'),'pixels')
  const out=await run('Write a Python script',{attachments:['photo.png']})
  assert.equal(calls,1)
  assert.equal(out.role,'error')
  assert.equal(out.content,'Image decoder failed')
})

test('repair cannot edit without the requested screenshot or after read access was revoked',async t=>{
  for (const reason of ['missing','empty','revoked']) {
    const calls=[]
    const {store,run,root}=await fixture(t,async model=>{
      calls.push(model.model)
      if (reason==='revoked') store.configure({permissions:{read:'deny'}})
      return reason==='empty'?'':'Missing button at the top.'
    })
    store.set('installed',['files','code'])
    store.configure({mode:'agent',taskMode:'fix',permissions:{read:'allow',write:'allow'},
      ...(reason==='missing'?{routing:{vision:null}}:{})})
    await writeFile(path.join(root,'page.png'),'pixels')
    const out=await run('Fix this app using the screenshot',{attachments:['page.png']})
    assert.equal(out.role,'error',reason)
    assert.deepEqual(calls,reason==='missing'?[]:['visual'])
    assert.ok(!store.messages(out.chat).some(m=>m.role==='tool'))
  }
})

test('one-word photo identification separates visual evidence from the constrained answer',async t=>{
  const calls=[]
  const {run,root,store}=await fixture(t,async(model,messages)=>{
    calls.push({name:model.model,messages})
    return model.model==='visual'?'На фотографии мост через реку.':'Мост'
  })
  await writeFile(path.join(root,'photo.png'),'picture')
  store.configure({responseLanguage:'ru',mode:'agent',permissions:{read:'allow'}})
  const out=await run('Какое сооружение на фотографии? Ответь одним словом.',{attachments:['photo.png']})
  assert.deepEqual(calls.map(c=>c.name),['visual','analyst'])
  assert.equal(calls[0].messages.at(-1).images.length,1)
  assert.match(calls[0].messages.at(-1).content,/Какое сооружение на фотографии/)
  assert.doesNotMatch(calls[0].messages.at(-1).content,/одним словом/i)
  assert.ok(calls[1].messages.every(m=>!m.images))
  assert.match(calls[1].messages.at(-1).content,/мост через реку/)
  assert.match(calls[1].messages.at(-1).content,/одним словом/)
  assert.equal(out.content,'Мост')
  assert.doesNotMatch(JSON.stringify(store.messages(out.chat)),/мост через реку/)
})

test('one word inside an edit does not displace the coding model, and a visual question keeps its focus',async t=>{
  const calls=[]
  const {run,root,store}=await fixture(t,async(model,messages)=>{
    calls.push([model.model,messages.at(-1).content])
    return 'The bottom-right button is red.'
  })
  await writeFile(path.join(root,'shot.png'),'test')
  await run('Добавь одно слово в заголовок index.html по скриншоту',{attachments:['shot.png']})
  assert.deepEqual(calls.map(c=>c[0]),['visual','developer'])
  const id=store.createChat(store.projects()[0].id).id
  await run('Какого цвета кнопка справа внизу? Ответь одним словом.',{chat:id,attachments:['shot.png']})
  assert.match(calls[2][1],/кнопка справа внизу/)
  assert.doesNotMatch(calls[2][1],/одним словом/)
})

test('OCR, ordinary questions and disabled routing keep direct vision',async t=>{
  const calls=[]
  const {run,root,store}=await fixture(t,async(model,messages)=>{
    calls.push(model.model)
    assert.ok(messages.at(-1).images?.length)
    return 'test'
  })
  await writeFile(path.join(root,'photo.png'),'picture')
  for (const text of ['Прочитай надпись. Ответь одним словом.','What text is on the sign? One word.','Describe this image.']) {
    await run(text,{attachments:['photo.png']})
  }
  store.configure({routing:{enabled:false},model:{model:'general',vision:true}})
  await run('What animal is this? One word.',{attachments:['photo.png']})
  assert.deepEqual(calls,['visual','visual','visual','general'])
})

test('a thoughtful coding task plans and reviews on the analysis model, then keeps the code assignment',async t=>{
  const calls=[]
  const {run,store}=await fixture(t,async(model,messages)=>{
    calls.push(model.model)
    const prompt=messages[0].content
    return prompt.startsWith('Write a concise checklist')?'verify output':prompt.startsWith('Review the draft')?'KEEP':'def double(x): return 2*x'
  })
  store.configure({taskMode:'thoughtful'})
  const result=await run('Write Python code')
  assert.deepEqual(calls,['analyst','developer','analyst'])
  assert.equal(result.detail.route.model,'developer')
  assert.match(result.content,/def double/)
})

test('a short model context cannot silently discard the end of the user task, including after a long tool result',async t=>{
  const calls=[]
  const {store,run,root}=await fixture(t,async(model,messages)=>{
    calls.push(messages.at(-1).content)
    if (calls.length===1) return JSON.stringify({tool:'files.read',args:{path:'log.txt'}})
    return 'done'
  })
  await writeFile(path.join(root,'log.txt'),'large data '.repeat(1300))
  store.configure({model:{model:'general',context:2048},routing:{enabled:false},mode:'agent',
    permissions:{read:'allow'},projectContext:false})
  const prompt='Inspect the log file '+'log entry '.repeat(80)+'Do not modify any files.'
  assert.equal((await run(prompt)).content,'done')
  assert.equal(calls.length,2)
  assert.ok(calls[1].includes(prompt))
  const rejected=await run('Inspect the project '+'x'.repeat(13000)+'Only describe what you would change.')
  assert.equal(rejected.role,'error')
  assert.match(rejected.content,/контекст модели/)
  assert.equal(calls.length,2)
})

test('code creation extracts a single fenced program without writing surrounding prose or stripping examples from text files',async t=>{
  const block=['```python','def twice(x):','    return x * 2','```'].join('\n')
  const answer='Here is the function.\n\n'+block+'\n\nThis doubles the argument.'
  const {store,run,root}=await fixture(t,async()=>answer)
  store.configure({mode:'agent',permissions:{write:'allow'},projectContext:false})
  await run('Create a Python helper',{create:{path:'twice.py'}})
  assert.equal((await readFile(path.join(root,'twice.py'),'utf8')).trim(),'def twice(x):\n    return x * 2')
  await run('Explain the helper in Markdown',{create:{path:'instructions.md'}})
  assert.equal(await readFile(path.join(root,'instructions.md'),'utf8'),answer)
})

test('a missing specialist retries only before the first token and never bypasses strict GPU',async t=>{
  let started=false
  const calls=[]
  const {store,run}=await fixture(t,async(model,messages,onToken)=>{
    calls.push(model.model)
    if (model.model==='general') return 'base response'
    if (started) onToken('partial')
    throw Object.assign(Error('unavailable'),{modelUnavailable:true})
  })
  const fallback=await run('Write code')
  assert.equal(fallback.detail.route.role,'fallback')
  assert.equal(fallback.content,'base response')
  started=true
  assert.equal((await run('Write code')).role,'error')
  started=false
  store.configure({routing:{code:{model:'strict',device:'gpu'}}})
  assert.equal((await run('Write code')).role,'error')
  assert.deepEqual(calls,['developer','general','developer','strict'])
})

test('fallback refuses truncated user instructions and non-availability errors',async t=>{
  const calls=[]
  let missing=true
  const {store,run}=await fixture(t,async model=>{
    calls.push(model.model)
    throw Object.assign(Error('bad response'),{modelUnavailable:missing})
  })
  store.configure({model:{context:1024},routing:{code:{model:'developer',context:16384}}})
  const long=await run('Write code '+'context '.repeat(960)+'Preserve the final user instruction.')
  assert.equal(long.role,'error')
  assert.match(long.content,/контекст резервной/)
  missing=false
  assert.equal((await run('Write Python code')).content,'bad response')
  assert.deepEqual(calls,['developer','developer'])
})

test('manual image calls reject stale CPU settings, and WebUI never inherits the prior native GPU label',async t=>{
  let count=0
  const image={id:'image',name:'image',tools:[{name:'image.generate',permissions:['imageApi','write'],
    description:'image',run:async()=>{count++;return {output:'generated.png'}}}]}
  const {store,run}=await fixture(t,()=>assert.fail('manual call sent to model'),[image])
  store.installPlugin('image',{sdEngine:'native'},{backend:'native',quality:'fast',engine:'cpu',device:'cpu',requestedDevice:'cpu'})
  store.configure({mode:'agent',paths:{imageDevice:'gpu',imageQuality:'photo'},permissions:{imageApi:'allow',write:'allow'}})
  const action={tool:'image.generate',args:{output:'generated.png',prompt:'red fox'}}
  const stale=await run('manual',{action})
  assert.equal(stale.detail.failed,true)
  assert.equal(count,0)
  store.configure({paths:{sdEngine:'webui'}})
  const fresh=await run('manual',{action})
  assert.equal(count,1)
  assert.equal(fresh.detail.route.model,'Stable Diffusion WebUI')
  assert.equal(fresh.detail.route.device,undefined)
})

test('late GPU failure offers the CPU package only for Auto and retries only the render for manual actions',async t=>{
  const image={id:'image',name:'image',instructions:'Create a PNG file.',tools:[{
    name:'image.generate',permissions:['imageApi','write'],description:'image',
    run:async()=>{throw Object.assign(Error('Missing photo model'),{imageCpuRequired:true})}
  }]}
  const {store,run}=await fixture(t,()=>assert.fail('an English prompt needs no translation'),[...catalog.filter(p=>p.id!=='image'),image])
  const paths={sdEngine:'native',imageQuality:'photo',imageDevice:'auto'}
  const gpu={backend:'native',quality:'photo',engine:'directml',device:'gpu',requestedDevice:'auto'}
  store.installPlugin('image',paths,gpu)
  store.configure({mode:'agent',permissions:{imageApi:'allow',write:'allow'}})
  const offer=await run('Generate a realistic photo of a glass house')
  assert.equal(offer.detail.cpuFallback,true)
  assert.equal(offer.detail.install,true)
  assert.equal(offer.detail.plugin,'image')
  const args={output:'demo.png',prompt:'winter fox',steps:20,seed:42}
  const action={tool:'image.generate',args:{...args,unknown:'ignored'}}
  const retry=await run('manual',{action})
  assert.deepEqual(retry.detail.retryImage,args)
  assert.equal(retry.detail.install,undefined)
  store.installPlugin('image',{...paths,imageDevice:'gpu'},{...gpu,requestedDevice:'gpu'})
  const forced=await run('manual',{action})
  assert.equal(forced.detail.failed,true)
  assert.equal(forced.detail.retryImage,undefined)
  assert.equal(forced.detail.cpuFallback,undefined)
})

test('image generation uses only the approved scene and records the renderer including real device fallback',async t=>{
  let args
  const plugin={id:'image',name:'image',instructions:'Create a PNG file.',tools:[{name:'image.generate',permissions:['imageApi','write'],
    description:'image',run:async input=>{args=input;return {model:'photo',device:'cpu',imagePath:'out.png'}}}]}
  const {store,run}=await fixture(t,async(model,messages)=>{
    assert.equal(model.model,'analyst')
    assert.doesNotMatch(JSON.stringify(messages),/private-project-data/)
    return 'A red fox on snow'
  },[...catalog.filter(p=>p.id!=='image'),plugin])
  store.installPlugin('image',{sdEngine:'native'},{backend:'native',quality:'fast',engine:'directml',device:'gpu'})
  store.configure({mode:'agent',instructions:'private-project-data',permissions:{imageApi:'allow',write:'allow'}})
  const result=await run('Сгенерируй фото рыжей лисы на снегу')
  assert.ok(args,JSON.stringify(result))
  assert.equal(args.prompt,'A red fox on snow')
  assert.equal(result.detail.route.model,'photo')
  assert.equal(result.detail.route.device,'cpu')
  assert.match(result.detail.args,/рыжей лисы/)
  const model=modelSettings({model:'translator'})
  const signal=new AbortController().signal
  for (const bad of ['{"tool":"terminal.run"}','<think>...','Sorry, what?', 'кот']) {
    assert.equal(await scenePrompt('Лиса',model,async()=>bad,signal),'Лиса')
  }
  assert.equal(await scenePrompt('fox',model,()=>assert.fail('English scene was rewritten'),signal),'fox')
})

test('an aborted or queued model switch cannot unload a response in progress',async()=>{
  let finish
  const held=new Promise(resolve=>{finish=resolve})
  const log=[]
  const first=withLocalRuntime(null,async()=>{log.push('start');await held;log.push('end')})
  const controller=new AbortController()
  const second=withLocalRuntime(controller.signal,()=>log.push('cancelled'))
  const third=withLocalRuntime(null,()=>log.push('next'))
  controller.abort()
  await assert.rejects(second,{name:'AbortError'})
  assert.deepEqual(log,['start'])
  finish()
  await Promise.all([first,third])
  assert.deepEqual(log,['start','end','next'])
})

test('natural photo requests preserve visual qualifiers and never turn code instructions into a render',()=>{
  const scene=shortcut('Сгенерируй реалистичное фото лисы в снегу')
  assert.equal(scene.tool,'image.generate')
  assert.match(scene.args.prompt,/реалистичное.*лисы в снегу/)
  assert.equal(shortcut('Создай чёрно-белый портрет космонавта').tool,'image.generate')
  assert.equal(shortcut('Generate a realistic photo of a glass house').args.prompt,'realistic glass house')
  assert.equal(shortcut('Сгенерируй фото лисы и отправь его'),null)
  assert.equal(shortcut('Создай сайт для генерации фото'),null)
  assert.equal(shortcut('Create a photo editor in Python'),null)
})

test('ordinary mouse phrases preserve the exact window and action, including negative screen positions',()=>{
  assert.deepEqual(shortcut('Кликни правой кнопкой мыши в точке 32, 50 в окне «Проводник».'),
    {tool:'desktop.click',args:{title:'Проводник',x:32,y:50,button:'right'}})
  assert.deepEqual(shortcut('Double-click at -30, 70 in window "Editor"'),
    {tool:'desktop.click',args:{title:'Editor',x:-30,y:70,count:2}})
  assert.deepEqual(shortcut('Перетащи мышью из точки 30, 40 в точку 120, 80 в окне «Игра»'),
    {tool:'desktop.drag',args:{title:'Игра',x:30,y:40,toX:120,toY:80}})
  assert.deepEqual(shortcut('Scroll up 5 steps at 320, -80 in window "Editor"'),
    {tool:'desktop.scroll',args:{title:'Editor',x:320,y:-80,steps:5}})
  assert.deepEqual(shortcut('Прокрути вниз на 3 деления в точке 600, 450 в окне «Документ»'),
    {tool:'desktop.scroll',args:{title:'Документ',x:600,y:450,steps:-3}})
  assert.deepEqual(shortcut('Сохрани снимок экрана в экран.png'),
    {tool:'desktop.screenshot',args:{output:'экран.png'}})
  assert.match(shortcut('Take a screenshot').args.output,/^screen-[0-9a-f]{8}\.png$/)
  for (const ambiguous of ['Не делай снимок экрана','Сделай скриншот и отправь его',
    'Right click at 500, 300','Кликни в 20,30 в окне «»','Drag from 3, 5 to 9, 8 in window "N" and press Enter',
    'Перетащи из 10,20 в 50,60','Scroll down 21 steps at 42,15 in window "Window"',
    'Сохрани снимок экрана в ../пример.png','Прокрути вниз на 3 деления в окне «Игра»']) {
    assert.equal(shortcut(ambiguous),null,ambiguous)
  }
})

test('direct pointer shortcuts demand an explicit window title and still use normal approval',async t=>{
  const phrase='Перемести курсор в точку 300, 240 в окне «Блокнот»'
  assert.deepEqual(shortcut(phrase),{tool:'desktop.move',args:{title:'Блокнот',x:300,y:240}})
  assert.deepEqual(shortcut('Click at -12, 104 in window "Editor"'),{tool:'desktop.click',args:{title:'Editor',x:-12,y:104}})
  assert.equal(shortcut('Не нажимай мышью в 300,240 в окне «Блокнот»'),null)
  assert.equal(shortcut('Кликни в 30, 40'),null)
  assert.equal(shortcut('Покажи открытые окна').tool,'desktop.windows')
  const {agent,store,run}=await fixture(t,async()=>assert.fail('Mouse command reached a model'))
  store.configure({mode:'agent'})
  assert.equal((await run(phrase)).detail.install,true)
  store.set('installed',['desktop'])
  let asked=false
  const result=await run(phrase,{},event=>{
    if (event.type==='approval') {
      asked=true
      agent.approvals.decide(event.id,false)
    }
  })
  assert.ok(asked)
  assert.equal(result.detail.blocked,true)
  assert.equal(agent.active.size,0)
})
