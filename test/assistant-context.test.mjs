import test from 'node:test'
import assert from 'node:assert/strict'
import { inflateSync } from 'node:zlib'
import { mkdir, mkdtemp, readFile, writeFile, rm, link } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { Assistant, context } from '../src/assistant.mjs'
import { openStore } from '../src/store.mjs'
import { catalog } from '../src/catalog.mjs'
import { collectProject } from '../src/project-context.mjs'
import { strategy } from '../src/reasoning.mjs'
import { settings } from '../src/settings.mjs'

async function fixture(t, generate=async()=> 'Ответ') {
  const temp=await mkdtemp(path.join(tmpdir(),'fc-context-'))
  const store=await openStore(temp,{model:{model:'local-test',context:4096},permissions:{write:'allow',media:'allow'}})
  t.after(async()=>{store.close();await rm(temp,{recursive:true,force:true})})
  const chat=store.chats()[0]
  const root=store.projects()[0].root
  const agent=new Assistant(store,catalog,generate)
  const run=async (text,approve=()=>true,options={})=>{
    const events=[]
    await agent.run({chat:chat.id,text,...options},event=>{
      events.push(event)
      if (event.type==='approval') agent.approvals.decide(event.id,approve(event))
    },AbortSignal.timeout(10000))
    return events
  }
  const put=async(name,value)=>{
    const dest=path.join(root,name)
    await mkdir(path.dirname(dest),{recursive:true})
    await writeFile(dest,value)
  }
  return {run,store,chat,put,root,ctx:context(store,chat,AbortSignal.timeout(10000))}
}

test('a follow-up about a site sees its actual code instead of embedded image payloads',async t=>{
  const {put,ctx,store}=await fixture(t)
  const image='data:image/jpeg;base64,'+Buffer.alloc(65000,167).toString('base64')
  const art='data:image/svg+xml;base64,'+'YWFh'.repeat(800)
  const source='<h1>Помол</h1>\n<img src="'+image+'" alt="Зёрна">\n<img src="'+art+'" alt="Мельница">\n'+
    '<script>\nfunction filterMenu() { return 7 }\n</script>'
  await put('index.html',source)
  for (const question of ['Объясни index.html','Покажи функцию filterMenu() в index.html']) {
    const result=await collectProject(ctx,store.config(),question,1000)
    assert.match(result.text,/Помол/)
    assert.match(result.text,/alt="Мельница"/)
    assert.match(result.text,/function filterMenu\(\)/)
    assert.doesNotMatch(result.text,/data:image|p6enp6en|YWFhYWFh/)
    assert.ok(result.text.length<=1000)
  }
})

test('project context ranks the requested source and respects file, ignore and size boundaries',async t=>{
  const {put,ctx,store,root}=await fixture(t)
  for(const name of ['.env','api-key.json','private-key.txt','nested/.env.local','credentials.json','.secret.md',
    'node_modules/tool/index.js','coverage/main.js','dist/bundle.js','generated/one.js','nested/ignored.js',
    'logs/log.txt','ignored-by-name.js','config/prod.local.json','project.keys.json','yarn.lock','nested/build/a.txt',
    'nested/forbidden.md','linked.md']) await put(name,'DO_NOT_SEND')
  await link(path.join(root,'linked.md'),path.join(root,'other.md'))
  await put('.gitignore','ignored-by-*.js\n/config/*.local.json\n**/*.keys.json\n')
  await put('nested/.gitignore','ignored.js\nforbidden.md\n')
  await put('app.js',Buffer.from([0,5,7,9]))
  await put('README.md','Project manual\napi_key = "DO_NOT_SEND"')
  await put('package.json','{"name":"free-code-fixture"}')
  await put('src/draw.js','export const draw=()=>37')
  await put('src/huge.ts','X'.repeat(270000))
  const snap=await collectProject(ctx,store.config(),'Как работает src/draw.js?')
  assert.equal(snap.files[0],'src/draw.js')
  assert.match(snap.text,/Project manual/)
  assert.match(snap.text,/free-code-fixture/)
  assert.match(snap.text,/draw=\(\)=>37/)
  assert.doesNotMatch(snap.text,/DO_NOT_SEND/)
  assert.ok(!snap.files.includes('src/huge.ts'))
  assert.ok(snap.text.length<=Math.floor(4096*.67))
  assert.ok((await collectProject(ctx,store.config(),'draw',420)).text.length<=420)
})

