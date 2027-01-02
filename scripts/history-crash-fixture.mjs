// Called only by test/task-history.test.mjs on an isolated temporary profile.
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore} from '../src/store.mjs'
import {TaskJournal} from '../src/task-journal.mjs'
import {context} from '../src/assistant.mjs'
import {plugins} from '../src/plugins/development.mjs'

const name=process.argv[2]
if(!/^fc-task-history-[a-zA-Z0-9]{6}$/.test(name)) throw Error('Expected a test profile')
const store=await openStore(join(tmpdir(),name))
const chat=store.chats()[0]
const {seq}=store.add(chat.id,'user','Проверка восстановления')
const journal=new TaskJournal(store.db,seq,{resumable:true})
const ctx=context(store,chat,AbortSignal.timeout(10000))
const tool=plugins.find(p=>p.id==='files').tools.find(t=>t.name==='files.create')
const args={path:'interrupted.txt',content:'already saved'}
await journal.perform({tool:tool.name,args},tool.permissions,async taskRevision=>{
  await tool.run(args,{...ctx,taskRevision})
  // Exit between the actual write and both success receipts. No DB close,
  // finally block, assistant message or simulated external effect.
  process.exit(71)
})
