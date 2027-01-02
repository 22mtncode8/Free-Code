import test from 'node:test'
import assert from 'node:assert/strict'

test('history panel escapes source and file names and sends the inspected ticket only after opt-in and confirmation',async t=>{
  const diff={}
  const item={dataset:{file:'0'},open:true,querySelector:()=>diff}
  const controls={'#undo-history':{},'#merge-history':{checked:false}}
  const panel={addEventListener(){},showModal(){this.open=true},close(){this.open=false},
    querySelector:key=>controls[key],querySelectorAll:()=>[item]}
  const nodes={'#dialog':panel,'#popover':{},'#notice':{}}
  const calls=[]
  const name='<button>report.txt'
  for(const [key,value] of Object.entries({
    document:{documentElement:{},body:{append(){}},querySelector:id=>nodes[id]},location:{hash:''},sessionStorage:{getItem:()=>''},
    fetch:async (url,options)=>{
      assert.equal(url,'/api')
      const data=JSON.parse(options.body)
      calls.push(data)
      if(data.op==='taskHistory') return Response.json({seq:7,created:Date.now(),ticket:'fixture',status:'done',safeCount:0,
        files:[{kind:'edit',name,status:'separate'}],steps:[]})
      if(data.op==='taskDiff') return Response.json({exact:true,removed:0,added:1,rows:[{kind:'+',b:1,text:'<script>test</script>'}]})
      if(data.op==='restoreTask') return Response.json([name])
      assert.fail('Unexpected operation')
    }
  })) {
    const original=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    t.after(()=>original?Object.defineProperty(globalThis,key,original):delete globalThis[key])
  }
  const {showTaskHistory}=await import('../public/history-task.mjs')
  let answer
  await showTaskHistory({chat:'example',seq:7,refresh:async()=>{},confirm:(_,body,label,fn)=>{answer=fn}})
  assert.ok(panel.innerHTML.includes('&lt;button&gt;report.txt'))
  await item.ontoggle()
  assert.ok(diff.innerHTML.includes('&lt;script&gt;test&lt;/script&gt;'))
  const checkbox=controls['#merge-history']
  assert.ok(controls['#undo-history'].disabled)
  checkbox.checked=true
  checkbox.onchange()
  assert.ok(!controls['#undo-history'].disabled)
  controls['#undo-history'].onclick()
  assert.equal(calls.length,2)
  assert.equal(typeof answer,'function')
  panel.open=false
  t.mock.timers.enable({apis:['setTimeout']})
  await answer()
  assert.deepEqual(calls.at(-1),{op:'restoreTask',chat:'example',seq:7,safeOnly:true,expected:[name],ticket:'fixture',merge:true})
})
