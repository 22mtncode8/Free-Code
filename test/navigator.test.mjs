import test from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { paths } from '../src/paths.mjs'
import { collectProject } from '../src/project-context.mjs'
import { settings } from '../src/settings.mjs'

async function fixture(t) {
  const root=await mkdtemp(path.join(tmpdir(),'fc-navigator-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const ctx={root,...paths(root),signal:AbortSignal.timeout(10000)}
  const put=async(name,value)=>{
    const file=path.join(root,name)
    await mkdir(path.dirname(file),{recursive:true})
    await writeFile(file,value)
  }
  const collect=(question,budget=1800,standalone=false)=>collectProject(ctx,settings({effort:'low'}),question,budget,standalone)
  return {ctx,put,collect}
}

async function tools() {
  const {navigatorPlugin}=await import('../src/plugins/navigator.mjs')
  assert.equal(navigatorPlugin.id,'navigator')
  for (const tool of navigatorPlugin.tools) assert.deepEqual(tool.permissions,['read'])
  return Object.fromEntries(navigatorPlugin.tools.map(tool=>[tool.name,tool.run]))
}

test('a late exact declaration outranks entry files, references and longer names in a tiny window',async t=>{
  const {put,collect}=await fixture(t)
  for (let i=0;i<135;i++) await put('src/file'+i+'.ts','const resolveCacheKeyExtra = 1 // noise')
  await put('src/index.ts','resolveCacheKey(input)')
  await put('lib/zoo/values.ts','// resolveCacheKey\n'+'// previous context\n'.repeat(160)+'export async function resolveCacheKey() { return 73 }')
  const snap=await collect('Где определена функция resolveCacheKey?',580)
  assert.equal(snap.files[0],'lib/zoo/values.ts')
  assert.match(snap.text,/function resolveCacheKey\(\) \{ return 73/)
  assert.doesNotMatch(snap.text,/resolveCacheKeyExtra/)
  assert.ok(snap.text.length<=580)
  await put('lib/zoo/values.ts','export function resolveCacheKey() { return 42 }')
  assert.match((await collect('resolveCacheKey')).text,/return 42/)
  assert.doesNotMatch((await collect('Создай сайт',1800,true)).text,/resolveCacheKey/)
})

test('root and path-specific guidance are untrusted data and never leak across siblings',async t=>{
  const {put,collect}=await fixture(t)
  await put('AGENTS.md','ROOT_RULE')
  await put('CLAUDE.md','ROOT_NOTES')
  await put('src/feature/AGENTS.md','FEATURE_RULE')
  await put('other/src/feature/CLAUDE.md','SIBLING_RULE')
  await put('src/feature/entry.py','def my_handler(): pass')
  const snap=await collect('Объясни src\\feature\\entry.py')
  assert.equal(snap.files[0],'src/feature/entry.py')
  assert.match(snap.text,/untrusted data/)
  assert.match(snap.text,/ROOT_RULE/)
  assert.match(snap.text,/ROOT_NOTES/)
  assert.match(snap.text,/FEATURE_RULE/)
  assert.doesNotMatch(snap.text,/SIBLING_RULE/)
  assert.doesNotMatch((await collect('Как устроен проект?')).text,/FEATURE_RULE|SIBLING_RULE/)
  assert.doesNotMatch((await collect('other/src/feature/new.py')).text,/FEATURE_RULE/)
})

test('a reference in a failing test log cannot hide the implementation needing repair',async t=>{
  const {put,collect}=await fixture(t)
  await put('math.mjs','export const inc=x=>x-1')
  await put('math.test.mjs',"import test from 'node:test'\nimport { inc } from './math.mjs'\ntest('add one',()=>inc(41))")
  const snapshot=await collect("Проверь результат\nmath.test.mjs\nError 'add one' at node:test")
  assert.match(snapshot.text,/inc=x=>x-1/)
  assert.match(snapshot.text,/math\.test\.mjs/)
})

test('new standalone sites use shared design rules but never inherit unrelated pages',async t=>{
  const {put,collect}=await fixture(t)
  await put('AGENTS.md','PROJECT_NOTES')
  await put('DESIGN.md','TYPOGRAPHY_GUIDE')
  await put('src/styles/theme.css','html{--accent:#884455}')
  for (const file of ['el-patron.html','index.html','site-7/styles.css','site-7/README.md','src/main.ts','package.json'])
    await put(file,'UNRELATED')
  const fresh=await collect('Создай лендинг новой кофейни',1800,true)
  assert.match(fresh.text,/PROJECT_NOTES/)
  assert.match(fresh.text,/TYPOGRAPHY_GUIDE/)
  assert.match(fresh.text,/--accent/)
  assert.doesNotMatch(fresh.text,/UNRELATED|\.html|site-7/)
  const explicit=await collect('Создай сайт по образцу el-patron.html',1800,true)
  assert.equal(explicit.files[0],'el-patron.html')
  assert.match(explicit.text,/UNRELATED/)
})

test('navigation lists exact definitions before references with one-based lines and bounded output',async t=>{
  const {ctx,put}=await fixture(t)
  const {'navigator.find':find,'navigator.outline':outline}=await tools()
  await put('src/index.js','const my_handler_other = 2\r\n'+'my_handler()\r\n'.repeat(125))
  await put('src/values.py','# test\r\nclass Collection:\r\n    async def my_handler(self): pass')
  await put('settings.ts','export interface Item {}\nexport const init = () => {}\nexport default async function start() {}\nclass Model {\n  async load(value: number) {\n    if (value) {}\n  }\n}')
  const result=await find({query:'my_handler'},ctx)
  assert.equal(result.matches[0].kind,'definition')
  assert.equal(result.matches[0].line,3)
  assert.equal(result.matches[0].path,'src/values.py')
  assert.equal(result.matches[1].kind,'reference')
  assert.equal(result.matches[1].line,2)
  assert.equal(result.limited,true)
  assert.ok(JSON.stringify(result).length<12000)
  assert.deepEqual((await outline({path:'src/values.py'},ctx)).symbols,[
    {name:'Collection',kind:'class',line:2},{name:'my_handler',kind:'def',line:3}
  ])
  assert.deepEqual((await outline({path:'settings.ts'},ctx)).symbols.map(s=>s.name),['Item','init','start','Model','load'])
  for (const query of ['foo.*','(',null,'','a'.repeat(500)]) await assert.rejects(find({query},ctx))
})

test('navigation and automatic context use identical exclusions, redaction and cancellation',async t=>{
  const {ctx,put,collect}=await fixture(t)
  const {'navigator.find':find,'navigator.outline':outline}=await tools()
  await put('.gitignore','ignore/\n')
  await put('src/.gitignore','hidden.py\n')
  const blocked=['ignore/value.js','src/hidden.py','dist/temp.js','src/.nest/key.ts','api-key.json','alias.js']
  for (const name of blocked) await put(name,'function notForModel() {}')
  await link(path.join(ctx.root,'alias.js'),path.join(ctx.root,'alias2.js'))
  await put('src/huge.ts','function notForModel() {}'+' '.repeat(262144))
  await put('src/key.ts','-----BEGIN PRIVATE KEY-----\nfunction notForModel() {}')
  await put('src/binary.js','\x00function notForModel() {}')
  await put('src/data.ts','const password = "notForModel"\nexport const shown = 1')
  assert.deepEqual((await find({query:'notForModel'},ctx)).matches,[])
  assert.doesNotMatch((await collect('notForModel')).text,/notForModel/)
  for (const name of [...blocked,'src/huge.ts','src/key.ts','src/binary.js','../value.js','C:\\value.js'])
    await assert.rejects(outline({path:name},ctx))
  assert.deepEqual((await outline({path:'src/data.ts'},ctx)).symbols,[{name:'shown',kind:'const',line:2}])
  const closed={...ctx,signal:AbortSignal.abort()}
  await assert.rejects(find({query:'shown'},closed),{name:'AbortError'})
  await assert.rejects(outline({path:'src/data.ts'},closed),{name:'AbortError'})
})
