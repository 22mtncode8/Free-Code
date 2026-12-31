import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {openStore} from '../src/store.mjs'
import {createForge,forgeForAgent} from '../src/forge/index.mjs'
import {remote,repository} from '../src/forge/remote.mjs'

const sha='a'.repeat(40),next='b'.repeat(40),tree='c'.repeat(40),blob='d'.repeat(40),last='e'.repeat(40)
const token='only-in-test-1234'
const reply=(data,status=200)=>Response.json(data,{status})
const encoded=content=>({encoding:'base64',content:Buffer.from(content).toString('base64')})
const site={action:'preview',kind:'pages',message:'Publish',paths:['web/index.html','web/main.css'],folder:'web'}
const commit={action:'preview',kind:'commit',message:'Edit',paths:['web/index.html'],branch:'main'}

async function fixture(t,service='github',{seal=null}={}) {
  const home=await mkdtemp(path.join(tmpdir(),'fc-forge-'))
  const store=await openStore(home)
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true,maxRetries:3})})
  const {root,id:project}=store.projects()[0]
  await mkdir(path.join(root,'web'))
  for(const [name,content] of Object.entries({'web/index.html':'<p>New</p>','web/main.css':'body{}','.env':'private','ignored.md':'draft'}))
    await writeFile(path.join(root,name),content)
  const github=service==='github'
  const name=github?'user/repo':'group/team/repo'
  const prefix=github?'https://api.github.com/repos/user/repo':'https://gitlab.com/api/v4/projects/group%2Fteam%2Frepo'
  const state={head:sha,private:false,errors:false,extra:false,hasPages:false}
  const requests=[]
  const request=async (url,{method,headers,body,redirect})=>{
    const route=url.slice(prefix.length)
    const data=body?JSON.parse(body):null
    requests.push({url,route,method,headers,redirect,data})
    if(state.errors)return reply({token},403)
    if(route==='') return reply({id:42,full_name:name,path_with_namespace:name,private:state.private,
      visibility:state.private?'private':'public',default_branch:'main'})
    if(method==='GET') {
      if(route.endsWith('/branches/main'))return reply({name:'main',commit:{id:state.head,sha:state.head}})
      if(route.includes('/branches?'))return reply([{name:'main',commit:{id:state.head,sha:state.head}}])
      if(route.endsWith('/branches/free-code-pages') || route.endsWith('/branches/feature%2Fsite'))return reply({},404)
      if(route==='/pages')return state.hasPages?
        reply(github?{source:{branch:'free-code-pages',path:'/'},html_url:'https://user.github.io/repo/',status:'building'}:
          {deployments:[],url:'https://repo-abc.gitlab.io/'}):reply({},404)
      if(route.startsWith('/git/trees/') || route.startsWith('/repository/tree?')){
        const entries=[{path:'web/index.html',mode:'100644',type:'blob',sha:blob,id:blob}]
        if(state.extra) entries.push({path:'free-code-site/other.html',mode:'100644',type:'blob',sha:blob,id:blob})
        return reply(github?{tree:entries,sha:tree}:entries)
      }
      if(route.includes('/contents/')||route.includes('/repository/files/'))
        return reply({...encoded('Old'),type:'file',last_commit_id:last})
    }
    if(route==='/git/blobs')return reply({sha:blob})
    if(route==='/git/trees')return reply({sha:tree})
    if(route==='/git/commits')return reply({sha:next})
    if(route.startsWith('/git/refs'))return reply({object:{sha:next}})
    if(route==='/pages'){state.hasPages=true;return reply({})}
    if(route==='/repository/commits'){state.hasPages=true;return reply({id:next})}
    return reply({},500)
  }
  const action=createForge({request,seal})
  const run=(input,signal)=>action(store,{project,...input},signal)
  const apply=({repository,branch,ticket},extra={})=>run({action:'submit',repository,branch,ticket,approved:true,...extra})
  const connect=()=>run({action:'connect',service,repository:name,token})
  await connect()
  return {run,apply,connect,store,root,project,requests,state,edits:()=>requests.filter(r=>r.method!=='GET')}
}

