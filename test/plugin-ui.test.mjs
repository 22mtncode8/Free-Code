import test from 'node:test'
import assert from 'node:assert/strict'
import { catalog } from '../src/catalog.mjs'
import { permissions, settings } from '../src/settings.mjs'
import { pluginStrings } from '../public/plugin-strings.mjs'
import { languages } from '../public/languages.mjs'
import { setLanguage, catalogText, t } from '../public/i18n.mjs'

const locales=languages.map(([id])=>id).filter(id=>id!=='auto' && id!=='custom')

test('every plugin UI label has a nonempty value for all supported languages',()=>{
  assert.equal(new Set(pluginStrings.map(row=>row[0])).size,pluginStrings.length)
  for (const row of pluginStrings) {
    assert.equal(row.length,locales.length,row[0])
    assert.ok(row.every(s=>typeof s==='string' && s.trim()),row[0])
  }
})

test('catalog opens localized chat examples and submits typed actions separately from chat text',async context=>{
  const dialog={
    addEventListener(){},showModal(){this.open=true},close(){this.open=false},
    querySelector(){return null}
  }
  const elements={'#dialog':dialog,'#popover':{},'#notice':{},'#skill-file':{},'#plugin-q':{},'#catalog':{}}
  for (const [key,value] of Object.entries({
    document:{documentElement:{},querySelector:id=>elements[id]},
    location:{hash:''},sessionStorage:{getItem:()=>''}
  })) {
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    context.after(()=>descriptor?Object.defineProperty(globalThis,key,descriptor):delete globalThis[key])
  }
  const {plugins}=await import('../public/plugins.mjs')
  const custom={id:'my-skill',name:'Review',description:'My notes',tools:[],custom:true,category:'Мои навыки'}
  const s={catalog:[...catalog,custom],installed:['image','my-skill'],permissions,config:settings({model:{model:'Qwen3.5 9B'}})}
  const calls=[]
  const {actions,forms}=plugins({s,usePlugin:(...args)=>calls.push(args),submit:(...args)=>calls.push(args)})
  for(const responseLanguage of locales) {
    setLanguage({responseLanguage})
    actions.plugins()
    const tiles=elements['#catalog'].innerHTML
    assert.ok(tiles.includes(t('В чат')),responseLanguage)
    assert.ok(!tiles.includes('/image'))
    actions.plugin('image')
    assert.match(dialog.innerHTML,/<details[^>]*><summary>[^<]+<\/summary>[^]*data-action="tool"/)
    assert.ok(dialog.innerHTML.includes(t('Ручной запуск')))
    actions['plugin-use']('image')
    const [id,example]=calls.pop()
    assert.equal(dialog.open,false)
    assert.equal(id,'image')
    assert.ok(example && !example.startsWith('/'),responseLanguage)
    if (responseLanguage!=='ru') assert.equal(example,catalogText('image.example',''),responseLanguage)
  }
  actions['plugin-use']('my-skill')
  assert.deepEqual(calls.pop(),['my-skill',''])
  actions['plugin-use']('terminal')
  assert.equal(calls.length,0)
  s.config=settings({model:{model:'Qwen3.5 0.8B'}})
  actions.plugins()
  const basic=elements['#catalog'].innerHTML
  assert.deepEqual([...basic.matchAll(/data-action="plugin" data-id="([^"]+)"/g)].map(m=>m[1]).sort(),
    ['code','desktop','files','terminal','web'])
  actions['plugin-use']('image')
  assert.equal(calls.length,0)
  s.config=settings({model:{model:'Qwen3.5 9B'}})
  setLanguage({responseLanguage:'en'})
  await forms['tool-form']({dataset:{name:'image.draw'}},{output:'sample.png',width:'128',layers:'[{"shape":"cube"}]'})
  assert.deepEqual(calls.pop(),[catalogText('image.draw',''),[],{
    action:{tool:'image.draw',args:{output:'sample.png',width:128,layers:[{shape:'cube'}]}}
  }])
})
