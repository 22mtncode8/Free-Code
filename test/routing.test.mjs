import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer } from 'node:http'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { catalog } from '../src/catalog.mjs'
import { available, customSkill, makePrompt, missingPlugin, selectSkills } from '../src/skills.mjs'
import { creationRequest, shortcut } from '../src/shortcuts.mjs'
import { settings } from '../src/settings.mjs'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { strings } from '../public/strings.mjs'

const basic = catalog.filter(p => ['files','code'].includes(p.id))
const picks = task => selectSkills(catalog,task).map(p=>p.id)
function checkCall(text,tool,args) {
  const match=shortcut(text)
  assert.equal(match?.tool,tool,text)
  const spec=catalog.flatMap(p=>p.tools).find(t=>t.name===tool)
  assert.ok(spec,tool)
  for(const name of Object.keys(match.args)) assert.ok(Object.hasOwn(spec.args,name),tool+'.'+name)
  for (const [k,v] of Object.entries(args)) assert.deepEqual(match.args[k],v,text+' / '+k)
  return match.args
}

test('plain requests prioritize the right installed tools, including combined and personal skills',()=>{
  const examples = {
    'Сделай сайт-портфолио с галереей':'code',
    'Проверь сайт в браузере':'web',
    'Посмотри, какие окна открыты на моём рабочем столе':'desktop',
    'Запусти тесты проекта':'terminal',
    'Review my staged Git changes':'review',
    'Напиши скрипт на Luau для Roblox Studio':'roblox',
    'Создай компонент прыжка на C# в Unity':'unity',
    'Смонтируй ролик с озвучкой и звуковым эффектом':'video',
    'Сгенерируй изображение: кот':'image',
    'Озвучь фразу про анимацию и видео':'speech',
    'Animate a bouncing ball':'animation',
    'Create a sound effect for a notification':'sound',
    'List the files in the project':'files',
    'Write a small HTML landing page':'code'
  }
  for(const [text,plugin] of Object.entries(examples)) assert.equal(picks(text)[0],plugin,text)
  assert.deepEqual(new Set(picks('Смонтируй ролик с озвучкой и звуковым эффектом')),new Set(['video','speech','sound']))
  assert.deepEqual(picks('Hello, how are you today?'),[])
  assert.deepEqual(picks('Can this contest be fun?'),[])
  assert.deepEqual(selectSkills(basic,'Смонтируй ролик').map(p=>p.id),[])
  const custom=customSkill({id:'trim-podcast',name:'Монтаж подкаста',description:'Очистка голосового подкаста',instructions:'Use video.remix and sound.effect.'},catalog)
  assert.equal(selectSkills([...catalog,custom],'Сделай монтаж подкаста')[0].id,custom.id)
  assert.equal(selectSkills([...catalog,custom],'/trim-podcast hello')[0].id,custom.id)
})

test('localized terms match plugin IDs across all other built-in languages',()=>{
  const examples = [
    ['Покажи файли проєкту','files'],['Ствары малюнак','image'],['Анимация жаса','animation'],
    ['Zeige die Dateien im Ordner','files'],['Genera una imagen','image'],['Crée une animation','animation'],
    ['Leggi il testo ad alta voce','speech'],['Zrób zrzut ekranu','desktop'],['Crie um efeito sonoro','sound'],
    ['Dosyaları listele','files'],['أنشئ صورة','image'],['वीडियो बनाओ','video'],
    ['生成一张图片','image'],['ファイルを表示','files'],['동영상을 편집해 줘','video']
  ]
  for (const [text,plugin] of examples) assert.equal(picks(text)[0],plugin,text)
})

test('installation is offered only for a clear request, not a generic discussion, denial or already installed plugin',()=>{
  for (const [text,id] of [
    ['Сделай анимацию прыгающего мяча','animation'],['Чем озвучить видео?',null],
    ['Озвучь текст: Какой сегодня день?','speech'],['Создай сайт',null],['Нарисуй картинку с луной','image'],
    ['Запусти тесты проекта','terminal'],['Проверь сайт в браузере','web'],['/sound test',null],
    ['/run video.remix {}','video'],['/run video.fake {}',null],['/unknown hello',null],
    ['Не создавай видео',null],['Explain how to render a video',null],['Что такое Unity?',null],
    ['Напиши функцию для обработки видео',null]
  ]) {
    assert.equal(missingPlugin(catalog,basic,text,'',shortcut(text))?.id??null,id,text)
    assert.equal(missingPlugin(catalog,catalog,text,'',shortcut(text)),null,text)
  }
  assert.equal(missingPlugin(catalog,[],'/create test.py Make a script')?.id,'files')
  assert.equal(missingPlugin(catalog,basic,'Открой окно','desktop')?.id,'desktop')
  assert.deepEqual(picks('/image cube'),[])
  assert.equal(missingPlugin(catalog,basic,'/image cube'),null)
})

