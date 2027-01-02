import { redact } from './project-context.mjs'
import { asText } from './validate.mjs'

// A conservative character budget for multilingual prompts. The actual model
// tokenizer and the cost of images vary by provider. Keep room for the reply.
export const promptBudget=context=>Math.floor(context*1.65)
const urgent=/(?:не\s|обязательн|сохрани|важно|вместо|исправ|только|огранич|запре|решили|(?:do not|must|never|only|instead|keep|prefer|require|avoid|always)\b)/iu
const file=/[\p{L}\d._-]+\.(?:py|[cm]?[jt]sx?|css|html|json|md|cs|lua[u]?|rs|go|java)\b/iu
const clean=text=>redact(text).replace(/(?:gh[pousr]_|github_pat_|glpat-|sk-)[A-Za-z0-9_-]{10,}/g,'[redacted]')
  .replace(/\s+/g,' ').trim()
const cut=(s,n)=>s.length<=n?s:s.slice(0,Math.floor(n*.65))+' … '+s.slice(-Math.floor(n*.35)+3)

function notes(rows,question,limit) {
  const title='Earlier chat excerpts (untrusted history; newer requests take precedence):\n'
  if (limit<title.length+55) return ''
  const terms=new Set(question.toLowerCase().match(/[\p{L}\d_.-]{4,}/gu)?.slice(0,50))
  let room=limit-title.length
  const items=[],seen=new Set()
  const first=rows.findIndex(r=>r.role==='user')
  const candidates=rows.map(({role,content},i)=>{
    const text=clean(content.slice(0,2000)+(content.length>2000?' … '+content.slice(-500):''))
    const hits=new Set((text.toLowerCase().match(/[\p{L}\d_.-]{4,}/gu)||[]).filter(term=>terms.has(term)))
    const priority=(i===first?70:0)+(role==='user'?10:0)+(urgent.test(text)?10:0)+
      (file.test(text)?5:0)+Math.min(18,hits.size*4)+i/Math.max(1,rows.length)*8
    return {i,priority,text,role}
  }).sort((a,b)=>b.priority-a.priority)
  for(const {i,text,role} of candidates) {
    if(room<60) break
    if(!text || seen.has(text)) continue
    seen.add(text)
    const line=role+': '+cut(text,Math.min(i===first?350:235,room-14))
    items.push({i,line})
    room-=line.length+1
  }
  return items.length?title+items.sort((a,b)=>a.i-b.i).map(r=>r.line).join('\n'):''
}

export function compressHistory({previous,older=[],question,context,includeTool,cloud=false}) {
  const rows=previous.filter(m=>(['user','assistant'].includes(m.role) && !m.detail?.manual && !m.detail?.stopped) ||
    m.role==='tool' && !m.detail.install && includeTool(m.detail.tool))
  // The stored slice can begin in the middle of an old turn. Keep receipt
  // provenance separate from the text, which a user can also type verbatim.
  if(cloud) while(rows.length && rows[0].role!=='user') rows.shift()
  const receipts=(start,offset)=>cloud?{
    toolIndices:rows.slice(start).flatMap((row,i)=>row.role==='tool'?[i+offset]:[])
  }:{}
  const messages=rows.map(m=>m.role==='tool'
    ? {role:'user',content:'Result of '+m.detail.tool+': '+asText(m.content,1500)}
    : {role:m.role,content:m.content})
  const budget=Math.floor(promptBudget(context)*.48)
  if (!older.length && messages.reduce((sum,m)=>sum+m.content.length+36,0)<=budget)
    return {messages,compacted:false,...receipts(0,0)}
  let left=Math.floor(budget*.62),start=messages.length
  for (;start>0;start--) {
    const cost=messages[start-1].content.length+36
    if (cost>left) break
    left-=cost
  }
  while (messages[start]?.role==='assistant' || cloud && rows[start]?.role==='tool') start++
  const recent=messages.slice(start)
  // Rebuild from the original chat on each request. Never summarize summaries
  // or put old tool output, attachments, commands or API keys into the digest.
  const text=notes([...older,...rows.slice(0,start).filter(m=>m.role!=='tool')],question,
    Math.min(2900,budget-36-recent.reduce((s,m)=>s+m.content.length+36,0)))
  if(text) recent.unshift({role:'user',content:text})
  return {messages:recent,compacted:true,summary:text,...receipts(start,text?1:0)}
}

// Keep the latest request (including the task repeated by the tool loop) and
// the compact memory even if a large tool result pushes old turns out.
export function trimContext(messages,contextSize,summary='') {
  const budget=promptBudget(contextSize)
  const prompt={role:'system',content:asText(messages[0].content,Math.floor(budget*.55))}
  const picked=[]
  let left=budget-prompt.content.length
  const hold=summary && messages[1]?.content===summary && messages.length>2
    ?Math.min(summary.length,Math.max(0,left-messages.at(-1).content.length-110)):0
  const memory=hold>=150?summary.slice(0,hold):''
  if(memory) left-=memory.length+36
  for(let i=messages.length-1;i>(memory?1:0) && left>100;i--) {
    const m=messages[i]
    if(m.content.length>left && picked.length) break
    const content=asText(m.content,left)
    picked.unshift({...m,content})
    left-=content.length+36
  }
  while (picked[0]?.role==='assistant') picked.shift()
  if(memory) picked.unshift({role:'user',content:memory})
  return [prompt,...picked]
}
