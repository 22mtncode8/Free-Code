// Check the public ZIPs as shipped, independently of the packaging file list.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { checksum } from '../src/setup/download.mjs'

const privateData=/(?:^|[\\/])(?:\.git|\.local|\.wrangler|wrangler\.jsonc|install-status\.txt|\.omx|\.codex|\.agents|node_modules|window|history|projects|profiles?|backups?|runtime|\.env(?:\..*)?|secrets?|credentials?|\.venv|__pycache__|.*\.(?:gguf|safetensors|onnx|dpapi|sqlite(?:-wal|-shm)?|db|part|log|bak|pem|pfx|key|pyc|dmp))($|[\\/])/i
const privateValue=/(?:[0-9]{7,14}:[A-Za-z0-9_-]{30,50}\b|hf_[A-Za-z0-9]{30,70}\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----(?:\s|\\[rn])*[A-Za-z0-9+/]{32,}|github_pat_[A-Za-z0-9_]{75,}|gh[pousr]_[A-Za-z0-9]{36,}|sk-proj-[A-Za-z0-9_-]{80,}|(?:sk-or-v1-|gsk_)[A-Za-z0-9_-]{32,})/
const source=/\.(md|m?js|cjs|txt|sql|css|json|html|ps1|py|cmd|yml|cs|luau|svg|c|h|cl)$/i

export async function inspectPackage(dir,root) {
  const personal=[root,process.env.USERPROFILE].filter(Boolean).flatMap(name=>[
    name,name.replaceAll('\\','/'),name.replaceAll('\\','\\\\')
  ]).map(name=>name.toLowerCase())
  const files=await readdir(dir,{recursive:true})
  for(const entry of files) {
    assert.ok(!privateData.test(entry),entry+' contains private or runtime data')
    const file=path.join(dir,entry)
    const info=await lstat(file)
    assert.ok(info.isDirectory() || (info.isFile() && info.nlink===1),entry+' is not an ordinary entry')
    if(!info.isFile() || !source.test(entry)) continue
    const text=await readFile(file,'utf8')
    assert.ok(!privateValue.test(text),entry+' contains a credential-like value')
    const normalized=text.toLowerCase()
    assert.ok(!personal.some(name=>normalized.includes(name)),entry+' contains private paths')
  }
  return files.length
}

export async function verifyArchives(dist,root,work) {
  const tar=path.join(process.env.SystemRoot,'System32','tar.exe')
  const options={windowsHide:true,encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024}
  const manifest=(await readFile(path.join(dist,'SHA256SUMS.txt'),'utf8')).split(/\r?\n/)
  const packages=['Free-Code-win-x64.zip','Free-Code-source.zip']
  const website='Free-Code-site.zip'
  if((await lstat(path.join(dist,website)).catch(()=>null))?.isFile()) packages.push(website)
  for(const name of packages) {
    const file=path.join(dist,name)
    const lines=manifest.filter(line=>line.endsWith('  '+name))
    assert.deepEqual(lines,[await checksum(file)+'  '+name],name+' SHA-256 mismatch')
    const names=execFileSync(tar,['-tf',file],options).trimEnd().split(/\r?\n/)
    for(const entry of names) {
      assert.ok(entry && !path.isAbsolute(entry) && !entry.includes(':') &&
        !entry.split(/[\\/]/).includes('..') && !privateData.test(entry),'Unexpected package entry '+entry)
    }
    const folder=path.join(work,name+'.test')
    await mkdir(folder)
    execFileSync(tar,['-xf',file,'-C',folder],options)
    if(name===website) {
      for(const nested of [...packages.slice(0,2),'Free-Code-Setup-x64.exe']){
        assert.equal(await checksum(path.join(folder,nested)),await checksum(path.join(dist,nested)),
          'Website download differs from verified release '+nested)
      }
    }
    console.log(name,await inspectPackage(folder,root),'entries · SHA-256, private data and local paths checked')
  }
}
