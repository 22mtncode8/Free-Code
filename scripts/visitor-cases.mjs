// Two explicitly authored fixture replays. The live example is a separate
// executable and never imports these constants or this generator.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../src/store.mjs'
import { paths } from '../src/paths.mjs'
import { Assistant, context } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { buildSite } from '../src/site-build.mjs'
import { withPinnedSiteDependencies } from '../src/site-dependencies.mjs'
import { locks } from '../src/design-sources/resources.mjs'
import { addItem } from '../src/design-sources/install.mjs'
import { catalogPrompt,catalogReply,catalogHTML,posterPrompt,posterReply } from './visitor-fixtures.mjs'

const output=path.resolve('.local','fc08-sites')
await mkdir(output,{recursive:true})
const signal=AbortSignal.timeout(240000)
const save=async(dir,name,data)=>writeFile(await paths(dir).output(name),data,{flag:'wx'})
async function reactSite(ctx,dir,jsx){
  const part=await addItem('shadcn',{item:'input'},{...ctx,assertSiteAccess:()=>signal.throwIfAborted()})
  const tsx=await readFile(await ctx.input(part.path+'/input.tsx'),'utf8')
  const notices=await readFile(await ctx.input(part.path+'/THIRD_PARTY_NOTICES'),'utf8')
  assert.match(notices,/react@19\.2\.4/)
  assert.match(notices,/input\.tsx/)
  const files=new Map([['index.html',catalogHTML],['src/main.jsx',jsx],['src/input.tsx',tsx]])
  for(const [name,text] of files)await save(dir,'source/'+name,text)
  await save(dir,'source/package.json',JSON.stringify({private:true,dependencies:locks.react.packages[''].dependencies},null,2))
  await save(dir,'source/package-lock.json',JSON.stringify(locks.react,null,2))
  await save(dir,'THIRD_PARTY_NOTICES',notices)
  return withPinnedSiteDependencies(locks.react,signal,async temp=>{
    const root=await realpath(temp)
    const bundle=await buildSite({root,...paths(root),signal},'index.html',files)
    const script=bundle.get('__fc_app.js').toString('utf8').replace(/<\/script/gi,'<\\/script')
    const html=bundle.get('/').toString('utf8')
    assert.ok(html.includes('__fc_app.js'))
    const credit=notices.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    return html.replace('<script type="module" src="./__fc_app.js"></script>',
      ()=>'<template id="fc-design-notices">THIRD_PARTY_NOTICES\n'+credit+'</template><script type="module">'+script+'</script>')
  })
}
async function replay(kind,text,reply){
  const dir=await realpath(await mkdtemp(path.join(output,kind+'-fixture-')))
  const home=await mkdtemp(path.join(tmpdir(),'fc-visitor-case-'))
  const store=await openStore(home,{model:{model:'Fixture 9B'},responseLanguage:'ru',effort:'medium',
    quickSites:false,projectContext:false,routing:{enabled:false},permissions:{
      read:'allow',write:'allow',browser:'allow',launch:'allow',web:'allow',shell:'deny',media:'deny',imageApi:'deny'}})
  const start=performance.now(),calls=[]
  console.log(kind,dir)
  try {
    store.set('installed',['files','code','layout','quality','lucide','awesome','motion','shadcn'])
    const row=store.chats()[0],ctx=context(store,row,signal)
    const agent=new Assistant(store,catalog,async(configuration,_messages,receive)=>{
      const mode=configuration.structuredReply||'raw'
      const answer=mode==='siteConcept'?JSON.stringify({concept:'Геометрическая афиша',composition:'Орбиты и шрифт',
        palette:'Чернильный, коралловый и сиреневый',interaction:'Переключение дней',typography:'Крупный гротеск',illustrate:false}):
        mode==='sourceReview'?'{"ok":true,"edits":[]}':reply
      calls.push({mode,length:answer.length})
      await save(dir,'reply-'+calls.length+'.txt',answer)
      receive(answer)
      return answer
    })
    agent.previews={prepare:async({entry})=>({entry}),remember:()=>{}}
    const request={chat:row.id,text,plain:true}
    if(kind==='catalog')request.create={path:'src/main.jsx'}
    await agent.run(request,event=>{
      if(event.type==='approval')agent.approvals.decide(event.id,false)
      if(event.type==='message')console.log(event.message.role,event.message.content.slice(0,200))
    },signal)
    const saved=store.messages(row.id).find(m=>m.detail?.tool==='files.create'&&!m.detail.failed)
    assert.ok(saved && calls.length,'Fixture did not reach files.create')
    const content=await readFile(await ctx.input(saved.detail.path),'utf8')
    const result=kind==='catalog'?await reactSite(ctx,dir,content):content
    assert.ok(result.includes('THIRD_PARTY_NOTICES'))
    await save(dir,'index.html',result)
    await save(dir,'run.json',JSON.stringify({text,source:'authored fixture replay, not live inference',
      fixture:'scripts/visitor-fixtures.mjs',calls,elapsedMs:Math.round(performance.now()-start),
      verification:saved.detail.verification,manualSetup:kind==='catalog'?'HTML shell, shadcn input and production bundle':'none',
      manualEditsAfterSaving:false},null,2))
  } finally {store.close();await rm(home,{recursive:true,force:true,maxRetries:3})}
}
if(!process.argv[2]||process.argv[2]==='catalog')await replay('catalog',catalogPrompt,catalogReply)
if(!process.argv[2]||process.argv[2]==='poster')await replay('poster',posterPrompt,posterReply)
