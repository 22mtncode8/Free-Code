import { capturedScreen } from '../src/screen-capture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { pointerTask } from '../src/window-task.mjs'

const title='Тест окна'
const text='В окне «Тест окна» сам найди на экране кнопку «ОК», нажми её мышью, затем перетащи окно за заголовок. Проверь оба результата.'
const region={title,x:-50,y:30,width:320,height:240}
const capture={imagePath:'test.png',screenRegion:region}
const observed='Visible button in the window'
const click={tool:'desktop.click',args:{title,space:'desktop',x:120,y:220}}
const drag={tool:'desktop.drag',args:{title,space:'desktop',x:20,y:31,toX:170,toY:30}}
const screen={tool:'desktop.screenshot',args:{title,output:'test.png'}}
test('only an explicit single-window visual pointer request starts scoped guidance',()=>{
  for(const s of ['Как найти на экране кнопку в окне «Тест» и нажать её?','Определи цвет фона на экране в окне «Тест».',
    'Нажми мышью в окне «Тест» в точке 300, 400.',text+' Потом найди в окне «Другое» вторую.',
    'Найди кнопку на экране в окне «Демо», но не нажимай её.','Write code to find a button on screen and click in window "Demo".'])
    assert.equal(pointerTask(s),undefined,s)
  assert.ok(pointerTask(text))
  assert.ok(pointerTask('In the window "Math" locate the button on screen, then click it.'))
})
test('a short title-bar drag leaves space for window controls without deciding the target for the model',()=>{
  const move=pointerTask('Перетащи окно «Тест окна» мышью за заголовок немного вправо. Сам найди заголовок на экране и проверь результат.')
  move.observe(capture,observed)
  assert.match(move.next(),/short.*title bar.*window buttons/i)
  assert.doesNotMatch(move.next(),/toX\s*[=:]\s*\d+/)
  const object=pointerTask('В окне «Тест окна» найди на экране круг, перетащи его немного вправо.')
  object.observe(capture,observed)
  assert.doesNotMatch(object.next(),/short.*title bar/i)
})
test('an unrelated or failed screenshot, wrong title and points outside the crop cannot authorize motion',()=>{
  const task=pointerTask(text)
  assert.ok(task.advice({tool:screen.tool,args:{output:'full.png'}}))
  assert.ok(task.advice({...click,args:{...click.args,title:'Other'}}))
  assert.ok(task.advice(click))
  task.observe({...capture,screenRegion:{...region,title:'Other'}},observed)
  assert.ok(task.advice(click))
  task.observe(capture,'')
  assert.ok(task.advice(click))
  task.observe(capture,observed)
  assert.equal(task.advice(click),undefined)
  for(const [x,y] of [[-51,100],[270,40],[100,29],[100,270],[0.2,45]])
    assert.ok(task.advice({tool:click.tool,args:{title,x,y,space:'desktop'}}))
  task.record(click,false)
  assert.match(task.warning(),/Нажатие/)
  task.record(click,true)
  assert.match(task.warning(),/Перетаскивание/)
  assert.ok(task.advice(drag))
  task.observe(capture,observed)
  assert.equal(task.advice(drag),undefined)
  task.record(drag,true)
  assert.match(task.warning(),/проверить/)
  task.observe(capture,observed)
  assert.equal(task.warning(),undefined)
})
test('a visual action must declare its coordinate system and keep the two drag points inside the observed frame',()=>{
  const task=pointerTask(text)
  const move={tool:'desktop.drag',args:{title,x:0,y:0,toX:319,toY:239,space:'image'}}
  assert.ok(task.advice(move))
  task.observe(capturedScreen(capture,Buffer.from('fixture'),'native-frame'),observed)
  assert.equal(task.advice(move),undefined)
  assert.deepEqual(task.resolve(move),{tool:'desktop.drag',args:{title,x:-50,y:30,toX:269,toY:269}})
  assert.equal(task.frame(), 'native-frame')
  assert.equal(move.args.x,0)
  assert.deepEqual(task.resolve(click).args,{title,x:120,y:220})
  for(const bad of [{toY:240},{toX:-1},{x:320},{x:0.1},{space:undefined},{space:'screen'},{title:'else'}])
    assert.ok(task.advice({...move,args:{...move.args,...bad}}))
  assert.ok(task.advice({...drag,args:{...drag.args,toX:270}}))
  task.record(move,true)
  assert.equal(task.frame(),undefined)
  assert.ok(task.advice(move))
})

