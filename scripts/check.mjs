import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { catalog } from '../src/catalog.mjs'
import { settings } from '../src/settings.mjs'
import { releases } from '../src/release-notes.mjs'
import { validateReleaseNotes } from '../src/updates.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const source=async name=>readFile(path.join(root,name),'utf8')
let count=0
for (const dir of ['src','public','test','scripts','site']) {
  const paths=await readdir(path.join(root,dir),{recursive:true}).catch(e=>{
    if(dir==='site' && e.code==='ENOENT') return []
    throw e
  })
  for (const file of paths.filter(f=>/\.(?:mjs|js|cjs)$/.test(f))) {
    const name=path.join(dir,file)
    const full=path.join(root,name)
    execFileSync(process.execPath,['--check',full],{windowsHide:true})
    const data=await source(name)
    assert.doesNotMatch(data,/^(?:<<<<<<< |=======\s*$|>>>>>>> )/m,name+' contains merge markers')
    assert.doesNotMatch(data,/[ \t]+$/m,name+' has trailing whitespace')
    assert.doesNotMatch(data,/\beval\s*\(|\bnew Function\(|\bdebugger;/,name+' contains a disallowed dynamic execution pattern')
    for (const [,specifier] of data.matchAll(/^import .*? from ['"]([^'"]+)['"]/gm)) {
      if(specifier.startsWith('node:'))continue
      assert.ok(specifier.startsWith('.'),name+' imports an unexpected dependency')
      assert.ok((await stat(path.resolve(path.dirname(full),specifier))).isFile())
    }
    count++
  }
}

const config=settings({})
validateReleaseNotes(JSON.parse(await source('package.json')).version,releases)
const ids=new Set()
for (const p of catalog) {
  assert.match(p.id,/^[a-z0-9-]+$/)
  for(const field of ['name','instructions','description','icon','category']) assert.ok(typeof p[field]==='string' && p[field].length,p.id+' '+field)
  assert.ok(p.tools.length)
  for (const t of p.tools) {
    assert.ok(t.name.startsWith(p.id+'.') && !ids.has(t.name),t.name)
    ids.add(t.name)
    assert.ok(t.description && typeof t.description==='string')
    assert.equal(typeof t.run,'function')
    assert.ok(t.permissions.every(k=>Object.hasOwn(config.permissions,k)))
    assert.ok(Object.values(t.args).every(v=>typeof v==='string'),t.name+' argument help')
  }
}
const html=await source('public/index.html')
const names=[...html.matchAll(/\sid="([^"]+)"/g)].map(m=>m[1])
assert.equal(names.length,new Set(names).size,'Duplicate HTML IDs')
for(const [,asset] of html.matchAll(/(?:src|href)="\/([^"]+)"/g)) assert.ok((await stat(path.join(root,'public',asset))).isFile())
const support=JSON.parse(await source('support.json'))
if(support.url) {
  assert.equal(new URL(support.url).protocol,'https:')
  assert.ok((await source('.github/FUNDING.yml')).includes(JSON.stringify(support.url)))
}
console.log(count+' scripts checked · '+catalog.length+' plugins · '+ids.size+' tools')
