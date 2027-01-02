import path from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, realpath, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { inspectPackage, verifyArchives } from './update-archives.mjs'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const dist=path.join(root,'dist')
const verify = await realpath(await mkdtemp(path.join(tmpdir(),'free-code-release-')))
const app=path.join(verify,'Free Code')
const options={windowsHide:true,encoding:'utf8',timeout:120000}
const run=async()=>{
  const {startServer}=await import('./src/server.mjs')
  const {catalog}=await import('./src/catalog.mjs')
  const {verifyDual}=await import('./src/setup/dual-gpu.mjs')
  await verifyDual()
  const {resolve}=await import('node:path')
  const {createServer}=await import('node:http')
  const assert=(await import('node:assert/strict')).default
  const home=resolve('../clean')
  const webui=createServer((request,response)=>{
    assert.equal(request.url,'/sdapi/v1/sd-models')
    response.end(JSON.stringify([{title:'offline test fixture'}]))
  })
  await new Promise(resolve=>webui.listen(0,'127.0.0.1',resolve))
  const instance=await startServer({home,seed:{paths:{sdEngine:'webui',sdUrl:'http://127.0.0.1:'+webui.address().port}}})
  const api=async(op,params={})=>{
    const response=await fetch(instance.origin+'/api',{
      method:'POST',headers:{Authorization:'Bearer '+instance.token,'Content-Type':'application/json'},
      body:JSON.stringify({op,...params})
    })
    assert.equal(response.status,200)
    return response.json()
  }
  try{
    const state=await api('state')
    assert.equal(state.projects.length,1)
    assert.equal(state.chats.length,1)
    assert.equal(state.config.model.model,'')
    assert.equal(state.config.theme,'dark')
    assert.equal(state.config.responseLanguage,'auto')
    assert.equal(state.config.taskMode,'normal')
    assert.equal(state.config.effort,'medium')
    assert.equal(state.config.projectContext,true)
    assert.deepEqual(state.catalog.map(p=>p.id),catalog.map(p=>p.id))
    for (const id of ['telegram','navigator','quality','layout','lucide','reactbits','awesome','motion','shadcn','radix']) assert.ok(state.catalog.some(item=>item.id===id))
    assert.equal(state.config.quickSites,false)
    const version=JSON.parse(await (await import('node:fs/promises')).readFile('package.json','utf8')).version
    assert.equal(state.updates.currentVersion,version)
    assert.ok(state.updates.history.some(entry=>entry.version===version))
    assert.deepEqual(state.updates.whatsNew,[])
    assert.equal(state.updates.available,null)
    assert.equal(state.welcome,true)
    assert.equal(state.remote.cloud,null)
    assert.deepEqual(state.remote.profiles,[])
    assert.equal(state.config.routing.enabled,true)
    const selection=await api('recommendations')
    assert.ok(selection.hardware.ramBytes>0)
    assert.ok(selection.models.some(entry=>entry.projector))
    assert.ok(selection.models.some(entry=>entry.id==='phi-dml'))
    assert.ok(selection.diffusionSizes.photo.gpu>0)
    const disk=await api('labPlan',{kind:'disk',diskKey:'qwen3-30'})
    assert.equal(disk.sourceBytes,61079708647)
    assert.equal(disk.files.filter(f=>f.file.endsWith('.safetensors')).length,16)
    const media=await api('mediaCatalog')
    assert.ok(media.options.some(o=>o.role==='generateImage'))
    assert.ok(media.options.some(o=>o.role==='generateVideo'))
    assert.ok(media.options.some(o=>o.role==='tts'))
    assert.equal(media.entries.length,0)
    const library=await api('library')
    assert.deepEqual(library.registered,[])
    await api('dismissWelcome')
    assert.equal((await api('state')).welcome,false)
    for(const url of ['/','/app.mjs','/style.css','/mark.svg','/mark-black.svg','/app.ico','/languages.mjs','/i18n.mjs',
      '/plugin-strings.mjs','/preference-strings.mjs','/project-strings.mjs','/catalog-languages.mjs','/installer.mjs','/setup-strings.mjs',
      '/model-search.mjs','/model-nav.mjs','/benchmark.mjs','/project-check.mjs','/quality-ui.mjs',
      '/updates.mjs','/update-strings.mjs','/updates.css','/visitor.mjs','/visitor.css','/studio.mjs','/studio.css',
      '/cloud-mode.mjs','/cloud-catalog.mjs','/agent-output.mjs','/continuous-ui.mjs',
      '/model-lab.mjs','/model-folders.mjs','/disk-targets.mjs','/model-import.mjs','/model-media.mjs','/compare.mjs',
      '/design-sources-index.mjs','/design-sources-lib.mjs','/design-sources-licenses.mjs','/design-sources.mjs',
      '/models.css','/model-sizes.mjs','/model-setup.mjs','/model-strings.mjs',
      '/idea-code.png','/idea-site.png','/idea-image.png','/idea-video.png']){
      const response=await fetch(instance.origin+url)
      assert.ok(response.ok)
      assert.ok((await response.arrayBuffer()).byteLength>100)
    }
    await api('settings',{patch:{responseLanguage:'en',taskMode:'thoughtful',effort:'high'}})
    assert.equal((await api('state')).config.responseLanguage,'en')
    assert.equal((await api('state')).config.taskMode,'thoughtful')
    assert.equal((await api('state')).config.effort,'high')
    await api('toggle',{id:'sound',enabled:true})
    await api('toggle',{id:'image',enabled:true})
    assert.equal((await api('state')).components.image.backend,'webui')
    await api('settings',{patch:{permissions:{media:'allow',write:'allow'}}})
    for(const text of ['Сделай звук уведомления в demo.wav','Сгенерируй изображение куба 128×128 в cube.png']){
      const response=await fetch(instance.origin+'/stream',{
        method:'POST',headers:{Authorization:'Bearer '+instance.token,'Content-Type':'application/json'},
        body:JSON.stringify({op:'run',chat:state.chats[0].id,plain:true,text})
      })
      const events=(await response.text()).trim().split('\n').map(l=>JSON.parse(l))
      assert.ok(events.some(e=>e.message?.role==='tool'&&!e.message.detail.failed),text)
    }
    const files=await api('files',{project:state.projects[0].id})
    assert.deepEqual(files.map(f=>f.name).sort(),['cube.png','demo.wav'])
    console.log('Portable runtime verified',process.version,'·',state.catalog.length,'plugins · fresh DB · dark theme · language · modes · effort · model picker · PNG + WAV')
  }finally{webui.close();await instance.close()}
}

