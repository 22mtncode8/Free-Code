// Run only with node.exe from an isolated --verify installation. Never resolve
// the developer's or user's default app profile, even when called manually.
import assert from 'node:assert/strict'
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'

const [mode,expected,target,sha]=process.argv.slice(2)
const root=await realpath(process.cwd())
const temp=dirname(dirname(root))
assert.equal(root,join(temp,'Installed','Free Code'))
assert.equal(dirname(temp),await realpath(tmpdir()))
assert.ok(basename(temp).startsWith('free-code-release-'))
assert.equal(await readFile(join(temp,'.check-setup'),'utf8'),'test')
assert.equal(await realpath(process.execPath),join(root,'node.exe'))
assert.equal(JSON.parse(await readFile(join(root,'package.json'),'utf8')).version,expected)
const home=join(temp,'Чистый профиль')
const moduleAt=name=>import(pathToFileURL(join(root,'src',name)))
const {openStore}=await moduleAt('store.mjs')
const store=await openStore(home,{responseLanguage:'ru',permissions:{shell:'deny'}})
try {
  const project=store.projects()[0],chat=store.chats()[0]
  assert.equal(dirname(dirname(project.root)),home)
  const note=join(project.root,'Ручная правка.txt')
  const model=join(home,'local-test.bin')
  if(mode==='prepare') {
    await writeFile(note,'мой проект',{flag:'wx'})
    await writeFile(model,'fixture only',{flag:'wx'})
    store.set('installed',['files','code','desktop'])
    store.add(chat.id,'user','Сохраните меня')
    await writeFile(join(temp,'snapshot.json'),JSON.stringify({chat:chat.id,project:project.id}),{flag:'wx'})
  } else {
    assert.equal(mode,'verify')
    assert.deepEqual(JSON.parse(await readFile(join(temp,'snapshot.json'),'utf8')),{chat:chat.id,project:project.id})
    assert.equal(store.messages(chat.id).at(-1).content,'Сохраните меня')
    assert.equal(store.config().permissions.shell,'deny')
    assert.equal(store.config().responseLanguage,'ru')
    assert.deepEqual(store.get('installed'),['files','code','desktop'])
    assert.equal(await readFile(note,'utf8'),'мой проект')
    assert.equal(await readFile(model,'utf8'),'fixture only')
    assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  }
  if(mode==='prepare' && expected==='0.7.2') {
    const {Updates}=await moduleAt('updates.mjs')
    const name='Free-Code-Setup-x64.exe',sums='SHA256SUMS.txt'
    const bytes=await readFile(join(temp,'target.exe'))
    assert.equal(createHash('sha256').update(bytes).digest('hex'),sha)
    const data=Buffer.from(sha+'  '+name+'\n')
    // --verify uses Installed/ instead of Programs/. Model only the standard
    // folder marker and release feed, exercise the actual old update service.
    const marker=join(temp,'Programs','Free Code')
    await mkdir(marker,{recursive:true})
    await copyFile(join(root,'free-code.install'),join(marker,'free-code.install'))
    const repo='https://github.com/22mtncode8/Free-Code/releases/'
    const tag='v'+target,base=repo+'download/'+tag+'/'
    const feed={tag_name:tag,html_url:repo+'tag/'+tag,draft:false,prerelease:false,assets:[name,sums].map(file=>({
      name:file,state:'uploaded',size:file===name?bytes.length:data.length,browser_download_url:base+file
    }))}
    const saved=join(temp,'handoff.exe')
    const updates=new Updates(store,{root:marker,localAppData:temp,request:async url=>{
      if(url.endsWith('/latest')) return Response.json(feed)
      assert.ok([base+name,base+sums].includes(url))
      return Object.defineProperty(new Response(url===base+name?bytes:data),'url',{value:url})
    },launch:async(file,args)=>{
      assert.deepEqual(args,['--update',String(process.pid)])
      assert.ok(resolve(file).startsWith(home+'\\'))
      await copyFile(file,saved)
    }})
    assert.ok((await updates.check()).canInstall)
    assert.ok((await updates.install()).launched)
    assert.equal(createHash('sha256').update(await readFile(saved)).digest('hex'),sha)
  }
} finally { store.close() }
