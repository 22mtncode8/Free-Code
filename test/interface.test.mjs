import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { languages } from '../public/languages.mjs'
import { efforts, taskModes } from '../public/choices.mjs'
import { strings } from '../public/strings.mjs'
import { catalogLanguages } from '../public/catalog-languages.mjs'
import { languageFor, setLanguage, t, catalogText, interfaceStrings } from '../public/i18n.mjs'
import { catalog } from '../src/catalog.mjs'
import { permissions } from '../src/settings.mjs'

const locales=languages.filter(([,,name])=>name)

test('all supported app languages cover every interface row and catalog entry',()=>{
  const keys=new Set()
  for (const row of interfaceStrings) {
    assert.equal(row.length,locales.length,row[0])
    assert.ok(row.every(s=>typeof s==='string' && s.trim()),row[0])
    keys.add(row[0])
  }
  for (const [,name,,help] of [...efforts,...taskModes]) {
    assert.ok(keys.has(name),name)
    assert.ok(keys.has(help),help)
  }
  for (const [id,label,english] of locales) {
    setLanguage({responseLanguage:id})
    const meta=catalogLanguages[id]
    for (const plugin of catalog) {
      assert.equal(catalogText(plugin.id,plugin.name),id==='ru'?plugin.name:meta[plugin.id])
      if (id!=='ru') {
        for(const key of [plugin.id,plugin.id+'.example',plugin.id+'.about',...plugin.tools.map(t=>t.name)]) {
          assert.ok(meta[key],id+' '+key)
        }
      }
    }
    for (const [key,[,description]] of Object.entries(permissions)) {
      if (id!=='ru') assert.ok(meta['perm.'+key],id+' '+key)
      assert.ok(keys.has(description),description)
    }
    assert.equal(languageFor({responseLanguage:'custom',customLanguage:label}),id)
    assert.equal(languageFor({responseLanguage:'custom',customLanguage:english}),id)
    assert.equal(t('user-input.txt'),'user-input.txt')
    assert.equal(t('Новый чат'),strings.find(x=>x[0]==='Новый чат')[locales.findIndex(x=>x[0]===id)])
  }
  assert.equal(languageFor({responseLanguage:'auto'},['nl-NL','de-DE']),'de')
  assert.equal(languageFor({responseLanguage:'custom',customLanguage:'Татарский'},['ru-RU']),'ru')
})

test('static chat labels and accessibility names are translatable and no slash menu is present',async()=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8')
  const labels=[...html.matchAll(/(?:aria-label|title|placeholder)="([^"]+)"|>([^<>\n]*[А-Яа-я][^<>\n]*)</g)].map(m=>(m[1]||m[2]).trim())
  assert.ok(labels.length>15)
  setLanguage({responseLanguage:'en'})
  for(const name of labels) assert.doesNotMatch(t(name),/[А-Яа-я]/,name)
  assert.doesNotMatch(html,/id="suggest"|\/image|введите \//i)
  const app=await readFile(new URL('../public/app.mjs',import.meta.url),'utf8')
  assert.doesNotMatch(app,/data-action="suggest"|\/create |\/run /)
})