test('all localized blue cube suggestions run offline, including edited dimensions',()=>{
  const examples=strings.find(row=>row[0]==='Нарисуй синий куб 512×512')
  assert.equal(examples.length,17)
  for (const example of examples) {
    const args=checkCall(example,'image.draw',{width:512,height:512})
    assert.equal(args.layers[0].shape,'cube',example)
    assert.equal(args.layers[0].color,'#2563eb',example)
    checkCall(example.replace('512×512','128x256'),'image.draw',{width:128,height:256})
    assert.equal(shortcut(example+'; delete file'),null,example)
  }
})

test('ordinary cube requests prefer the offline renderer and preserve the size and colour',()=>{
  for (const text of [
    'Сгенерируй изображение куба 128x128', 'Нарисуй куб 128×128',
    'Создай PNG с кубиком 128 на 128', 'Нарисуй мне куб, размером 128 х 128 пикселей',
    'Сгенерируй изображение: куб разрешением 128x128', 'Generate a 128 by 128 PNG of a cube.',
    'Draw a cube at 128x128', 'Сделай картинку куба в разрешении 128х128px',
    'Создай изображение куба с разрешением 128 на 128 пикселей',
    'Create an image of a cube (128 × 128 px)', 'Сделай изображение куба 128*128',
    'Сгенерируй 3д куб 128x128', 'Сделай тестовое изображение куба 128 на 128',
    'Нарисуй мне синий 3D-куб 128 на 128 пикселей', 'Create a picture of a 3D cube at 128x128'
  ]) {
    const args=checkCall(text,'image.draw',{width:128,height:128})
    assert.equal(args.layers[0].shape,'cube',text)
    assert.match(args.output,/\.png$/)
  }
  const image=checkCall('Сгенерируй изображение синего куба 128×128 на белом фоне в cube.png','image.draw',{output:'cube.png',top:'#ffffff',width:128,height:128})
  assert.equal(image.layers[0].color,'#2563eb')
  assert.equal(shortcut('Нарисуй куб').args.layers[0].shape,'cube')
  assert.equal(shortcut('Сгенерируй изображение куба 64000x128'),null)
  assert.equal(shortcut('Нарисуй куб и запусти скрипт'),null)
})

test('descriptive art in ordinary language keeps the subject, case, dimensions and target',()=>{
  checkCall('Сделай мне фото кота','image.generate',{prompt:'кота'})
  checkCall('Сгенерируй изображение какого-нибудь красивого пейзажа','image.generate',{prompt:'какого-нибудь красивого пейзажа'})
  checkCall('Нарисуй мне Токио на закате 768×512 в city.png','image.generate',{prompt:'Токио на закате',width:768,height:512,output:'city.png'})
  checkCall('Create a photo of New York, in winter','image.generate',{prompt:'New York, in winter'})
  checkCall('Draw a fox and two owls','image.generate',{prompt:'a fox and two owls'})
  for (const task of [
    'Сгенерируй изображение', 'Нарисуй картинку', 'Сделай фото', 'Нарисуй схему в index.html',
    'Нарисуй куб и открой сайт', 'Создай изображение кота и запусти скрипт', 'Сгенерируй изображение: кот, затем сохрани в JPG',
    'Нарисуй лису на CSS', 'Нарисуй куб в проекте', 'Создай изображение из файла logo.png',
    'Нарисуй закат или рассвет', 'Нарисуй картинку по ссылке https://example.com', 'Нарисуй кота 123×511',
    'Draw a bird and run the test', 'Draw an image of a cat in SVG', 'Draw a cat?', 'Сделай анимацию сложной сцены с персонажем'
  ]) assert.equal(shortcut(task),null,task)
})

test('small app requests choose a single standalone page without overriding specific stack choices',()=>{
  for(const query of [
    'Создай приложение калькулятор','Напиши мне простой калькулятор','Сделай веб-приложение «Таймер»','Build a calculator app','Make a simple to-do list',
    'Сгенерируй сайт-портфолио','Сделай приложение для учёта расходов','Создай приложение для заметок с поиском',
    'Сгенерировать одностраничное приложение с описанием планет','Создай браузерную игру про самолёты',
    'Создай простую веб-игру с шариками','Сверстай адаптивный лендинг для ресторана','Create a browser game about a robot',
    'Generate a single-page app for a shopping list','Сгенерируй калькулятор'
  ]) {
    const req=creationRequest(query)
    assert.equal(req?.path,'index.html',query)
    assert.match(req.task,/HTML/)
    assert.ok(req.task.includes(query))
  }
  for (const text of [
    'Создай приложение калькулятор под Android','Как сделать калькулятор','Напиши калькулятор на Python','Сделай калькулятор и запусти его','Внеси изменения в калькулятор',
    'Сделай приложение для Windows','Создай сайт в моём проекте','Сгенерируй сайт на React','Сделай приложение на Unity',
    'Сгенерировать одностраничное приложение для Roblox','Создай приложение на Electron','Создай сайт и добавь его в проект',
    'Build a website using my existing code','Make a web app on desktop','Generate a native app','Сделай приложение для заметок?',
    'Сгенерируй сайт и затем открой браузер','Build a website with Vue.js','Сделай приложение','Создай сайт и запусти тесты'
  ]) {
    assert.equal(creationRequest(text),null,text)
  }
})

