import test from 'node:test'
import assert from 'node:assert/strict'
import { jsxDesignHints, jsxDirection } from '../src/diagnostics/jsx-design.mjs'
import { filePrompt, reviewFile } from '../src/generated-file.mjs'
import { settings } from '../src/settings.mjs'

const task='Сделай каталог инструментов. Нарисуй каждый инструмент в SVG.'
const path='src/Shop.jsx'
const art='<svg><defs><linearGradient id="tint"><stop style={{stopColor:item.color}} /></linearGradient></defs>'+
  '<path d="M1 4L5 8" fill="url(#tint)" stroke={item.color}/></svg>'
const source='const Tile = ({item}) => (\n  <article>\n    '+art+'\n    <button className="more">Подробнее</button>\n  </article>\n)\n'+
  'const App = () => <main>{items.map((item) => (<Tile key={item.id} item={item}/>))}</main>'
const config=settings({effort:'max',model:{provider:'llama',context:8192}})
const options={path,task,config,reply:source,signal:new AbortController().signal,send:()=>{},unwrap:x=>x}
const codes=(content,brief=task)=>jsxDesignHints(path,brief,content).map(i=>i.code)

test('a visual React file gets specific advice while other source contracts and preferences retain their budgets',()=>{
  const prompt=filePrompt(config,{path,task},[])
  assert.match(prompt,/silhouettes/)
  assert.match(prompt,/form fields/)
  assert.doesNotMatch(prompt,/DOCTYPE|<html|инструмент|Tile/i)
  assert.match(jsxDirection('Show.tsx','Draw a gallery with SVG for every bird'),/silhouettes/)
  for (const other of ['data.js','index.html','Shop.test.tsx','Gallery.stories.jsx']) assert.equal(jsxDirection(other,task),'')
  assert.equal(jsxDirection(path,'Write a React hook for async requests'),'')
  assert.doesNotMatch(jsxDirection(path,'Сделай каталог с одинаковой SVG-меткой для каждого элемента'),/silhouettes/)
  const small={...config,model:{...config.model,context:1024},instructions:'x'.repeat(1400)}
  assert.equal(filePrompt(small,{path,task},[]),filePrompt(small,{path,task:'write code'},[]))
})

test('one repeated component with fixed paths, a shared gradient and an inert button gives line-specific hints',()=>{
  const hints=jsxDesignHints(path,task,source)
  assert.deepEqual(hints.map(h=>[h.code,h.line]),[['jsx-static-art',3],['jsx-repeated-id',3],['jsx-button',4]])
  assert.deepEqual(codes('const Wall=()=>photos.map(photo=><section>'+art+'</section>)'),['jsx-static-art','jsx-repeated-id'])
  assert.deepEqual(codes('const Wall=()=>'+art),[])
  assert.deepEqual(codes(source,'Создай каталог с общей иконкой'),['jsx-repeated-id','jsx-button'])
  assert.deepEqual(codes(source,'Создай каталог без SVG для каждого элемента'),['jsx-repeated-id','jsx-button'])
  assert.deepEqual(codes(' '.repeat(66000)+source),[])
})

test('data-driven artwork, unique ids, interactive buttons and form controls remain unflagged',()=>{
  const wired=source.replace('d="M1 4L5 8"','d={item.path}').replace('id="tint"','id={item.id}')
    .replace('fill="url(#tint)"','fill={item.fill}').replace('className="more"','onClick={() => select(item)}')
  assert.deepEqual(codes(wired),[])
  for (const button of ['<form><button>Go</button></form>','<button disabled>Go</button>',
    '<button {...props}>Go</button>','<button popoverTarget="info">Go</button>',
    '<button onClick={go}>Go</button>','<button aria-disabled={pending}>Go</button>']) assert.deepEqual(codes(button),[])
})


test('class-based SVG collisions and alert-only actions from a real catalogue reach review',()=>{
  const svg='<svg><linearGradient id={`shade-${className}`}/></svg>'
  const template='const Graphic=({className})=>('+svg+'); const Catalog=()=>data.map(item=><Graphic className="thumb" />)'
  assert.deepEqual(codes(template),['jsx-shared-class'])
  assert.deepEqual(codes(template.replace('${className}','${uniqueId}')),[])
  assert.deepEqual(codes(template.replace('className="thumb"','className={item.code}')),[])
  const alertOnly='<button onClick={() => alert("Added: " + item.name)}>Add</button>'
  assert.deepEqual(codes(alertOnly),['jsx-alert'])
  assert.deepEqual(codes(alertOnly,'Сделай сайт с кнопкой для всплывающего сообщения'),[])
  assert.deepEqual(codes('<button onClick={()=>{add(item);alert("Done")}}>Add</button>'),[])
})

