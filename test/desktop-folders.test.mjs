import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Assistant } from '../src/assistant.mjs'
import { desktop } from '../src/plugins/workbench/desktop.mjs'
import { defaults } from '../src/settings.mjs'
import { shortcut } from '../src/shortcuts.mjs'

test('folder commands identify the project and Windows Desktop separately', () => {
  assert.deepEqual(shortcut('открой папку bin на моем рабочем столе'),
    {tool:'desktop.openFolder',args:{path:'@desktop/bin'}})
  assert.deepEqual(shortcut('Открой мне папку C:\\Users\\Me\\bin').args, {path:'C:\\Users\\Me\\bin'})
  assert.deepEqual(shortcut('Перетащи папку «Мой сайт» на рабочем столе в папку архив'),
    {tool:'desktop.moveFolder',args:{path:'@desktop/Мой сайт',destination:'архив'}})
  assert.deepEqual(shortcut('move folder src to my desktop').args,{path:'src',destination:'@desktop'})
  assert.deepEqual(shortcut('Перенеси папку bin с рабочего стола в архив').args,{path:'@desktop/bin',destination:'архив'})
  for (const text of ['Как открыть папку bin?', 'Не перемести папку bin в src', 'Открой папку bin и запусти файл']) {
    assert.equal(shortcut(text),null)
  }
})

test('opening skips ask, moving always asks and explicit denials still block both', async () => {
  const config = {...defaults,mode:'agent',permissions:{read:'allow',write:'allow',remove:'allow',launch:'allow'}}
  const tools=desktop.tools.map(tool=>tool.name==='desktop.openFolder'?{...tool,run:args=>args}:tool)
  const agent = new Assistant({config:()=>config,get:()=>['desktop'],skills:()=>[]},[{...desktop,tools}])
  const ctx = {signal:new AbortController().signal,root:'project',settings:config.paths}
  const open=shortcut('Открой папку bin на моём рабочем столе')
  for (const setting of ['allow','ask']) {
    config.permissions.read=config.permissions.launch=setting
    const call = shortcut('Перемести папку bin в архив'), events = []
    assert.deepEqual(await agent.execute(open,ctx,event=>assert.equal(event.type,'working')),open.args)
    await assert.rejects(agent.execute(call,ctx,event=>{
      events.push(event)
      if (event.type==='approval') agent.approvals.decide(event.id,false)
    }), /отклонили/)
    assert.deepEqual(events.map(event=>event.call),[call])
  }
  config.permissions.launch='deny'
  await assert.rejects(agent.execute(open,ctx,()=>assert.fail()), /недоступен/)
  config.permissions.remove='deny'
  await assert.rejects(agent.execute(shortcut('Перемести папку bin в архив'),ctx,()=>assert.fail()), /недоступен/)
})

test('moves a folder with its contents and rejects collisions, links, traversal and self moves', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(),'free-code-folder-')))
  t.after(()=>rm(base,{recursive:true,force:true}))
  const root=join(base,'project'), desk=join(base,'My Desktop')
  await mkdir(join(desk,'bin','child'),{recursive:true})
  await mkdir(join(root,'archive','bin'),{recursive:true})
  await writeFile(join(desk,'bin','test.txt'),'test')
  await symlink(desk,join(root,'link'),'junction')
  const moves=[]
  const ctx={root,home:join(base,'app'),signal:new AbortController().signal,desktopGuard:{
    async command(request) {
      if (request.action==='desktopPath') return {path:desk}
      assert.equal(request.action,'moveFolder')
      moves.push(request)
      await rename(request.source,request.target)
    }
  }}
  const run=desktop.tools.find(tool=>tool.name==='desktop.moveFolder').run
  for (const [path,destination] of [['@desktop/bin','archive'],['link/bin','.'],['../My Desktop/bin','.'],
    ['@desktop/bin','@desktop/bin/child'],['@desktop','.'],['.','@desktop'],['@desktop/bin/test.txt','.']]) {
    await assert.rejects(run({path,destination},ctx))
  }
  assert.equal(moves.length,0)
  await run({path:'@desktop/bin',destination:'.'},ctx)
  assert.equal(await readFile(join(root,'bin','test.txt'),'utf8'),'test')
  assert.equal(moves.length,1)
})