test('GitHub Pages is an orphan deployment branch containing only the reviewed site and .nojekyll',async t=>{
  const {run,apply,edits,requests}=await fixture(t)
  const plan=await run(site)
  assert.deepEqual(plan.files.map(f=>f.target),['index.html','main.css','.nojekyll'])
  assert.equal(plan.branch,'free-code-pages')
  assert.equal(edits().length,0)
  await assert.rejects(apply(plan,{approved:false}),/Подтвердите/)
  await assert.rejects(apply(plan,{branch:'main'}),/Подтвердите/)
  assert.equal(edits().length,0)
  const result=await apply(plan)
  assert.equal(result.pages.url,'https://user.github.io/repo/')
  assert.equal(result.pages.status,'building')
  const rows=edits()
  assert.equal(rows.length,7)
  assert.equal(rows[3].data.base_tree,undefined)
  assert.deepEqual(rows[4].data.parents,[])
  assert.deepEqual(rows[5].data,{ref:'refs/heads/free-code-pages',sha:next})
  assert.deepEqual(rows[6].data,{source:{branch:'free-code-pages',path:'/'}})
  await assert.rejects(apply(plan),/Подтвердите/)
  for(const r of requests) {
    assert.ok(r.url.startsWith('https://api.github.com/repos/user/repo'))
    assert.equal(r.headers.Authorization,'Bearer '+token)
    assert.equal(r.redirect,'error')
    assert.ok(!JSON.stringify(r.data).includes(token))
  }
})

test('GitHub commit preserves the original tree, refuses force pushes, supports inspection and a new branch',async t=>{
  const f=await fixture(t)
  assert.equal((await f.run({action:'status'})).head,sha)
  assert.equal((await f.run({action:'read',path:'web/index.html'})).content,'Old')
  const plan=await f.run(commit)
  assert.equal(plan.files[0].action,'update')
  await f.apply(plan)
  assert.equal(f.edits()[1].data.base_tree,tree)
  assert.deepEqual(f.edits()[2].data.parents,[sha])
  assert.deepEqual(f.edits()[3].data,{force:false,sha:next})
  const feature=await f.run({...commit,branch:'feature/site'})
  assert.equal(feature.baseHead,sha)
  await f.apply(feature)
  assert.equal(f.edits().at(-1).data.ref,'refs/heads/feature/site')
})

test('GitLab commits selected files as a batch and protects updates with last_commit_id',async t=>{
  const f=await fixture(t,'gitlab')
  await f.apply(await f.run(commit))
  assert.equal(f.edits().length,1)
  const body=f.edits()[0].data
  assert.equal(body.actions[0].last_commit_id,last)
  assert.equal(body.actions[0].action,'update')
  assert.equal(body.force,undefined)
  assert.equal(body.actions[0].encoding,'base64')
  assert.ok(f.requests.every(r=>r.headers['PRIVATE-TOKEN']===token && r.url.startsWith('https://gitlab.com/api/v4/projects/group%2Fteam%2Frepo')))
})

test('GitLab Pages runs a fixed job on the dedicated deployment branch and never stages unrelated assets',async t=>{
  const f=await fixture(t,'gitlab')
  f.state.extra=true
  await assert.rejects(f.run(site),/другие файлы/)
  f.state.extra=false
  const plan=await f.run(site)
  assert.match(plan.files.at(-1).generated,/publish: free-code-site/)
  const result=await f.apply(plan)
  assert.equal(result.pages.url,'https://repo-abc.gitlab.io/')
  const body=f.edits()[0].data
  assert.equal(body.branch,'free-code-pages')
  assert.equal(body.start_sha,sha)
  assert.deepEqual(body.actions.map(a=>a.file_path),['free-code-site/index.html','free-code-site/main.css','.gitlab-ci.yml'])
})

test('preview ticket binds the connection, permitted files, remote head and current access',async t=>{
  const f=await fixture(t)
  let plan=await f.run(commit)
  f.state.head=next
  await assert.rejects(f.apply(plan),/изменились/)
  plan=await f.run(commit)
  await writeFile(path.join(f.root,'web','index.html'),'Another revision')
  await assert.rejects(f.apply(plan),/изменились/)
  plan=await f.run(commit)
  await f.connect()
  await assert.rejects(f.apply(plan),/Подтвердите/)
  plan=await f.run(commit)
  f.store.configure({permissions:{web:'deny'}})
  await assert.rejects(f.apply(plan),/интернет/)
  assert.equal(f.edits().length,0)
})

