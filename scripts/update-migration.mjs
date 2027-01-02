// No registry, real shortcuts or profile access. Setup writes only to the
// temporary verification fixture. It never uses the production --update mode.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checksum, packageTools } from '../src/setup/download.mjs'
import { compareVersions } from '../src/updates.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const baseline=join(root,'.local','free-code-080-baseline')
const setup='Free-Code-Setup-x64.exe'
const digest072='a4ab07f72c7c1c756878e40f11bf77da57d3f897ab70135059ed00a779ed8365'
const release070={name:'Free Code 0.7.0',file:'Free-Code-Setup-0.7.0-x64.exe',
  url:'https://github.com/22mtncode8/Free-Code/releases/download/v0.7.0/'+setup,
  bytes:40590848,sha:'bbb367562b46b2340d7c508544d49e1c211f1eeee06f094b4d691ad406b0db4d'}
const testingBaseline=process.argv.includes('--baseline-target')
const targetDir=testingBaseline?baseline:join(root,'dist')
const target=testingBaseline?'0.7.2':JSON.parse(await readFile(join(root,'package.json'),'utf8')).version
const source=join(targetDir,setup)
const sums=await readFile(join(targetDir,'SHA256SUMS.txt'),'utf8')
const matches=sums.split(/\r?\n/).filter(line=>line.endsWith('  '+setup))
assert.equal(matches.length,1)
const sha=matches[0].split(' ')[0]
assert.match(sha,/^[a-f0-9]{64}$/)
if(testingBaseline) assert.equal(sha,digest072)
else assert.ok(compareVersions(target,'0.7.2')>0,'Build the new package or use --baseline-target')
assert.equal(await checksum(source),sha)
assert.equal(process.platform,'win32')
const parent=await realpath(tmpdir())
async function publicInstaller(temp) {
  const dir=join(root,'.local','free-code-update-070')
  if(process.argv.includes('--download-070')) await mkdir(dir,{recursive:true})
  assert.equal(await realpath(dir),dir)
  const saved=join(dir,release070.file)
  const found=await lstat(saved).catch(error=>{if(error.code!=='ENOENT')throw error})
  if (!found && process.argv.includes('--download-070')) {
    const file=await packageTools({home:temp}).obtain(release070)
    await copyFile(file,saved,constants.COPYFILE_EXCL)
  }
  const info=await lstat(saved)
  assert.ok(info.isFile() && info.nlink===1 && info.size===release070.bytes)
  assert.equal(await checksum(saved),release070.sha)
  const copy=join(temp,'public.exe')
  await copyFile(saved,copy,constants.COPYFILE_EXCL)
  assert.equal(await checksum(copy),release070.sha)
  return copy
}
async function migrate(from) {
  const temp=await mkdtemp(join(parent,'free-code-release-'))
  const opts={cwd:temp,windowsHide:true,timeout:120000,encoding:'utf8'}
  const app=join(temp,'Installed','Free Code')
  const profile=(action,version)=>execFileSync(join(app,'node.exe'),
    [join(root,'scripts','update-profile-fixture.mjs'),action,version,target,sha],{...opts,cwd:app})
  try {
    await writeFile(join(temp,'.check-setup'),'test',{flag:'wx'})
    const installer=join(temp,'target.exe')
    await copyFile(source,installer)
    assert.equal(await checksum(installer),sha)
    let old
    if(from==='0.7.0') {
      old=await publicInstaller(temp)
    } else {
      old=join(temp,'baseline.exe')
      await copyFile(join(baseline,setup),old)
      assert.equal(await checksum(old),digest072)
    }
    execFileSync(old,['--verify',temp],opts)
    profile('prepare',from)
    const link=join(temp,'Desktop','Free Code.lnk')
    if(from==='0.7.0') {
      // The public 0.7.0 client has no built-in updater.
      execFileSync(installer,['--verify',temp],opts)
    } else {
      const handed=join(temp,'handoff.exe')
      assert.equal(await checksum(handed),sha)
      const before=await readFile(link)
      const child=spawn(join(app,'node.exe'),['-e','setTimeout(()=>{},1800)'],{...opts,stdio:'ignore'})
      const exited=once(child,'exit')
      await once(child,'spawn')
      execFileSync(handed,['--verify-update',temp,String(child.pid)],opts)
      assert.equal((await exited)[0],0)
      assert.deepEqual(await readFile(link),before)
    }
    profile('verify',target)
    // Match the native remover, which runs a copy outside the folder it deletes.
    const remover=join(temp,'remove-test.exe')
    await copyFile(join(app,'Uninstall.exe'),remover)
    execFileSync(remover,['--verify',temp],opts)
    await assert.rejects(realpath(app),{code:'ENOENT'})
    assert.equal(await readFile(join(temp,'Чистый профиль','local-test.bin'),'utf8'),'fixture only')
    console.log(from,'→',target,from==='0.7.0'?'manual':'simulated feed + actual PID handoff',
      'verified · launch, chat, project file, permissions, language, plugins, test model, SQLite, uninstall')
  } finally {
    assert.equal(dirname(temp),parent)
    assert.ok(basename(temp).startsWith('free-code-release-'))
    await rm(temp,{recursive:true,force:true,maxRetries:4})
  }
}

if(process.argv.includes('--download-070') || process.argv.includes('--local-070')) await migrate('0.7.0')
else console.log('Skipped public 0.7.0. Use --download-070 for the pinned 40.6 MB installer.')
if(!testingBaseline) await migrate('0.7.2')
