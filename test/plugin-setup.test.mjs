import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { catalog } from '../src/catalog.mjs'
import { API } from '../src/api.mjs'
import { openStore } from '../src/store.mjs'
import { setupLanguage, plans, pendingSetup } from '../src/setup/index.mjs'
import { prepareEditor, launchEditorSetup, installers } from '../src/setup/editors.mjs'
import { settings } from '../src/settings.mjs'
import { context } from '../src/assistant.mjs'

async function fixture(t,setup,seed={}) {
  const home=await mkdtemp(path.join(tmpdir(),'fc-plugin-'))
  const store=await openStore(home,seed)
  const api=new API(store,undefined,setup)
  const controller=new AbortController()
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true})})
  const events=[]
  const install=(id,extra={})=>api.stream({op:'install',id,...extra},event=>events.push(event),controller.signal)
  return {api,store,controller,install,events,home}
}

test('all plugins have an installation plan and built-ins never need network or changed permissions',async t=>{
  const {install,api,events}=await fixture(t)
  assert.deepEqual(Object.keys(plans).sort(),catalog.map(p=>p.id).sort())
  assert.equal(plans.image.bytes,903675609)
  assert.equal(Object.keys(plans.speech.byLanguage).length,17)
  assert.equal(plans.speech.byLanguage.ja,22477236)
  assert.equal(plans.speech.byLanguage.ru,22477236+63201294+4823)
  const config=api.state().config
  for (const id of ['navigator','quality','layout']) assert.ok(!api.state().installed.includes(id))
  for (const id of ['files','code','terminal','sound','navigator','quality']) {
    await install(id)
    assert.equal(events.at(-1).type,'installed')
    assert.ok(api.state().installed.includes(id))
  }
  assert.equal(api.state().components.terminal.component,'Node.js')
  assert.deepEqual(api.state().config,config)
  await assert.rejects(install('../bad'),/не найден/)
})

test('layout reuses a configured browser without activating other plugins or changing permissions',async t=>{
  const {home,api,store,install,events}=await fixture(t)
  const browserPath=path.join(home,'msedge.exe')
  await writeFile(browserPath,'fixture only')
  const config=store.configure({model:{model:'Tiny 1.5B'},paths:{browserPath}})
  assert.deepEqual(plans.layout,plans.web)
  await install('layout')
  assert.equal(events.at(-1).type,'installed')
  const state=api.state()
  assert.equal(state.components.layout.component,'Microsoft Edge')
  assert.ok(state.installed.includes('layout') && !state.installed.includes('web'))
  assert.deepEqual(state.config,config)
  assert.deepEqual(catalog.find(p=>p.id==='layout').tools[0].permissions,['read','browser','web','launch'])
})

test('setup publishes a single verified result and retains shared paths on uninstall',async t=>{
  const {api,store,install,events}=await fixture(t,async(id,options)=>{
    assert.equal(id,'video')
    assert.equal(options.language,'de')
    assert.equal(options.url,undefined)
    assert.ok(!api.state().installed.includes('video'))
    options.progress({phase:'download',component:'FFmpeg',percent:62})
    return {component:'FFmpeg',paths:{ffmpeg:'bundled-ffmpeg',ffprobe:'bundled-ffprobe'}}
  })
  await install('video',{locale:'de-DE',url:'https://example.invalid/',paths:{ffmpeg:'other'}})
  assert.equal(events[0].percent,62)
  assert.equal(events[1].installed.includes('video'),true)
  assert.equal(events[1].paths.ffmpeg,'bundled-ffmpeg')
  assert.equal(api.state().components.video.component,'FFmpeg')
  await api.call({op:'toggle',id:'video',enabled:false})
  assert.ok(!api.state().installed.includes('video'))
  assert.equal(store.config().paths.ffprobe,'bundled-ffprobe')
})

test('cancelled, failed and competing installs cannot leave a half-installed plugin or clobber settings',async t=>{
  let finish
  const {api,store,controller,install}=await fixture(t,async()=>new Promise(resolve=>{finish=resolve}))
  const pending=install('image')
  await assert.rejects(install('review'),/Дождитесь/)
  await assert.rejects(api.call({op:'toggle',id:'image',enabled:false}),/Дождитесь/)
  controller.abort()
  finish({backend:'native',paths:{git:'bad'}})
  await assert.rejects(pending,{name:'AbortError'})
  assert.ok(!api.state().installed.includes('image'))
  assert.equal(store.config().paths.git,'')
  const error=new API(store,undefined,async()=>{throw Error('offline')})
  await assert.rejects(error.call({op:'toggle',id:'image',enabled:true}),/offline/)
  assert.equal(error.transferring,false)
  assert.equal(error.state().components.image,undefined)
  const edit=new API(store,undefined,async()=>{
    store.configure({paths:{ffmpeg:'new-manual-choice'}})
    return {paths:{ffmpeg:'automatic'}}
  })
  await assert.rejects(edit.call({op:'toggle',id:'animation',enabled:true}),/Настройки изменились/)
  assert.equal(store.config().paths.ffmpeg,'new-manual-choice')
  assert.ok(!api.state().installed.includes('animation'))
  await assert.rejects(Promise.resolve().then(()=>store.installPlugin('image',{sdEngine:'bad'},{backend:'bad'})),/Stable Diffusion/)
  assert.equal(store.get('components'),undefined)
})

