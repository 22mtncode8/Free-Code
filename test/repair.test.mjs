import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, realpath, rm, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { paths } from '../src/paths.mjs'
import { settings } from '../src/settings.mjs'
import { plugins, restore } from '../src/plugins/development.mjs'
import { collectProject } from '../src/project-context.mjs'
import { repair } from '../src/repair.mjs'

const edit=plugins.find(p=>p.id==='code').tools.find(t=>t.name==='code.edit')
const patch=(path='sum.mjs',before='a-b',after='a+b')=>JSON.stringify({tool:'code.edit',args:{path,before,after}})

async function fixture(t,opts={}) {
  const home=await realpath(await mkdtemp(path.join(tmpdir(),'free-code-repair-')))
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}))
  const root=await paths(home).folder('projects/sample',true)
  const controller=new AbortController()
  const ctx={root,home,projectId:'sample',chatId:'example',signal:controller.signal,settings:{},...paths(root)}
  const config=settings({taskMode:'fix',model:{model:'fixture'},effort:'low',...opts})
  const calls=[],history=[],prompts=[],collects=[]
  const fixture={
    config,question:'Fix the sum in sum.mjs',ctx,controller,calls,history,prompts,collects,
    add:async(name,text)=>writeFile(await ctx.output(name),text),
    save:(role,text,details)=>history.push({role,text,...details}),
    send:event=>assert.equal(event.type,'working'),
    collect:async text=>{ collects.push(text); return collectProject(ctx,config,text) },
    execute:async(call,internal)=>{
      calls.push(call.tool)
      if (internal) {
        assert.ok(internal.permissions.includes('read'))
        if (call.tool==='code.test') assert.ok(internal.permissions.includes('shell'))
        return internal.run(call.args,ctx)
      }
      assert.equal(call.tool,'code.edit')
      return edit.run(call.args,ctx)
    },
    generate:async(model,messages,onChunk,signal)=>{
      assert.equal(signal,ctx.signal)
      assert.equal(model.model,'fixture')
      prompts.push(messages[1].content)
      return messages[0].content.includes('code.edit') ? fixture.proposal : '{}'
    },
    proposal:patch(),
    localize:async text=>'translated '+text
  }
  await fixture.add('sum.mjs','export const sum=(a,b)=>a-b')
  return fixture
}

async function failing(t,opts) {
  const f=await fixture(t,opts)
  await f.add('sum.test.mjs',"import { test } from 'node:test'; import {sum} from './sum.mjs'; test('addition',()=>{if(sum(2,1)!==3)throw Error('wrong sum')})")
  return f
}

test('repair preserves the task and visual evidence ahead of long attachment text',async t=>{
  const f=await fixture(t,{model:{model:'fixture',context:4096}})
  f.question='Fix the visual alignment. '+'x'.repeat(1150)+' END OF TASK'
  f.attachments='\n\n'+'other notes '.repeat(1900)
  f.visual='\n\nVisual observations: button overlaps title'
  f.proposal='{}'
  await repair(f)
  assert.match(f.prompts[0],/END OF TASK/)
  assert.match(f.prompts[0],/button overlaps title/)
  assert.match(f.prompts[0],/a-b/)
})

test('repair does not use a partial task when evidence exhausts the model context',async t=>{
  const f=await fixture(t,{model:{model:'fixture',context:2048}})
  f.question='x'.repeat(4000)
  await repair(f)
  assert.equal(f.prompts.length,0)
  assert.ok(!f.calls.includes('code.edit'))
  assert.match(f.history.at(-1).repair.stopped,/контекст/)
})