test('natural file tasks are unambiguous and preserve quoted content and paths',()=>{
  checkCall('Покажи файлы в папке «Мои рисунки»','files.list',{path:'Мои рисунки'})
  checkCall('Please list files in folder src','files.list',{path:'src'})
  checkCall('Какие файлы в проекте?','files.list',{path:'.'})
  checkCall('Найди «вот так» в проекте','files.search',{query:'вот так'})
  checkCall('Search for "init()" in folder src','files.search',{query:'init()',path:'src'})
  checkCall('Замени в файле «src/a.py» «old()» на «new()»','code.edit',{path:'src/a.py',before:'old()',after:'new()'})
  checkCall('Replace "a" with "b" in main.js','code.edit',{path:'main.js',before:'a',after:'b'})
  checkCall('Create a file notes.txt with text: Hello!','files.create',{path:'notes.txt',content:'Hello!'})
  const req=creationRequest('Напиши функцию для сортировки массива на Python в файл sort.py')
  assert.equal(req.path,'sort.py')
  assert.match(req.task,/сортировки массива/)
  assert.equal(creationRequest('Create a new file "src/hello world.js": export a new greeting function').path,'src/hello world.js')
  for(const task of ['перепиши sort.py','Что делает функция в файле sort.py?', 'Создай файл hello.txt с текстом Привет','Перемести файл foo.js в папку bar','run script.py','/create demo.py Build a script']) assert.equal(creationRequest(task),null,task)
})

test('chat can synthesize media without a tool form or tool-call capable model',()=>{
  checkCall('Сделай звук уведомления в файл ding.wav','sound.effect',{output:'ding.wav',effect:'ping'})
  checkCall('Generate a laser sound for 1.5 seconds','sound.effect',{effect:'laser',seconds:1.5})
  checkCall('Озвучь «Привет, мир!» и сохрани в hello.wav','speech.say',{text:'Привет, мир!',output:'hello.wav'})
  checkCall('Read aloud: Good morning!','speech.say',{text:'Good morning!'})
  checkCall('Нарисуй закат 400×300 в sunset.png','image.draw',{width:400,height:300,output:'sunset.png'})
  checkCall('Generate an image: aurora above a mountain','image.generate',{prompt:'aurora above a mountain'})
  const drawing=checkCall('Нарисуй красный круг на чёрном фоне в ball.png','image.draw',{output:'ball.png',top:'#000000',bottom:'#000000'})
  assert.equal(drawing.layers[0].shape,'ellipse')
  const animation=checkCall('Сделай анимацию прыгающего мяча на 2 секунды в bounce.apng','animation.render',{seconds:2,output:'bounce.apng'})
  assert.equal(animation.layers[0].motion,'bounce')
  checkCall('Animate a bouncing ball for 2 seconds as bounce.mp4','animation.render',{seconds:2,output:'bounce.mp4'})
  checkCall('Сделай трёхсекундную анимацию с вращением фигур и сохрани в APNG.','animation.render',{seconds:3})
  checkCall('Найди яркие моменты в видео «Мой клип.mp4»','video.highlights',{input:'Мой клип.mp4'})
  checkCall('Вырежи из movie.mp4 с 5 по 16 секунду в fragment.mp4','video.clip',{input:'movie.mp4',start:5,duration:11,output:'fragment.mp4'})
  checkCall('Сделай нарезку из записи.mp4 на 3 клипа по 10 секунд с рекламой ad.mp4 в final.mp4','video.remix',{input:'записи.mp4',count:3,seconds:10,ad:'ad.mp4',output:'final.mp4'})
  checkCall('Make a montage from recording.mp4 with voiceover speech.wav and secondary game.mp4 as out.mp4','video.remix',{input:'recording.mp4',voice:'speech.wav',secondary:'game.mp4',output:'out.mp4'})
})