test('a late photo GPU failure can install a CPU renderer without changing Auto or overriding a manual device',async t=>{
  let installs=0
  const {store,install,api}=await fixture(t,async(id,{config})=>{
    installs++
    assert.equal(id,'image')
    assert.equal(config.paths.imageQuality,'photo')
    assert.equal(config.paths.imageDevice,'cpu')
    assert.equal(config.paths.sdEngine,'native')
    return {backend:'native',quality:'photo',engine:'cpu',device:'cpu',requestedDevice:'cpu',paths:{imageDevice:'cpu'}}
  })
  const useCPU=()=>install('image',{cpuFallback:true})
  const paths={sdEngine:'native',imageQuality:'photo',imageDevice:'auto'}
  const gpu={backend:'native',quality:'photo',engine:'directml',device:'gpu',requestedDevice:'auto'}
  await assert.rejects(useCPU(),/Настройки изменились/)
  store.installPlugin('image',paths,gpu)
  store.configure({paths:{imageDevice:'gpu'}})
  await assert.rejects(useCPU(),/Настройки изменились/)
  store.configure({paths:{imageDevice:'auto'}})
  await useCPU()
  assert.equal(store.config().paths.imageDevice,'auto')
  assert.deepEqual(api.state().components.image,{
    backend:'native',quality:'photo',engine:'cpu',device:'cpu',requestedDevice:'auto',fallback:'directml'
  })
  assert.equal(pendingSetup({tool:'image.generate',args:{}},store.config(),api.state().components,'ru'),null)
  await assert.rejects(useCPU(),/Настройки изменились/)
  assert.equal(installs,1)
})

