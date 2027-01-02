import test from 'node:test'
import assert from 'node:assert/strict'
import { MessageQueue, creationTarget } from '../public/queue.mjs'
import { queueStrings } from '../public/queue-strings.mjs'
import { setLanguage,t } from '../public/i18n.mjs'
import { languages } from '../public/languages.mjs'

const chats=[{id:'one',project:'first'},{id:'two',project:'second'}]
const storage=()=>({
  getItem(){return this.value??null},
  setItem(_,s){this.value=s},
  removeItem(){delete this.value}
})
test('a short website brief keeps the choice of form across queue reloads only for HTML targets',()=>{
  const store=storage(),q=new MessageQueue(store,chats)
  q.add(chats[0],{text:'Летняя выставка',files:[],create:'show.html',website:true})
  const restored=new MessageQueue(store,chats)
  assert.deepEqual(creationTarget(restored.items[0]),{path:'show.html',website:true})
  assert.deepEqual(creationTarget({create:'code.py',website:true}),{path:'code.py'})
  assert.deepEqual(creationTarget({create:'demo.html',website:'yes'}),{path:'demo.html'})
  assert.equal(creationTarget({website:true}),undefined)
})

test('queued drafts keep a copy of the composer and cannot inject raw actions',()=>{
  const store=storage(),q=new MessageQueue(store,chats)
  const files=['docs/example.txt']
  const chosen=q.add(chats[0],{text:'first',files,skill:'custom',create:'src/task.mjs',
    action:{tool:'terminal.run'},continuePlan:true,chat:'two',project:'other'})
  files.push('extra')
  assert.deepEqual(chosen.files,['docs/example.txt'])
  assert.equal(chosen.chat,'one')
  assert.equal(chosen.project,'first')
  assert.doesNotMatch(store.value,/action|terminal|continuePlan|other/)
  assert.throws(()=>q.add(chats[0],{text:'bad',files:['../external']}))
  assert.throws(()=>q.add(chats[0],{text:'bad',files:['D:\\external']}))
  assert.throws(()=>q.add(chats[0],{text:'',files:[]}))
  assert.throws(()=>q.add(chats[0],{text:'x'.repeat(64001),files:[]}))
  assert.equal(q.list('one').length,1)
  const corrupt=storage()
  corrupt.value=JSON.stringify([{...chosen,project:'second'},{...chosen,files:['../file']},
    {...chosen,action:{tool:'terminal.run'}},chosen])
  const restored=new MessageQueue(corrupt,chats)
  assert.deepEqual(restored.list('one'),[chosen])
  assert.doesNotMatch(corrupt.value,/\.\.\/|terminal|second/)
})
test('prioritizing an item preserves FIFO for all other messages and chat boundaries',()=>{
  const store=storage(),q=new MessageQueue(store,chats)
  const add=(i,text)=>q.add(chats[i],{text,files:[]})
  const a=add(0,'first'),b=add(1,'other'),c=add(0,'second'),d=add(0,'third')
  assert.equal(q.prioritize('one',b.id),undefined)
  q.prioritize('one',d.id)
  q.edit('one',c.id,'edited')
  q.remove('two',a.id)
  assert.deepEqual(q.list('one').map(r=>r.text),['third','first','edited'])
  const restored=new MessageQueue(store,chats)
  assert.deepEqual(restored.list('two'),[b])
  assert.equal(restored.paused.has('one'),true)
  restored.prune([chats[0]])
  assert.equal(restored.list('two').length,0)
  assert.doesNotMatch(store.value,/other/)
  restored.prune([])
  assert.equal(store.value,undefined)
})
test('storage exhaustion leaves the previous queue intact',()=>{
  const store=storage(),q=new MessageQueue(store,chats)
  const first=q.add(chats[0],{text:'saved',files:[]})
  store.setItem=()=>{throw Error('quota')}
  assert.throws(()=>q.add(chats[0],{text:'next',files:[]}),/заполнена/)
  assert.throws(()=>q.edit('one',first.id,'too much'),/заполнена/)
  assert.equal(q.items.length,1)
  assert.equal(q.items[0].text,'saved')
})
test('queue labels are available in every app language',()=>{
  const all=languages.filter(([,,name])=>name)
  for(const [index,[id]] of all.entries()){
    setLanguage({responseLanguage:id})
    for(const row of queueStrings){
      assert.equal(row.length,all.length)
      assert.equal(t(row[0]),row[index])
      assert.ok(row[index].trim())
    }
  }
})