test('chat re-reads current source on every request but only stores a list of consulted paths',async t=>{
  const prompts=[]
  const {run,put,store,chat}=await fixture(t,async(_,messages)=>{prompts.push(JSON.stringify(messages));return 'Принято'})
  await put('src/main.py','print("FC-CONTEXT-1")')
  const events=await run('Объясни устройство этого проекта')
  assert.ok(events.some(e=>e.type==='context' && e.files.includes('src/main.py')))
  await put('src/main.py','print("FC-CONTEXT-2")')
  await run('Что теперь происходит в main.py?')
  assert.match(prompts[0],/FC-CONTEXT-1/)
  assert.match(prompts[1],/FC-CONTEXT-2/)
  assert.doesNotMatch(prompts[1],/FC-CONTEXT-1/)
  assert.doesNotMatch(JSON.stringify(store.messages(chat.id)),/FC-CONTEXT/)
  assert.deepEqual(store.messages(chat.id).at(-1).detail.sources,['src/main.py'])
})

test('context access checks allow, ask, refusal, revocation, disabled plugin and isolated chat',async t=>{
  const prompts=[]
  const {run,put,store}=await fixture(t,async(_,messages)=>{prompts.push(JSON.stringify(messages));return 'Ответ'})
  await put('guide.md','PROJECT_PRIVATE')
  store.configure({permissions:{read:'ask'}})
  assert.equal((await run('Как устроен проект?',e=>{assert.equal(e.call.tool,'project.context');return false})).filter(e=>e.type==='approval').length,1)
  await run('Назови ключевые компоненты',()=>{store.configure({permissions:{read:'deny'}});return true})
  await run('Скажи, что мы делаем')
  store.configure({permissions:{read:'allow'},mode:'chat'})
  await run('Опиши текущий проект')
  store.configure({mode:'agent',projectContext:false})
  await run('Опиши наш проект')
  store.configure({projectContext:true})
  store.set('installed',['code'])
  await run('Привет')
  assert.equal(prompts.length,6)
  assert.ok(prompts.every(s=>!s.includes('PROJECT_PRIVATE')))
  store.set('installed',['code','files'])
  store.configure({mode:'readonly',permissions:{read:'ask'}})
  await run('Расскажи о проекте')
  assert.match(prompts.at(-1),/PROJECT_PRIVATE/)
})

test('the exact malformed image call from Qwen is repaired before approval and cannot run twice',async t=>{
  const args={output:'cube.png',width:'128',height:'128',top:'0',bottom:'0',
    layers:'100 фигур {shape:cube|rect|triangle,x,y,w,h,color:"#RRGGBB"} в % от кадра, x/y — центр.'}
  const {run,root,store}=await fixture(t,async()=>JSON.stringify({tool:'image.draw',args}))
  store.set('installed',['image','files'])
  store.configure({permissions:{write:'ask'}})
  const events=await run('Мне нужна картинка для демонстрации', e=>{
    assert.equal(e.call.args.width,128)
    assert.equal(e.call.args.layers[0].shape,'cube')
    return true
  })
  assert.equal(events.filter(e=>e.type==='approval').length,1)
  assert.equal(events.filter(e=>e.message?.role==='tool').length,1)
  const png=await readFile(path.join(root,'cube.png'))
  assert.equal(png.readUInt32BE(16),128)
  assert.equal(png.readUInt32BE(20),128)
  const raw=inflateSync(png.subarray(41,41+png.readUInt32BE(33)))
  const rgb=(x,y)=>raw.subarray(y*513+x*4+1,y*513+x*4+4).toString('hex')
  assert.equal(rgb(2,2),'000000')
  assert.equal(new Set([rgb(64,40), rgb(48,76),rgb(80,76)]).size,3)
})