test('failed test feeds the model, exact edit is reversible, reinspection and a real rerun pass',async t=>{
  const f=await failing(t)
  await repair(f)
  assert.deepEqual(f.calls,['code.inspect','code.test','code.edit','code.inspect','code.test'])
  assert.match(f.collects[0],/wrong sum/)
  assert.match(f.prompts[0],/wrong sum/)
  assert.match(f.prompts.at(-1),/PASS node --test/)
  assert.deepEqual(f.history.filter(h=>h.tool==='code.test').map(h=>h.failed),[true,false])
  const change=f.history.find(h=>h.tool==='code.edit')
  assert.equal(change.path,'sum.mjs')
  assert.ok(change.revision)
  assert.match(f.history.at(-1).text,/translated .*\n\n✎ sum\.mjs\n✓ node --test/)
  assert.deepEqual(f.history.at(-1).repair.paths,['sum.mjs'])
  await restore(f.ctx,change.revision)
  assert.match(await readFile(await f.ctx.input('sum.mjs'),'utf8'),/a-b/)
})

test('passing tests still allow an independent functional fix',async t=>{
  const f=await fixture(t)
  await f.add('ok.test.mjs',"import {test} from 'node:test';test('known case',()=>{})")
  await repair(f)
  assert.match(f.prompts[0],/PASS/)
  assert.deepEqual(f.calls,['code.inspect','code.test','code.edit','code.inspect','code.test'])
})

test('no executable checks, missing runner or missing project context stay unverified',async t=>{
  const f=await fixture(t)
  await repair(f)
  assert.match(f.history.at(-1).text,/проверки не найдены/)
  assert.deepEqual(f.calls,['code.inspect','code.edit','code.inspect'])
  const game=await fixture(t,{projectContext:false})
  await game.add('default.project.json','{}')
  await repair(game)
  assert.deepEqual(game.calls,['code.inspect'])
  assert.match(game.history.at(-1).text,/npm run playtest/)
  assert.equal(game.history[0].skipped,true)
})

test('model cannot dispatch a command, change tests or configuration, or patch unseen content',async t=>{
  const f=await fixture(t)
  const forbidden=['sum.test.mjs','test/example.js','src/Tests/Jump.cs','src/TestJump.cs','src/test_score.py','__tests__/move.js','src/move.spec.ts','package.json','vite.config.mjs']
  f.collect=async()=>({text:'a-b',files:[...forbidden,'sum.mjs']})
  for (const raw of [...forbidden.map(p=>patch(p)),patch('unread.js'),patch('sum.mjs','unseen'),patch('sum.mjs','a-b','process.exit(0)'),
    '{"tool":"terminal.run","args":{"command":"node --version"}}',patch()+patch()]) {
    f.proposal=raw
    await repair(f)
    assert.match(f.history.at(-1).text,/отклонено/)
  }
  assert.ok(f.calls.every(c=>c==='code.inspect'))
})

test('repair rounds and total actions are capped, including verification',async t=>{
  const f=await failing(t,{steps:2})
  await repair(f)
  assert.deepEqual(f.calls,['code.inspect','code.test'])
  assert.match(f.history.at(-1).text,/Недостаточно/)
  const retry=await failing(t,{effort:'medium',steps:5})
  const generate=retry.generate
  retry.generate=async(...args)=>{
    retry.proposal=retry.collects.length===1 ? patch('sum.mjs','a-b','a*b') : patch('sum.mjs','a*b')
    return generate(...args)
  }
  await repair(retry)
  assert.equal(retry.collects.length,2)
  assert.equal(retry.calls.filter(c=>c==='code.edit').length,2)
  assert.equal(retry.calls.filter(c=>c==='code.test').length,3)
  assert.match(retry.history.at(-1).text,/✓ node --test/)
})

test('remaining actions after creation cannot be reused or exceed the configured budget',async t=>{
  const f=await failing(t)
  await repair({...f,remainingActions:0})
  assert.deepEqual(f.calls,[])
  assert.deepEqual(f.collects,[])
  assert.deepEqual(f.prompts,[])
  assert.match(f.history.at(-1).text,/лимит действий.*пропущены/)
  assert.deepEqual(f.history.at(-1).repair.checks,[])
  for (const [steps,remainingActions] of [[10,2],[1,30]]) {
    const limited=await failing(t,{steps})
    await repair({...limited,remainingActions})
    assert.deepEqual(limited.calls,['code.inspect','code.test'])
    assert.equal(limited.collects.length,0)
    assert.match(limited.history.at(-1).text,/✗ node --test/)
    assert.match(limited.history.at(-1).text,/wrong sum/)
  }
})

