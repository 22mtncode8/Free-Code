import test from 'node:test'
import assert from 'node:assert/strict'
import child, { execFile } from 'node:child_process'
import promises, { realpath, stat } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { plugins } from '../src/plugins/development.mjs'
import { pythonExecutable } from '../src/diagnostics/python.mjs'

const terminal=plugins.flatMap(p=>p.tools).find(t=>t.name==='terminal.run')
const windows={skip:process.platform!=='win32'}
const root='C:\\work\\project'

// Neither the synthetic PATH entries nor the process launcher touch the host.
function fixture(t,dirs,files,fail=false) {
  const saved=process.env.PATH
  const calls=[],lookups=[]
  const lookup=t.mock.method(promises,'realpath',async file=>{
    lookups.push(file)
    return files.get(file) || null
  })
  const inspect=t.mock.method(promises,'stat',async file=>({isFile:()=>true,size:file.includes('empty')?0:100}))
  const exec=t.mock.method(child,'execFile',(program,args,options,done)=>{
    calls.push({program,args,options})
    if(fail) done(Object.assign(Error('spawn '+program+' EACCES'),{code:'EACCES'}))
    else done(null,'ok','')
  })
  t.after(()=>{
    if(saved===undefined) delete process.env.PATH
    else process.env.PATH=saved
    for(const spy of [exec,lookup,inspect]) spy.mock.restore()
    syncBuiltinESMExports()
  })
  syncBuiltinESMExports()
  assert.equal(execFile,exec)
  assert.equal(realpath,lookup)
  assert.equal(stat,inspect)
  process.env.PATH=dirs.join(path.delimiter)
  const signal=new AbortController().signal
  return {calls,lookups,run:command=>terminal.run({command,args:['my script.py','a & b']},{root,signal})}
}

test('Windows terminal resolves python3 to a real Python even with only the Store alias and python.exe',windows,async t=>{
  const python='C:\\tools\\Python\\python.exe'
  const {run,calls,lookups}=fixture(t,['.',root,root+'\\Scripts','C:\\Users\\Me\\WindowsApps','C:\\tools\\Python'],new Map([[python,python]]))
  for(const name of ['python3','Python3.EXE','python','PYTHON.exe']) {
    const result=await run(name)
    assert.equal(result.interpreter,'python.exe')
    assert.equal(result.stdout,'ok')
    assert.equal(JSON.stringify(result).includes('tools'),false)
    assert.equal(calls.at(-1).program,python)
    assert.equal(calls.at(-1).options.shell,false)
    assert.equal(calls.at(-1).options.env.PYTHONIOENCODING,'utf-8')
    assert.deepEqual(calls.at(-1).args,['my script.py','a & b'])
  }
  assert.equal(calls.length,4)
  assert.ok(lookups.every(file=>file.startsWith('C:\\tools\\Python\\')))
})

test('explicit python3 prefers python3.exe while python and exact venv paths retain their meaning',windows,async t=>{
  const paths=['C:\\first\\python.exe','C:\\next\\python3.exe']
  const {run,calls}=fixture(t,['C:\\first','C:\\next'],new Map(paths.map(file=>[file,file])))
  assert.equal(await pythonExecutable(root),paths[0])
  await run('python3')
  await run('python')
  const explicit=['.venv\\Scripts\\python.exe','C:\\My Env\\Scripts\\python.exe']
  for(const file of explicit) await run(file)
  assert.deepEqual(calls.map(c=>c.program),[paths[1],paths[0],...explicit])
})

test('Windows skips project, UNC, device, redirected and empty Python candidates without launching a process',windows,async t=>{
  const dirs=['\\\\server\\share','\\\\?\\C:\\device','//server/share','\\relative','C:relative','C:\\WindowsApps',root,
    'C:\\empty','C:\\project-link','C:\\store-link','C:\\network-link','C:\\substitute']
  const candidates=new Map([['C:\\empty\\python.exe','C:\\empty\\python.exe'],['C:\\project-link\\python.exe',root+'\\python.exe'],
    ['C:\\store-link\\python.exe','C:\\WindowsApps\\python.exe'],['C:\\network-link\\python.exe','\\\\server\\share\\python.exe'],
    ['C:\\substitute\\python3.exe','C:\\other\\utility.exe']])
  const {run,calls,lookups}=fixture(t,dirs,candidates)
  await assert.rejects(run('python3'),/Python.*PATH/)
  assert.equal(calls.length,0)
  assert.ok(lookups.length>0)
  assert.ok(lookups.every(file=>dirs.slice(-5).includes(path.dirname(file))))
})

test('Windows interpreter lookup does not expose a private PATH entry on spawn failure',windows,async t=>{
  const file='C:\\my-private-profile\\python.exe'
  const {run,calls}=fixture(t,[path.dirname(file)],new Map([[file,file]]),true)
  await assert.rejects(run('python3'),{message:'spawn python.exe EACCES'})
  assert.equal(calls.length,1)
})
