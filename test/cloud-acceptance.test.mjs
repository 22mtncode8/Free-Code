import { capturedScreen } from '../src/screen-capture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { cloudModel, cloudPlan, cloudChat } from '../src/models/cloud-chain.mjs'

// No real screen, network or credentials. Let the normal agent ask for
// permission and the actual router decide which model can see the image.
for(const decision of ['allow','deny','changed','replaced','text-only']) test('screen approval identifies cloud vision destinations even with a text-only primary · '+decision,async t=>{
  const primary='openai/gpt-oss-120b',first='openrouter/free',backup='google/gemma-4-31b-it:free'
  const profiles=[
    {id:randomUUID(),service:'groq',models:[primary]},
    {id:randomUUID(),service:'openrouter',models:[first,backup]}
  ]
  const routes=profiles.flatMap(p=>p.models.map(model=>({model,service:p.service,keyIds:[p.id]})))
  const plan=cloudPlan({routes:decision==='text-only'?routes.slice(0,1):routes,consent:true,freeTier:true},profiles)
  const home=await mkdtemp(join(tmpdir(),'fc-cloud-vision-consent-'))
  const store=await openStore(home,{model:cloudModel(plan),routing:{enabled:false},projectContext:false,
    permissions:{read:'allow',write:'allow',screen:'allow'},responseLanguage:'ru'})
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  store.set('cloudPlan',plan)
  store.set('installed',['files','desktop'])
  let screenPath
  const plugins=catalog.map(p=>p.id!=='desktop'?p:{...p,tools:p.tools.map(tool=>tool.name!=='desktop.screenshot'?tool:{
    ...tool,guard:false,run:async({output},ctx)=>{
      screenPath=await ctx.output(output)
      const bytes=Buffer.from('89504e470d0a1a0a','hex')
      await writeFile(screenPath,bytes,{flag:'wx'})
      return capturedScreen({imagePath:output},bytes)
    }
  })})
  let step=0
  const approvals=[],sent=[]
  const agent=new Assistant(store,plugins,async(config,messages,onToken,signal,onRuntime)=>{
    if(!messages.some(m=>m.images?.length))return ++step===1?
      JSON.stringify({tool:'desktop.screenshot',args:{output:'screen.png'}}):'Готово.'
    const formatted=messages.map(({role,content,images})=>({role,content:images?
      [{type:'text',text:content},{type:'image_url',image_url:{url:'data:image/png;base64,'+images[0]}}]:content}))
    return cloudChat({store,config,messages:formatted,onToken,signal,onRuntime,
      connect:async id=>profiles.find(p=>p.id===id),
      stream:async(_profile,json)=>{
        sent.push(json.model)
        if(json.model===first)throw Object.assign(Error('busy'),{apiStatus:503})
        return 'Окно с кнопкой'
      }})
  })
  await agent.run({chat:store.chats()[0].id,text:'Исследуй видимый интерфейс.',skill:'desktop'},event=>{
    if(event.type==='approval'){
      approvals.push(event.call)
      if(decision==='replaced')writeFileSync(screenPath,Buffer.from('89504e470d0a1a0aabadcafe','hex'))
      if(decision==='changed')store.set('cloudPlan',{...plan,routes:routes.slice(0,2)})
      agent.approvals.decide(event.id,decision!=='deny')
    }
  },AbortSignal.timeout(15000))
  assert.deepEqual(sent,decision==='allow'?[first,backup]:[])
  if(decision==='text-only')return assert.deepEqual(approvals,[])
  assert.deepEqual(approvals.map(item=>item.tool),['vision.screen'])
  const {args}=approvals[0]
  assert.deepEqual(args.recipients,[first,backup].map(model=>({service:'openrouter',model})))
  assert.equal(args.model,first)
  for(const p of profiles)assert.ok(!JSON.stringify(args).includes(p.id))
})