test('review receives bounded hints, preserving an accepted draft and never executing source',async()=>{
  let prompt
  const reviewed=await reviewFile({...options,generate:async(model,messages)=>{
    assert.equal(model.structuredReply,'sourceReview')
    prompt=messages
    return '{"ok":true}'
  }})
  assert.equal(reviewed,source)
  assert.match(prompt[1].content,/L3 .+geometry/)
  assert.match(prompt[1].content,/L3 .+literal SVG id/)
  assert.match(prompt[1].content,/L4 .+delegation/)
  const room=Math.floor(config.model.context*1.35)-prompt[0].content.length-
    ('File: '+path+'\nTask: '+task+'\nDraft:\n').length
  const long=source.padEnd(room-1,' ')
  let seen=false
  await reviewFile({...options,reply:long,generate:async(_,messages)=>{
    seen=true
    assert.ok(messages[1].content.endsWith(long))
    assert.doesNotMatch(messages[1].content,/Static diagnostics/)
    return '{"ok":true}'
  }})
  assert.equal(seen,true)
})

const catalog=`const Shop = () => (
  <main>
    <h1 style={styles.title}>Керамика</h1>
    <input
      type="text"
      placeholder="Поиск изделия..."
      onChange={(e) => setSearch(e.target.value)}
      style={styles.input}
    />
    <h3 style={styles.title}>Чашка</h3>
  </main>
)
const styles = {
  title: {fontSize: '2.5rem'},
  input: {outline: 'none', transition: 'border-color 0.2s'},
  title: {fontSize: '1.2rem'}
}`

test('a live catalogue pattern reports its unnamed field, missing focus and overwritten heading style to review',async()=>{
  const issues=jsxDesignHints(path,task,catalog)
  assert.deepEqual(issues.map(h=>[h.code,h.line]),[['jsx-input-label',4],['jsx-input-focus',15],['jsx-style-key',16]])
  assert.deepEqual(codes(catalog,'Build a product catalog'),issues.map(h=>h.code))
  const result=await reviewFile({...options,reply:catalog,generate:async(_,messages)=>{
    assert.match(messages[1].content,/L4 .*aria-label/)
    assert.match(messages[1].content,/L15 .*focus/)
    assert.match(messages[1].content,/L16 .*styles\.title/)
    return '{"ok":true}'
  }})
  assert.equal(result,catalog)
})

test('field hints defer to labels, props, other input types, and alternative focus styles',()=>{
  for(const field of [
    '<label>Find<input placeholder="Find"/></label>',
    '<label htmlFor="find">Find</label><input id="find" placeholder="Find"/>',
    '<Label htmlFor={id}>Find</Label><input id={id} placeholder="Find"/>',
    '<input aria-labelledby={caption} placeholder="Find"/>',
    '<input aria-label="Find" placeholder="Find"/>',
    '<input {...attributes} placeholder="Find"/>',
    '<input type="hidden" placeholder="Find"/>',
    '<input type={kind} placeholder="Find"/>',
    'const html = \'<input placeholder="Find"/>\'',
    '{/* <input placeholder="Find"/> */}'
  ])assert.deepEqual(codes(field),[],field)
  const fixed=catalog.replace('placeholder=', 'aria-label="Find" placeholder=').replace('title: {fontSize: \'1.2rem\'','small: {fontSize: \'1.2rem\'')
  for(const variant of [
    fixed.replace("outline: 'none'", "outline: 'auto'"),
    fixed.replace('style={styles.input}', 'style={styles.other}'),
    fixed.replace('<input', '<input onFocus={highlight}'),
    fixed+'\nconst css = `input:focus-visible { box-shadow: 0 0 0 2px gold }`',
    'import "./theme.css";\n'+fixed
  ])assert.deepEqual(codes(variant),[])
})

test('unrelated objects, nested keys, comments and string content cannot create duplicate style hints',()=>{
  const prefix='const Header=()=> <h1 style={styles.title}>News</h1>;\n'
  for(const value of [
    'const styles={title:{color:"gray"}}; const other={title:{color:"blue"}}',
    'const styles={title:{color:"gray"}, nested:{title:{color:"blue"}}}',
    'const styles={title:{color:"gray"}, /* title: {color:"blue"}, */ x:{}}',
    'const styles={title:{color:"gray"}, // title: {color:"blue"},\n x:{}}',
    'const styles={title:{content:"}, title: {color: blue"}, x:{}}',
    'const text="const styles={title:{},title:{}}"',
    'const data={title:{},title:{}}'
  ])assert.deepEqual(codes(prefix+value),[],value)
})

test('only the final field style applies and an incomplete style map is ignored',()=>{
  const field='<input style={styles.input} aria-label="Filter"/>'
  assert.deepEqual(codes(field+"const styles={input:{outline:0},input:{outline:'auto'}}"),['jsx-style-key'])
  assert.deepEqual(codes(field+"const styles={input:{outline:0},...overrides}"),[])
  assert.deepEqual(codes(field+"const styles={input:{outline:'none'}, /* input:{},input:{}"),[])
  assert.deepEqual(codes(field+"const styles={input:{outline:'none'}, broken:'"+"\\'".repeat(30000)),[])
})