test('natural requests offer the missing plugin without installing it or requesting model setup',async t=>{
  const {run,store}=await fixture(t,async()=>assert.fail('automatic model call'))
  store.configure({model:{model:''}})
  const request='Сгенерируй изображение куба 128x128'
  const first=await run(request)
  assert.equal(first.at(-1).message.detail.plugin,'image')
  assert.ok(!store.get('installed').includes('image'))
  store.set('installed',['files','code','image'])
  const second=await run(request)
  assert.equal(second.at(-1).message.detail.tool,'image.draw')
  assert.equal(second.at(-1).message.detail.failed,false)
})

test('mode, access and effort are independent across old profiles and every combination',async t=>{
  const {store}=await fixture(t)
  const cfg=store.config()
  for (const field of ['taskMode','effort','projectContext']) delete cfg[field]
  store.set('settings',cfg)
  assert.equal(store.config().effort,'medium')
  assert.equal(store.config().taskMode,'normal')
  assert.equal(store.config().projectContext,true)
  for (const taskMode of ['normal','thoughtful','fix']) {
    store.configure({taskMode})
    for (const effort of ['low','medium','high','max']) {
      const current=store.configure({effort})
      assert.equal(current.taskMode,taskMode)
      assert.equal(current.mode,'agent')
      assert.equal(strategy(current).repairs,{low:1,medium:2,high:3,max:5}[effort])
    }
  }
  assert.equal(strategy(settings({effort:'max',steps:1})).repairs,1)
  assert.throws(()=>settings({taskMode:'high'}))
  assert.throws(()=>settings({effort:'agent'}))
})

test('install and continue resumes just the latest request even with two required plugins',async t=>{
  const {run,store,chat}=await fixture(t,async()=> '{}')
  store.set('installed',[])
  store.configure({taskMode:'fix'})
  const text='Создай приложение калькулятор'
  const first=(await run(text)).at(-1).message
  assert.equal(first.detail.plugin,'files')
  store.set('installed',['files'])
  const next=(await run(text,undefined,{resume:first.seq})).at(-1).message
  assert.equal(next.detail.plugin,'code')
  store.set('installed',['files','code'])
  const events=await run(text,undefined,{resume:next.seq})
  assert.ok(events.some(e=>e.message?.detail.tool==='files.create'))
  assert.equal(store.messages(chat.id).filter(m=>m.role==='user').length,1)
  const stale=await run(text,undefined,{resume:next.seq})
  assert.equal(stale.at(-1).message.role,'error')
  assert.equal(stale.filter(e=>e.type==='approval').length,0)
})

test('plain chat ignores old plugin prefixes and never interprets typed manual commands',async t=>{
  const {run,store,root}=await fixture(t,async()=>assert.fail('should run without a model'))
  store.set('installed',['files','code','image'])
  const send=text=>run(text,undefined,{plain:true})
  assert.equal((await send('/image')).at(-1).message.role,'error')
  assert.equal((await send('/image Нарисуй куб в cube.png')).at(-1).message.detail.tool,'image.draw')
  await send('/run files.create {"path":"no.txt","content":"no"}')
  await assert.rejects(readFile(path.join(root,'no.txt')),{code:'ENOENT'})
})

