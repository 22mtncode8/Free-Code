import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { API } from '../src/api.mjs'
import { openStore } from '../src/store.mjs'

async function demo(t) {
  const home=await mkdtemp(path.join(os.tmpdir(),'fc-preview-'))
  const store=await openStore(home,{mode:'agent',permissions:{read:'allow',browser:'ask',web:'ask',launch:'ask'}})
  const api=new API(store)
  t.after(async()=>{await api.previews.close();store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  const chat=store.chats()[0].id
  const root=store.projects()[0].root
  await mkdir(path.join(root,'demo'))
  await writeFile(path.join(root,'demo','index.html'),'<html><link rel="stylesheet" href="/theme.css"><h1>Local page</h1></html>')
  await writeFile(path.join(root,'demo','theme.css'),'h1 {color: green}')
  await writeFile(path.join(root,'demo','.env'),'private')
  await writeFile(path.join(root,'demo','credentials.json'),'{}')
  const seq=store.add(chat,'tool','created',{tool:'files.create',path:'demo/index.html'}).seq
  const call=(patch={})=>api.call({op:'sitePreview',chat,seq,...patch},AbortSignal.timeout(60000))
  return {store,call,chat,root,api}
}

test('generated sites open from disk and repeated requests preserve the original',async t=>{
  const {store,api,chat,root}=await demo(t)
  store.configure({model:{model:'demo'},permissions:{write:'ask',browser:'ask',web:'ask',launch:'ask'}})
  const pages=[]
  api.previews.launch=async url=>pages.push(await (await fetch(url)).text())
  const run=async (text,title)=>{
    api.agent.generate=async ()=>'\x60\x60\x60html\n<!DOCTYPE html><html><body>'+title+'</body></html>\n\x60\x60\x60'
    const approvals=[]
    await api.agent.run({chat,text},event=>{
      if (event.type==='approval') {
        approvals.push(event.call.tool)
        api.agent.approvals.decide(event.id,false)
      }
    },AbortSignal.timeout(6000))
    assert.deepEqual(approvals,[])
    return store.messages(chat).at(-1)
  }
  const first=await run('Создай сайт ресторана','Первый')
  assert.equal(first.detail.tool,'site.open',first.content)
  assert.equal(first.detail.path,'index.html')
  const second=await run('Напиши код сайта и открой его в браузере','Второй')
  assert.match(second.detail.path||'',/^site-\d+\/index\.html$/,second.content)
  assert.match(await readFile(path.join(root,'index.html'),'utf8'),/Первый/)
  assert.match(pages[0],/Первый/)
  assert.match(pages[1],/Второй/)
  const snippet=await run('Создай сайт ресторана. Покажи только код.','Пример')
  assert.ok(snippet.detail.sourceOnly,snippet.content)
  assert.equal(pages.length,2)
  store.configure({permissions:{launch:'deny'}})
  const denied=await run('Сделай сайт кафе','Третий')
  assert.ok(denied.detail.failed,denied.content)
  const saved=store.messages(chat).at(-2)
  assert.match(await readFile(path.join(root,saved.detail.path),'utf8'),/Третий/)
  assert.equal(pages.length,2)
  store.configure({permissions:{write:'deny',launch:'ask'}})
  const blocked=await run('Создай сайт пекарни','Четвёртый')
  assert.ok(blocked.role==='error' || blocked.detail.failed)
  assert.equal(pages.length,2)
})

test('document previews keep live reload on regular pages and preserve offline React CSP',async t=>{
  const {store,root,chat,call}=await demo(t)
  const readDocument=async url=>{
    const response=await fetch(url,{headers:{'Sec-Fetch-Dest':'document'},signal:AbortSignal.timeout(5000)})
    assert.equal(response.status,200)
    return response.text()
  }
  const ordinary=await readDocument((await call()).url)
  assert.match(ordinary,/new EventSource\("\.\/__free_code_live"\)/)
  const offline='<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"></head>'+
    '<body><template id="fc-design-notices">THIRD_PARTY_NOTICES</template></body></html>'
  await writeFile(path.join(root,'demo','preview.html'),offline)
  const {seq}=store.add(chat,'tool','created',{tool:'site.react',path:'demo/preview.html'})
  const snapshot=await readDocument((await call({seq})).url)
  assert.equal(snapshot,offline)
  assert.doesNotMatch(snapshot,/__free_code_live/)
})

test('site edits reuse a live tab across chats, keep revisions and stay within the project',async t=>{
  const {store,api,chat,root,call}=await demo(t)
  store.configure({model:{model:'demo'},permissions:{write:'ask',read:'ask'}})
  const {url}=await call({confirmed:true})
  const stream=await fetch(url+'__free_code_live',{signal:AbortSignal.timeout(10000)})
  const reader=stream.body.getReader()
  assert.match(Buffer.from((await reader.read()).value).toString(),/data: 0/)
  const launches=[],approvals=[]
  api.previews.launch=async link=>launches.push(link)
  api.agent.generate=async (_,messages)=>{
    assert.match(messages.at(-1).content,/Local page|Other page/)
    return messages.at(-1).content.includes('Local page')
      ? JSON.stringify({edits:[{path:'demo/index.html',before:'Local page',after:'Updated'}]})
      : '<html><body>Updated</body></html>'
  }
  const run=async id=>{
    await api.agent.run({chat:id,text:'Доработай сайт, измени заголовок'},e=>{
      if (e.type==='approval') {
        approvals.push(e.call.tool)
        api.agent.approvals.decide(e.id,false)
      }
    },AbortSignal.timeout(5000))
    return store.messages(id).at(-1)
  }
  const otherChat=store.createChat(store.chat(chat).project).id
  const edited=await run(otherChat)
  assert.equal(edited.detail.tool,'site.open',edited.content)
  assert.ok(store.messages(otherChat).at(-2).detail.revision)
  assert.equal(launches.length,0)
  assert.match(Buffer.from((await reader.read()).value).toString(),/data: 1/)
  assert.match(await (await fetch(url)).text(),/theme\.css.*Updated/)
  const another=await store.createProject('Другой проект')
  const id=store.chats().find(c=>c.project===another.id).id
  await writeFile(path.join(another.root,'index.html'),'<html>Other page</html>')
  assert.equal((await run(id)).detail.path,'index.html')
  assert.equal(launches.length,1)
  assert.deepEqual(approvals,[])
  api.agent.generate=async ()=>'<html>Truncated'
  assert.equal((await run(chat)).role,'error')
  assert.match(await readFile(path.join(root,'demo/index.html'),'utf8'),/theme\.css.*Updated/)
  api.agent.generate=async ()=>{
    await writeFile(path.join(root,'demo/index.html'),'<html>Concurrent</html>')
    return JSON.stringify({edits:[{path:'demo/index.html',before:'Updated',after:'Overwrite'}]})
  }
  assert.equal((await run(chat)).role,'error')
  assert.equal(await readFile(path.join(root,'demo/index.html'),'utf8'),'<html>Concurrent</html>')
})

test('existing projects resolve nested pages, reject ambiguity and respect denied writes',async t=>{
  const {store,api}=await demo(t)
  store.configure({model:{model:'demo'}})
  const project=await store.createProject('Импорт')
  const chat=store.chats().find(c=>c.project===project.id).id
  for (const dir of ['public','site']) {
    await mkdir(path.join(project.root,dir))
    await writeFile(path.join(project.root,dir,'index.html'),'<html>Initial</html>')
  }
  const run=async text=>{
    await api.agent.run({chat,text},e=>{
      if (e.type==='approval') api.agent.approvals.decide(e.id,false)
    },AbortSignal.timeout(3000))
    return store.messages(chat).at(-1)
  }
  api.previews.launch=async ()=>{}
  let calls=0
  api.agent.generate=async ()=>{calls++;return '<html>Edited</html>'}
  assert.equal((await run('Доработай сайт')).role,'error')
  assert.equal(calls,0)
  await rm(path.join(project.root,'site','index.html'))
  assert.equal((await run('Доработай сайт')).detail.path,'public/index.html')
  store.configure({permissions:{write:'deny'}})
  assert.equal((await run('Добавь кнопку на сайт')).role,'error')
  assert.equal(calls,1)
})

test('chat opens local HTML and captures it without asking, while respecting explicit denials',async t=>{
  const {store,api,chat,call}=await demo(t)
  const urls=[],requests=[]
  const image='data:image/jpeg;base64,/9j/'
  api.previews.launch=async url=>urls.push(url)
  api.previews.browser=async ({entry})=>{
    assert.equal(entry,'demo/index.html')
    return {screenshot:image}
  }
  const run=async (text,allow=true)=>{
    await api.agent.run({chat,text},event=>{
      if(event.type==='approval') {
        requests.push(event.call.tool)
        api.agent.approvals.decide(event.id,allow)
      }
    },AbortSignal.timeout(8000))
    return store.messages(chat).at(-1)
  }
  store.configure({permissions:{read:'ask'}})
  const opened=await run('открой мне этот сайт локально',false)
  assert.equal(opened.detail.path,'demo/index.html',opened.content)
  assert.match(await (await fetch(urls[0])).text(),/Local page/)
  const shot=await run('пришли скриншот работы')
  assert.equal((await call({seq:shot.seq})).screenshot,image)
  assert.equal(urls.length,1)
  assert.deepEqual(requests,[])
  const combined=await run('открой сайт локально и пришли скриншот',false)
  assert.equal(combined.detail.failed,false)
  assert.equal((await call({seq:combined.seq})).screenshot,image)
  assert.deepEqual(requests,[])
  assert.equal(urls.length,2)
  assert.doesNotMatch(JSON.stringify(store.messages(chat)),/127\.0\.0\.1|base64/)
  store.configure({permissions:{browser:'deny'}})
  assert.equal((await call({seq:combined.seq})).screenshot,undefined)
  assert.ok((await run('открой сайт локально и пришли скриншот')).detail.failed)
  assert.equal(urls.length,2)
})

test('complete HTML in a reply is saved separately before a local launch',async t=>{
  const {store,api,chat}=await demo(t)
  const reply=store.add(chat,'assistant','Пример\n```html\n<html>New site</html>\n```',{})
  const actions=[]
  api.previews.launch=async url=>assert.match(await (await fetch(url)).text(),/New site/)
  await api.agent.run({chat,text:'открой мне этот сайт локально'},event=>{
    if(event.type==='approval') {
      actions.push(event.call.tool)
      api.agent.approvals.decide(event.id,true)
    }
  },AbortSignal.timeout(8000))
  const last=store.messages(chat).at(-1)
  assert.deepEqual(actions,[])
  assert.equal(last.detail.path,'site-'+reply.seq+'/index.html',last.content)
})

test('local link comes from verified HTML tool metadata, isolates the app and respects live permissions',async t=>{
  const {store,call,chat}=await demo(t)
  const {url,entry}=await call()
  assert.equal(entry,'demo/index.html')
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}\/$/)
  assert.match(await (await fetch(url)).text(),/Local page/)
  assert.equal((await fetch(new URL(url).origin)).status,403)
  assert.equal((await fetch(url+'theme.css')).status,200)
  assert.equal((await fetch(url+'.env')).status,404)
  assert.equal((await fetch(url+'credentials.json')).status,404)
  assert.equal((await fetch(url,{headers:{origin:'https://example.org'}})).status,403)
  assert.equal((await call()).url,url)
  await assert.rejects(call({capture:true}))
  const forged=store.add(chat,'assistant','site',{tool:'files.create',path:entry}).seq
  await assert.rejects(call({seq:forged}))
  store.configure({permissions:{read:'deny'}})
  await assert.rejects(call({confirmed:true}))
  assert.equal((await fetch(url)).status,403)
  assert.equal(JSON.stringify(store.messages(chat)).includes(url),false)
})

test('real screenshot comes from a temporary browser, no clicks on the page', {
  skip:!process.env.FREE_CODE_TEST_NATIVE,timeout:85000
},async t=>{
  const {call,store}=await demo(t)
  const result=await call({capture:true,confirmed:true})
  assert.match(result.screenshot||'',/^data:image\/jpeg;base64,\/9j\//,result.warning)
  store.configure({permissions:{browser:'deny'}})
  await assert.rejects(call({capture:true,confirmed:true}))
})
