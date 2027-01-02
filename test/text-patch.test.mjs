import test from 'node:test'
import assert from 'node:assert/strict'
import { applyPatch, replaceUnique } from '../src/text-patch.mjs'
import { applyEdits } from '../src/site-edit.mjs'

test('model patches preserve uniform Windows and Unix line endings and literal dollar signs',()=>{
  const file='function tax() {\r\n  return 1\r\n}\r\n'
  const edit={before:'{\n  return 1\n}',after:'{\n  return "$1 $&"\n}'}
  const expected=file.replace('1',()=>'"$1 $&"')
  assert.equal(applyPatch(file,JSON.stringify({edits:[edit]})),expected)
  assert.equal(applyEdits(new Map([['a.js',file]]),JSON.stringify({edits:[{...edit,path:'a.js'}]})).get('a.js'),expected)
  assert.equal(replaceUnique('one\ntwo\n','one\r\ntwo','a\r\nb'),'a\nb\n')
  assert.equal(replaceUnique('one\r\ntwo','two','abc\nxyz'),'one\r\nabc\r\nxyz')
})

test('no fuzzy match, hidden second destination, tool, or ambiguous normalized replacement',()=>{
  const edit={before:'a',after:'b'}
  for (const patch of [{edits:[edit],path:'new.js'}, {edits:[{...edit,path:'new.js'}]},
    {edits:[edit],tool:'files.create'}, {edits:[{...edit,after:'bad\0text'}]}]) {
    assert.equal(applyPatch('a',JSON.stringify(patch)),undefined)
  }
  assert.equal(replaceUnique('a\r\n  b','a\n b','x'),undefined)
  assert.equal(replaceUnique('a\r\nb\r\na\r\nb','a\nb','x'),undefined)
  assert.equal(replaceUnique('a\r\nb\nc','a\nb','x'),undefined)
})