test('thoughtful planning and high effort review are private and cannot dispatch extra tools',async t=>{
  const prompts=[]
  const {run,store,root}=await fixture(t,async(_,messages)=>{
    prompts.push(messages)
    return ['Checklist','Draft','{"revision":"Improved"}','{"tool":"files.create","args":{"path":"forbidden.txt","content":"bad"}}'][prompts.length-1]
  })
  store.configure({taskMode:'thoughtful',effort:'high'})
  const events=await run('Расскажи что такое функция')
  assert.equal(prompts.length,4)
  assert.match(prompts[1].at(-1).content,/Checklist/)
  assert.equal(events.at(-1).message.content,'Improved')
  assert.equal(events.filter(e=>e.type==='message').length,2)
  await assert.rejects(readFile(path.join(root,'forbidden.txt')),{code:'ENOENT'})
})

test('natural app creation uses project context and never overwrites an existing entry point',async t=>{
  const prompts=[]
  const {run,store,root,put}=await fixture(t,async(_,messages)=>{
    prompts.push(messages)
    return '<!doctype html><title>Приложение</title><button>OK</button>'
  })
  await put('README.md','STYLE_GUIDE_EXAMPLE')
  await run('Сделай приложение калькулятор')
  assert.match(prompts[0].at(-1).content,/STYLE_GUIDE_EXAMPLE/)
  const entry=path.join(root,'index.html')
  assert.match(await readFile(entry,'utf8'),/Приложение/)
  await put('index.html','existing-file')
  await run('Создай приложение таймер')
  assert.equal(await readFile(entry,'utf8'),'existing-file')
  assert.equal(store.messages(store.chats()[0].id).at(-1).detail.failed,true)
})

test('starter model can answer from source without a tool schema or a stale chat answer',async t=>{
  const prompts=[]
  const {run,store,put}=await fixture(t,async(_,messages)=>{prompts.push(messages);return 'OK'})
  store.configure({model:{model:'qwen2.5-coder-0.5b-instruct-q4_k_m'}})
  await put('src/example.py','PROJECT_CODENAME = "SATURN-4832"')
  const request='В файле src/example.py чему равна переменная PROJECT_CODENAME? Ответь только значением.'
  await run(request)
  assert.doesNotMatch(prompts[0][0].content,/tool\.name|files\.create|help"/)
  assert.match(prompts[0].at(-1).content,/SATURN-4832/)
  assert.ok(prompts[0].at(-1).content.endsWith(request))
  await run('Создай приложение калькулятор')
  assert.doesNotMatch(prompts[1].at(-1).content,/SATURN-4832/)
})

test('an automatic edit cannot survive switching off fix mode or project access during approval',async t=>{
  const {store,ctx,put,root}=await fixture(t)
  await put('src/main.js','return 10')
  const agent=new Assistant(store,catalog)
  for (const patch of [{taskMode:'normal'},{projectContext:false},{permissions:{read:'deny'}},null]) {
    store.configure({taskMode:'fix',projectContext:true,permissions:{read:'allow',write:'ask'}})
    store.set('installed',['files','code'])
    const call={tool:'code.edit',args:{path:'src/main.js',before:'return 10',after:'return 20'}}
    await assert.rejects(agent.execute(call,ctx,event=>{
      if(event.type==='approval') {
        if (patch) store.configure(patch)
        else store.set('installed',['code'])
        agent.approvals.decide(event.id,true)
      }
    },undefined,true),error=>error.blocked)
    assert.equal(await readFile(path.join(root,'src/main.js'),'utf8'),'return 10')
  }
})

test('an unavailable auxiliary generation is reported without losing the main reply',async t=>{
  const {store,run}=await fixture(t,async(_,messages)=>{
    if(messages[0].content.startsWith('You are Free Code')) return 'Main answer'
    throw Error('engine unavailable')
  })
  store.configure({taskMode:'thoughtful',effort:'high'})
  const reply=(await run('Как работает программа?')).at(-1).message
  assert.equal(reply.content,'Main answer')
  assert.deepEqual(reply.detail.skippedStages,['Планирование пропущено','Проверка ответа пропущена'])
})