test('a fabricated success cannot replace missing, failed or inconclusive checks',async t=>{
  const empty=await fixture(t)
  const failed=await failing(t)
  const game=await fixture(t)
  await game.add('index.html','<canvas></canvas>')
  const execute=game.execute
  game.execute=async(call,internal)=>call.tool==='code.playtest'
    ? {ok:null,summary:'No frame change observed.'} : execute(call,internal)
  for (const [f,expected,reason] of [[empty,null,/проверки не найдены/],[failed,false,/wrong sum/],[game,null,/No frame change observed/]]) {
    const prompts=[]
    f.generate=async(_,messages)=>{
      prompts.push(messages[0].content)
      return messages[0].content.includes('code.edit') ? '{}' : 'Все тесты успешно пройдены.'
    }
    f.localize=async text=>{
      assert.doesNotMatch(text,/wrong sum|No frame change|node --test/)
      return 'Localized verdict'
    }
    await repair(f)
    const answer=f.history.at(-1)
    assert.equal(prompts.length,1)
    assert.match(answer.text,/^Localized verdict/)
    assert.doesNotMatch(answer.text,/Все тесты успешно пройдены|✓/)
    assert.match(answer.text,reason)
    assert.match(answer.original,reason)
    assert.equal(answer.repair.checks[0].ok,expected)
  }
})

test('success commentary cannot replace the exact checked command or edited path',async t=>{
  const f=await failing(t)
  f.generate=async(_,messages)=>messages[0].content.includes('code.edit') ? patch() : 'Only the basic scenario was tested.'
  await repair(f)
  assert.match(f.history.at(-1).text,/^✎ sum\.mjs\n✓ node --test\n\ntranslated Only the basic scenario was tested\./)
})

test('refused checks do not retry and cancellation after generation prevents editing',async t=>{
  const f=await failing(t)
  const execute=f.execute
  f.execute=async(call,tool)=>{
    if (call.tool==='code.test') throw Object.assign(Error('denied'),{blocked:true})
    return execute(call,tool)
  }
  await repair(f)
  assert.equal(f.collects.length,0)
  assert.match(f.history.at(-1).text,/denied/)
  const aborted=await fixture(t)
  aborted.generate=async()=>{aborted.controller.abort();return patch()}
  await assert.rejects(repair(aborted),{name:'AbortError'})
  assert.deepEqual(aborted.calls,['code.inspect'])
})

test('browser playtest feeds a keyboard error to the model and verifies the corrected state',
  {skip:process.env.FREE_CODE_TEST_NATIVE!=='1',timeout:60000},async t=>{
    const f=await fixture(t)
    f.question='Fix ArrowRight in game.js'
    await f.add('index.html','<body>Ready<script src="game.js"></script></body>')
    await f.add('ok.test.mjs',"import {test} from 'node:test';test('known case',()=>{})")
    await f.add('game.js',"onkeydown=e=>{if(e.key==='ArrowRight')throw Error('jump failed')}")
    await f.add('free-code.playtest.json',JSON.stringify({keys:['ArrowRight'],waitMs:150,expect:'Won'}))
    f.proposal=patch('game.js',"throw Error('jump failed')","document.body.textContent='Won'")
    await repair(f)
    assert.deepEqual(f.calls,['code.inspect','code.playtest','code.edit','code.inspect','code.test','code.playtest'])
    assert.match(f.prompts[0],/FAIL .*браузере/)
    assert.match(f.collects[0],/jump failed/)
    assert.match(f.prompts.at(-1),/PASS .*браузере/)
    assert.match(f.prompts.at(-1),/После действий: Won/)
  })
