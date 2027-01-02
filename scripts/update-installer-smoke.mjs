// Compile the current installer against an existing packaged ZIP and exercise
// update handoff in an isolated TEMP installation, without registry or relaunch.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const root=fileURLToPath(new URL('../',import.meta.url))
const temp=await mkdtemp(path.join(os.tmpdir(),'free-code-release-'))
const opts={cwd:temp,windowsHide:true,encoding:'utf8',timeout:120000}
try {
  const compiler=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  await writeFile(path.join(temp,'.check-setup'),'test')
  const {version}=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'))
  assert.match(version,/^\d+\.\d+\.\d+$/)
  await writeFile(path.join(temp,'Version.cs'),'[assembly: System.Reflection.AssemblyVersion("'+version+'.0")]')
  const zip=path.join(root,process.argv.includes('--baseline')?'.local/free-code-080-baseline':'dist','Free-Code-win-x64.zip')
  const hash=createHash('sha256').update(await readFile(zip)).digest('hex').toUpperCase()
  if(process.argv.includes('--baseline')) assert.equal(hash,'26AE4AF19EE7E4070D9FEA46EACD9D775ED4B6F672D7399E741975310923D78D')
  await writeFile(path.join(temp,'Release.cs'),'internal static class Release { public const string PayloadHash="'+hash+'"; }')
  const base=['/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
    '/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',
    '/reference:System.IO.Compression.dll','/reference:Microsoft.CSharp.dll']
  const source=['Version.cs',path.join(root,'windows/Setup.cs')]
  execFileSync(compiler,[...base,'/define:UNINSTALL','/out:Uninstall.exe',...source],opts)
  execFileSync(compiler,[...base,'/out:Setup.exe','/resource:'+zip+',app.zip',
    '/resource:Uninstall.exe,Uninstall.exe',...source,'Release.cs'],opts)
  const setup=path.join(temp,'Setup.exe'), fixture=path.join(temp,'Installed/Free Code')
  execFileSync(setup,['--verify',temp],opts)
  assert.throws(()=>execFileSync(setup,['--verify-update',temp,String(process.pid)],{...opts,stdio:'ignore'}),e=>e.status===1)
  for (const pid of ['0','-1','abc']) {
    assert.throws(()=>execFileSync(setup,['--verify-update',temp,pid],{...opts,stdio:'ignore'}),e=>e.status===2)
  }
  const shortcut=path.join(temp,'Desktop/Free Code.lnk'),before=await readFile(shortcut)
  const child=spawn(path.join(fixture,'node.exe'),['-e','setTimeout(()=>{},1800)'],{...opts,stdio:'ignore'})
  const exited=once(child,'exit')
  await once(child,'spawn')
  const updateArgs=['--verify-update',temp,String(child.pid)]
  execFileSync(setup,updateArgs,opts)
  assert.equal((await exited)[0],0)
  assert.deepEqual(await readFile(shortcut),before)
  await rm(shortcut)
  execFileSync(setup,updateArgs,opts)
  await assert.rejects(readFile(shortcut),{code:'ENOENT'})
  const note=path.join(fixture,'user-project.txt')
  await writeFile(note,'keep')
  assert.throws(()=>execFileSync(setup,updateArgs,{...opts,stdio:'ignore'}),e=>e.status===1)
  assert.equal(await readFile(note,'utf8'),'keep')
  console.log('Update installer verified: C# build, PID handoff, invalid/foreign PID rejection, shortcut retention, unknown-file guard')
} finally {
  assert.equal(path.dirname(temp),os.tmpdir())
  assert.ok(path.basename(temp).startsWith('free-code-release-'))
  await rm(temp,{recursive:true,force:true,maxRetries:3})
}