test('no secrets in API metadata, drafts, errors, project lists or stored session profiles',async t=>{
  const f=await fixture(t)
  const data=await f.run({action:'info'})
  assert.equal(data.persistent,false)
  assert.equal(f.store.get('repository:'+f.project),undefined)
  assert.ok(!JSON.stringify(data).includes(token))
  assert.ok(!(await f.run({action:'local'})).includes('.env'))
  await assert.rejects(f.run({...commit,paths:['.env']}),/конфиденциальный/)
  await assert.rejects(f.run({...commit,paths:['../index.html']}))
  await assert.rejects(f.run({...commit,paths:['web\\index.html']}))
  await assert.rejects(f.run({...commit,branch:'test..name'}))
  await assert.rejects(f.run({...site,paths:['web/main.css']}),/index.html/)
  const result=await f.run({...site,action:'draft'})
  assert.equal(result.submitted,false)
  assert.ok(!JSON.stringify(result).includes(token))
  await writeFile(path.join(f.root,'web','index.html'),token)
  await assert.rejects(f.run(commit),/секретные/)
  f.state.private=true
  await assert.rejects(f.run(site),/публичный/)
  f.state.errors=true
  await assert.rejects(f.run({action:'status'}),e=>!e.message.includes(token) && e.message.includes('403'))
  assert.equal(f.edits().length,0)
  await f.run({action:'disconnect'})
  assert.equal((await f.run({action:'info'})).profile,null)
})

test('the agent cannot invoke connection or publication operations even with fabricated approval',async t=>{
  const {store,project}=await fixture(t)
  for(const action of ['connect','disconnect','preview','submit','local'])
    await assert.rejects(forgeForAgent(store,project,{action,approved:true}),/Недопустимое/)
  // Exercise the real plugin registration and assistant scope too. Neither
  // a direct tool request nor a nested payload can reach the trusted UI API.
  const {API}=await import('../src/api.mjs')
  const {context}=await import('../src/assistant.mjs')
  const api=new API(store)
  api.toggle('review',true)
  store.configure({permissions:{read:'allow',web:'allow'}})
  const signal=AbortSignal.timeout(10000)
  const ctx=context(store,store.chats()[0],signal)
  const call={tool:'review.repository',args:{action:'submit',approved:true,repository:'user/repo',ticket:'fake',branch:'main'}}
  await assert.rejects(api.agent.execute(call,ctx,()=>{}),/Недопустимое/)
  await assert.rejects(api.agent.execute({...call,args:{action:'status'}},ctx,()=>{}),/подключите/)
  assert.equal((await api.call({op:'forge',action:'info',project},signal)).profile,null)
})

test('persistent mode stores only a sealed credential bound to the exact destination',async t=>{
  const f=await fixture(t,'github',{seal:async (seal,value,profile)=>{
    assert.equal(profile.base,'https://api.github.com/repos/user/repo')
    assert.equal(value,seal?token:'sealed')
    return seal?'sealed':token
  }})
  assert.equal((await f.run({action:'status'})).head,sha)
  const stored=f.store.get('repository:'+f.project)
  assert.equal(stored.sealed,'sealed')
  assert.ok(!JSON.stringify(stored).includes(token))
})

test('fixed service allowlist, redirect refusal and transport errors',async()=>{
  for(const s of ['https://evil.example/x/a','user/repo?secret','a/../b','https://github.com.evil.example/user/repo','git@host:x/y'])
    assert.throws(()=>repository('github',s))
  const profile=repository('github','https://github.com/test/repo.git')
  assert.equal(profile.name,'test/repo')
  const client=remote(profile,token,new AbortController().signal,()=>{},async(_,opts)=>{
    assert.equal(opts.redirect,'error')
    throw Error('mock '+token)
  })
  await assert.rejects(client.info(),e=>!e.message.includes(token))
})

test('repository controls, approval warnings and browser drafts follow every interface language',async()=>{
  const {languages}=await import('../public/languages.mjs')
  const {setLanguage,t}=await import('../public/i18n.mjs')
  const {forgeStrings}=await import('../public/forge-strings.mjs')
  const locales=languages.filter(([,,name])=>name)
  assert.equal(new Set(forgeStrings.map(row=>row[0])).size,forgeStrings.length)
  for(const [i,[language]] of locales.entries()) {
    setLanguage({responseLanguage:language})
    for(const row of forgeStrings) {
      assert.equal(row.length,locales.length)
      assert.ok(row[i].trim())
      assert.equal(t(row[0]),row[i],language+' '+row[0])
    }
    const prompt=forgeStrings.find(r=>r[0].includes('{repo}'))
    assert.equal(t(prompt[0]).split('{repo}').length,2)
  }
  setLanguage({responseLanguage:'ru'})
})