test('a live local WebUI with a model is reused, taking precedence over downloads',async t=>{
  let hits=0
  const server=createServer((req,res)=>{
    hits++
    assert.equal(req.method,'GET')
    assert.equal(req.url,'/sdapi/v1/sd-models')
    res.end(JSON.stringify([{title:'local model'}]))
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const sdUrl='http://127.0.0.1:'+server.address().port
  const {api,store,controller,install}=await fixture(t,undefined,{paths:{sdUrl}})
  await install('image')
  assert.equal(hits,1)
  assert.equal(api.state().components.image.backend,'webui')
  assert.equal(api.state().config.paths.sdUrl,sdUrl)
  assert.equal(context(store,store.chats()[0],controller.signal).components.image.backend,'webui')
  await api.call({op:'toggle',id:'image',enabled:false})
  assert.ok(!api.state().installed.includes('image'))
  await api.call({op:'toggle',id:'image',enabled:true})
  assert.equal(hits,2)
})

test('editor plug-ins stage verified installers, require interactive launch and reject modified files',async t=>{
  const {home,store,controller}=await fixture(t)
  let downloaded=0,launched=0
  for (const id of ['roblox','unity']) {
    const status={component:plans[id].component,external:'https://example.invalid/'}
    const options={signal:controller.signal,windows:true,env:{},obtain:async spec=>{
      assert.equal(spec,installers[id])
      assert.match(spec.url,/^https:\/\/(setup\.rbxcdn\.com|public-cdn\.cloud\.unity3d\.com)\//)
      assert.match(spec.sha,/^[0-9a-f]{64}$/)
      downloaded++
    }}
    const result=await prepareEditor(id,status,options)
    assert.equal(result.launcher,'installer')
    assert.equal((await prepareEditor(id,{component:'installed'},options)).launcher,undefined)
    const offline=await prepareEditor(id,status,{...options,obtain:async()=>{throw Error('offline')}})
    assert.equal(offline.external,status.external)
    assert.equal(offline.launcher,undefined)
    const base=path.join(home,'runtime','packages')
    await mkdir(base,{recursive:true})
    await writeFile(path.join(base,installers[id].file),'modified')
    store.installPlugin(id,{},result)
    const launch=approved=>launchEditorSetup(store,id,approved,controller.signal,async()=>launched++)
    store.configure({permissions:{launch:'ask'}})
    await assert.rejects(launch(false),/разрешения/)
    await assert.rejects(launch(true),/контрольная сумма/)
    store.configure({permissions:{launch:'deny'}})
    await assert.rejects(launch(true),/разрешения/)
  }
  assert.equal(launched,0)
  assert.equal(downloaded,2)
})

test('legacy plugin profiles only request the runtime required for this action',()=>{
  const config=settings({})
  const need=(tool,output,components={})=>pendingSetup({tool,args:{output}},config,components,'ru')
  assert.equal(need('image.generate','a.png'),'image')
  assert.equal(need('image.draw','a.png'),null)
  assert.equal(need('image.generate','a.png',{image:{backend:'native'}}),null)
  assert.equal(need('animation.render','a.apng'),null)
  assert.equal(need('animation.render','a.mp4'),'animation')
  assert.equal(need('video.clip','a.mp4',{animation:{component:'FFmpeg'}}),null)
  assert.equal(need('speech.say','a.wav',{speech:{language:'en'}}),'speech')
  assert.equal(need('speech.say','a.wav',{speech:{language:'ru'}}),null)
  config.paths.sdUrl='http://127.0.0.1:8888'
  assert.equal(need('image.generate','a.png'),null)
})

test('migration in chat resumes the original message once without opening a second model turn', {
  skip:process.platform!=='win32' || process.arch!=='x64'
},async t=>{
  const {api,install,store,controller}=await fixture(t,async()=>({component:'Piper',language:'ru'}))
  store.set('installed',['files','code','speech'])
  const events=[]
  const query={op:'run',plain:true,locale:'ru',text:'Озвучь текст: привет',chat:store.chats()[0].id}
  await api.stream(query,e=>events.push(e),controller.signal)
  const offer=events.at(-1).message
  assert.equal(offer.detail.setup,true)
  assert.equal(offer.detail.plugin,'speech')
  await install('speech',{locale:'ru'})
  await api.stream({...query,resume:offer.seq},event=>{
    events.push(event)
    if(event.type==='approval') api.agent.approvals.decide(event.id,false)
  },controller.signal)
  assert.equal(events.filter(e=>e.message?.role==='user').length,1)
  assert.equal(events.filter(e=>e.message?.detail?.install).length,1)
  assert.equal(events.filter(e=>e.type==='approval').length,1)
})

test('an empty WebUI is not treated as an installed model and explicit engine choice is respected',async t=>{
  const server=createServer((req,res)=>res.end('[]'))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const sdUrl='http://127.0.0.1:'+server.address().port
  const {api,install}=await fixture(t,undefined,{paths:{sdUrl,sdEngine:'webui'}})
  await assert.rejects(install('image'),/WebUI/)
  assert.ok(!api.state().installed.includes('image'))
  assert.throws(()=>settings({paths:{sdEngine:'fake'}}))
  assert.equal(setupLanguage(settings({responseLanguage:'ru'}),'en'),'ru')
  assert.equal(setupLanguage(settings({responseLanguage:'custom',customLanguage:'Italian'}),'ru'),'it')
})

test('auto setup reuses an existing FFmpeg pair for animation and video', {skip:!process.env.FREE_CODE_MEDIA_TEST}, async t=>{
  const paths={ffmpeg:process.env.FFMPEG,ffprobe:process.env.FFPROBE}
  const {api,install}=await fixture(t,undefined,{paths})
  await install('video')
  await install('animation')
  const state=api.state()
  assert.equal(state.config.paths.ffmpeg,paths.ffmpeg)
  assert.equal(state.config.paths.ffprobe,paths.ffprobe)
  assert.equal(state.components.video.component,state.components.animation.component)
  assert.equal(state.components.video.component,'FFmpeg + FFprobe')
})

test('installer uses the Git executable it verified for local review', {skip:!process.env.FREE_CODE_TEST_NATIVE},async t=>{
  const {api,store,controller,install}=await fixture(t)
  await install('review')
  const ctx=context(store,store.chats()[0],controller.signal)
  assert.ok(path.isAbsolute(ctx.settings.git))
  assert.equal(api.state().components.review.component,'Git')
  const command=catalog.find(p=>p.id==='terminal').tools[0]
  const git=await command.run({command:'git',args:['--version']},ctx)
  assert.match(git.stdout,/git version/i)
  const node=await command.run({command:'node',args:['--version']},ctx)
  assert.equal(node.stdout.trim(),process.version)
})