if (process.argv.includes('--archives') || process.argv.includes('--baseline-archives')) {
  const folder=process.argv.includes('--baseline-archives')?path.join(root,'.local','free-code-080-baseline'):dist
  try { await verifyArchives(folder,root,verify) }
  finally { await rm(verify,{recursive:true,force:true,maxRetries:3}) }
} else try {
  execFileSync(path.join(process.env.SystemRoot,'System32','tar.exe'),['-xf',path.join(dist,'Free-Code-win-x64.zip'),'-C',verify],options)
  const fixture = path.join(verify,'Installed','Free Code')
  const setup = path.join(dist,'Free-Code-Setup-x64.exe')
  const args = ['--verify',verify]
  const profile=path.join(verify,'profile')
  await mkdir(profile)
  await writeFile(path.join(profile,'chat.txt'),'keep')
  await writeFile(path.join(verify,'.check-setup'),'test')
  await mkdir(path.join(verify,'Desktop'))
  const existing=path.join(verify,'Desktop','Free Code.lnk')
  await writeFile(existing,'belongs to another copy')
  const opts={...options,cwd:verify,env:{...process.env,FREE_CODE_HOME:profile}}
  execFileSync(setup,args,opts)
  assert.equal(await readFile(existing,'utf8'),'belongs to another copy')
  execFileSync(path.join(fixture,'node.exe'),['--check','src/start.mjs'],{...opts,cwd:fixture})
  for(const [name,file] of [['Desktop','Free Code (Windows).lnk'],['Menu','Free Code.lnk']]){
    const shortcut=await readFile(path.join(verify,name,file))
    assert.equal(shortcut.readUInt32LE(0),0x4c)
  }
  const installer=await readFile(setup)
  assert.equal(installer.toString('ascii',0,2),'MZ')
  const zip=await readFile(path.join(dist,'Free-Code-win-x64.zip'))
  assert.ok(installer.includes(zip),'Setup must embed this exact portable release')
  for(const file of ['Free Code.exe','src/start.mjs','public/app.ico','package.json','LICENSE','windows/dual/NOTICE.txt']){
    assert.deepEqual(await readFile(path.join(app,file)),await readFile(path.join(fixture,file)),file)
  }
  // Existing versions update in place. Unknown user files must survive.
  execFileSync(setup,args,opts)
  // The update handoff waits for this installation's process without killing it.
  // A foreign live process must be rejected before touching the installation.
  assert.throws(()=>execFileSync(setup,['--verify-update',verify,String(process.pid)],{...opts,stdio:'ignore'}),e=>e.status===1)
  for (const pid of ['0','-1','not-a-pid']) {
    assert.throws(()=>execFileSync(setup,['--verify-update',verify,pid],{...opts,stdio:'ignore'}),e=>e.status===2)
  }
  const shortcut=path.join(verify,'Desktop','Free Code (Windows).lnk')
  const shortcutBefore=await readFile(shortcut)
  const running=spawn(path.join(fixture,'node.exe'),['-e','setTimeout(()=>{},1800)'],{...opts,stdio:'ignore'})
  const exited=once(running,'exit')
  await once(running,'spawn')
  const updateArgs=['--verify-update',verify,String(running.pid)]
  execFileSync(setup,updateArgs,opts)
  assert.equal((await exited)[0],0)
  assert.deepEqual(await readFile(shortcut),shortcutBefore,'Update preserves the existing desktop shortcut')
  await rm(shortcut)
  execFileSync(setup,updateArgs,opts)
  await assert.rejects(readFile(shortcut),{code:'ENOENT'})
  assert.equal(await readFile(path.join(profile,'chat.txt'),'utf8'),'keep')
  const remove=path.join(verify,'Remove.exe')
  await copyFile(path.join(fixture,'Uninstall.exe'),remove)
  const note=path.join(fixture,'user-project.txt')
  await writeFile(note,'keep')
  assert.throws(()=>execFileSync(setup,updateArgs,{...opts,stdio:'ignore'}),e=>e.status===1)
  for(const exe of [setup,remove]) assert.throws(()=>execFileSync(exe,args,{...opts,stdio:'ignore'}),e=>e.status===1)
  assert.equal(await readFile(note,'utf8'),'keep')
  await rm(note)
  execFileSync(remove,args,opts)
  await assert.rejects(readdir(fixture),{code:'ENOENT'})
  assert.deepEqual(await readdir(path.join(verify,'Menu')),[])
  assert.deepEqual(await readdir(path.join(verify,'Desktop')),['Free Code.lnk'])
  assert.equal(await readFile(existing,'utf8'),'belongs to another copy')
  assert.equal(await readFile(path.join(profile,'chat.txt'),'utf8'),'keep')
  console.log('Offline Setup verified · install, PID handoff, shortcut retention, unknown-file guard, uninstall and profile retention OK')
  await inspectPackage(app,root)
  const launcher=await readFile(path.join(app,'Free Code.exe'))
  assert.equal(launcher.toString('ascii',0,2),'MZ')
  assert.equal(launcher.readUInt32LE(launcher.readUInt32LE(0x3c)),0x4550)
  assert.equal(launcher.readUInt16LE(launcher.readUInt32LE(0x3c)+24+68),2)
  const out=execFileSync(path.join(app,'node.exe'),['--input-type=module','-e','await ('+run.toString()+')()'],{...options,cwd:app})
  console.log(out.trim())
} finally { await rm(verify,{recursive:true,force:true,maxRetries:3}) }