test('unknown details, questions, negation, sensitive or mixed actions never trigger a shortcut',()=>{
  for (const text of ['Как сделать анимацию?', 'Сделай анимацию сложной сцены с персонажем', 'Запусти npm test',
    'Открой https://example.org','Прочитай https://example.org','Выведи окна Windows','Перемести мышь на 30,40',
    'Удали файл a.py','Создай папку src и удали старую','Как нарисовать закат?', 'Нарисуй закат и открой сайт',
    'Не озвучивай это', 'Вырежи из a.mp4 с 15 по 5 секунду','Прочитай ../secret.txt',
    'Сделай нарезку из https://example.org/video.mp4', 'Озвучь текст из файла story.txt',
    'Сделай звук уведомления и отправь его другу', 'Замени test на done в demo.py', '/run files.list {}'
  ]) assert.equal(shortcut(text),null,text)
})

test('prompt prioritizes selected schemas even at the minimum context and respects denied tools',()=>{
  for(const [query,id] of [['Смонтируй три лучших момента из видео','video.remix'],['Напиши функцию на Python','code.edit'],['Нарисуй закат','image.draw'],['Сделай анимацию','animation.render'],['Озвучь стих','speech.say']]){
    const config=settings({model:{context:1024},instructions:'x'.repeat(5000)})
    const prompt=makePrompt(config,catalog,selectSkills(catalog,query),query)
    assert.ok(prompt.length<=Math.floor(config.model.context*1.65*.55),query)
    assert.ok(prompt.includes(id),query+' '+prompt)
  }
  const task='Сгенерируй изображение'
  const text=makePrompt(settings({permissions:{imageApi:'deny'}}),catalog,selectSkills(catalog,task),task)
  assert.ok(!text.includes('image.generate'))
  const chat=makePrompt(settings({mode:'chat'}),catalog,selectSkills(catalog,'Работай с браузером'))
  assert.ok(!chat.includes('web.open'))
})

test('ordinary image requests reach the local WebUI once and never contact it without permission',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'fc-natural-image-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const calls=[]
  let image
  const webui=createServer(async(req,res)=>{
    const body=[]
    for await(const part of req) body.push(part)
    calls.push({url:req.url,method:req.method,...JSON.parse(Buffer.concat(body))})
    res.end(JSON.stringify({images:[image.toString('base64')]}))
  })
  webui.listen(0,'127.0.0.1')
  await once(webui,'listening')
  t.after(()=>webui.close())
  const store=await openStore(home,{paths:{sdUrl:'http://127.0.0.1:'+webui.address().port},
    permissions:{write:'allow',media:'allow',imageApi:'allow'}})
  try {
    store.set('installed',['files','code','image'])
    const agent=new Assistant(store,catalog,async()=>assert.fail('Explicit requests should not need a model'))
    const chat=store.chats()[0].id
    const run=text=>agent.run({text,chat,plain:true},()=>{},AbortSignal.timeout(10000))
    const project=store.projects()[0].root
    await run('Сгенерируй 3д куб 768×512 в fixture.png')
    assert.equal(calls.length,0)
    image=await readFile(path.join(project,'fixture.png'))
    await run('Нарисуй мне Токио в сумерках 768×512 в city.png')
    assert.equal(calls.length,1,store.messages(chat,1).at(-1)?.content)
    assert.equal(calls[0].url,'/sdapi/v1/txt2img')
    assert.equal(calls[0].method,'POST')
    assert.equal(calls[0].prompt,'Токио в сумерках')
    assert.equal(calls[0].width,768)
    assert.equal(calls[0].height,512)
    assert.deepEqual(await readFile(path.join(project,'city.png')),image)
    store.configure({permissions:{imageApi:'deny'}})
    await run('Сделай мне фото кота в cat.png')
    assert.equal(calls.length,1)
    await assert.rejects(readFile(path.join(project,'cat.png')),{code:'ENOENT'})
  } finally {store.close()}
})

test('installed plugins execute a real natural-language drawing and audio request, denied writes stop both',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'fc-shortcut-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const store=await openStore(home,{permissions:{write:'allow',media:'allow'}})
  try {
    store.set('installed',['files','code','image','sound'])
    const agent=new Assistant(store,catalog,async()=>assert.fail('Explicit requests should not need a model'))
    const chat=store.chats()[0].id
    const run=text=>agent.run({text,chat},()=>{},AbortSignal.timeout(10000))
    const project=store.projects()[0].root
    await run('Нарисуй синий квадрат в logo.png')
    await run('Сгенерируй изображение куба 128x128 в cube.png')
    const png=await readFile(path.join(project,'cube.png'))
    assert.equal(png.readUInt32BE(16),128)
    assert.equal(png.readUInt32BE(20),128)
    await run('Сделай звук уведомления в ding.wav')
    assert.equal((await readFile(path.join(project,'logo.png'))).subarray(1,4).toString(),'PNG')
    assert.equal((await readFile(path.join(project,'ding.wav'))).subarray(0,4).toString(),'RIFF')
    store.configure({permissions:{write:'deny'}})
    await run('Создай звук лазера в denied.wav')
    await assert.rejects(readFile(path.join(project,'denied.wav')),{code:'ENOENT'})
  } finally {store.close()}
})