test('only two observations of the correct window may precede an action, regardless of filename',()=>{
  const task=pointerTask(text)
  const next={tool:screen.tool,args:{title,output:'another.png'}}
  for(const entry of [{...region,title:'Other'},{...region,x:NaN},{...region,width:0},{...region,height:-1}]) {
    task.record(screen,true)
    task.observe({screenRegion:entry},observed)
    assert.ok(task.advice(click))
  }
  task.observe(capture,'   ')
  assert.equal(task.advice(screen),undefined)
  for(let n=0;n<2;n++) {
    assert.equal(task.advice(next),undefined)
    task.record(next,true)
    task.observe(capture,'Target is not visible.')
  }
  assert.match(task.advice(screen),/blocked/)
  assert.match(task.next(),/blocked/)
  task.record(click,false)
  task.record({...click,args:{...click.args,title:'Other'}},true)
  task.record({tool:'desktop.focus',args:{title}},true)
  assert.match(task.advice(next),/blocked/)
  assert.equal(task.advice(click),undefined)
  task.record(click,true)
  assert.equal(task.advice(next),undefined)
  task.observe(capture,observed)
  assert.ok(task.advice(click))
  assert.equal(task.advice(drag),undefined)
  assert.equal(task.advice(next),undefined)
  task.observe(capture,observed)
  assert.match(task.advice(next),/blocked/)
  task.record(drag,true)
  assert.equal(task.advice(next),undefined)
  task.observe(capture,observed)
  assert.equal(task.warning(),undefined)
  assert.ok(task.advice(drag))
  assert.ok(task.advice(click))
  assert.equal(task.advice(next),undefined)
  task.observe(capture,observed)
  assert.ok(task.advice(next))
  assert.equal(pointerTask(text).advice(next),undefined)
})

async function fixture(t,replies,note=observed) {
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-window-policy-'))
  const store=await openStore(home,{mode:'agent',effort:'medium',projectContext:false,routing:{enabled:false},
    model:{provider:'ollama',model:'vision-9b',context:8192,vision:true},permissions:{read:'allow',write:'allow',screen:'allow',mouse:'allow'}})
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  store.set('installed',['desktop','files'])
  const actions=[],approved=[],positions=[]
  const plugins=catalog.map(p=>p.id!=='desktop'?p:{...p,tools:p.tools.map(tool=>({...tool,guard:false,run:async(args,ctx)=>{
    actions.push(tool.name)
    if(tool.name==='desktop.screenshot') {
      assert.equal(args.title,title)
      const bytes=Buffer.from('89504e470d0a1a0a','hex')
      await writeFile(await ctx.output(args.output),bytes,{flag:'wx'})
      return capturedScreen({...capture,imagePath:args.output},bytes,'native-frame')
    }
    positions.push({args,frame:ctx.observedFrame})
    assert.equal(tool.name,'desktop.click')
    return {ok:true}
  }}))})
  const agent=new Assistant(store,plugins,async(cfg,messages)=>{
    if(messages.some(m=>m.images?.length))return note
    assert.equal(cfg.structuredReply,'agentTurn')
    return JSON.stringify(replies.shift())
  })
  const chat=store.chats()[0].id
  await agent.run({chat,text:'В окне «Тест окна» найди кнопку на экране и нажми её. Проверь результат.',plain:true},e=>{
    if(e.type==='approval') {approved.push(e.call);agent.approvals.decide(e.id,true)}
  },AbortSignal.timeout(15000))
  return {actions,approved,positions,result:store.messages(chat).at(-1)}
}
test('an agent requests a window crop after a malformed attempt and requires observation after a click',async t=>{
  const {actions,approved,result}=await fixture(t,[{tool:screen.tool,args:{output:'not-permitted.png'}},screen,click,{answer:'Проверено.'}])
  assert.deepEqual(actions,['desktop.screenshot','desktop.click'])
  assert.deepEqual(approved.map(x=>x.tool),['vision.screen'])
  assert.equal(approved[0].args.windowTitle,title)
  assert.equal(result.detail.executionIncomplete,true)
  assert.match(result.content,/проверить/)
})

test('image coordinates are converted before dispatch and missing units are retried without input',async t=>{
  const image={tool:click.tool,args:{title,x:2,y:5,button:'left'}}
  const {positions,approved}=await fixture(t,[screen,image,{...image,args:{...image.args,space:'image'}},{answer:'Стоп.'}])
  assert.deepEqual(positions,[{args:{title,x:-48,y:35,button:'left'},frame:'native-frame'}])
  assert.doesNotMatch(JSON.stringify(approved),/native-frame/)
})

test('new screenshot names cannot extend the observation loop or generate more consent requests',async t=>{
  const replies=Array.from({length:10},(_,i)=>({tool:screen.tool,args:{title,output:'shot'+i+'.png'}}))
  const {actions,approved,result}=await fixture(t,replies,'The target is not visible in this window.')
  assert.deepEqual(actions,['desktop.screenshot','desktop.screenshot'])
  assert.deepEqual(approved.map(x=>x.tool),['vision.screen','vision.screen'])
  assert.equal(result.detail.executionIncomplete,true)
  assert.ok(replies.length>0)
})
