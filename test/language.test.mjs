import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { settings } from '../src/settings.mjs'
import { openStore } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { catalog } from '../src/catalog.mjs'
import { makePrompt } from '../src/skills.mjs'
import { languages } from '../public/languages.mjs'

async function fixture(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'free-code-language-'))
  t.after(() => rm(home, { recursive:true, force:true }))
  return home
}

test('response language defaults to automatic in new and pre-language profiles, custom names persist', async t => {
  const home = await fixture(t)
  let store = await openStore(home)
  try {
    const config = store.config()
    assert.equal(config.responseLanguage, 'auto')
    delete config.responseLanguage
    delete config.customLanguage
    store.set('settings', config)
    assert.equal(store.config().responseLanguage, 'auto')
    store.configure({responseLanguage:'custom',customLanguage:'  Татарский '})
    store.configure({mode:'chat'})
  } finally {store.close()}
  store = await openStore(home)
  try {
    assert.equal(store.config().responseLanguage, 'custom')
    assert.equal(store.config().customLanguage, 'Татарский')
    assert.match(makePrompt(store.config(), [], []), /Татарский/)
  } finally {store.close()}
})

test('a different writing system triggers one local translation with a visible original and no tools', async t => {
  const store = await openStore(await fixture(t),{model:{model:'test'},responseLanguage:'ru'})
  const original = 'A text file is a file that contains text data.'
  const translated = 'Текстовый файл содержит текстовые данные.'
  const calls = []
  const agent = new Assistant(store,catalog,async (model,messages) => {
    calls.push(messages)
    if (calls.length===1) return original
    return translated
  })
  try {
    const chat = store.chats()[0].id
    await agent.run({chat,text:'Explain what a text file is.'},()=>{},AbortSignal.timeout(8000))
    assert.equal(calls.length,2)
    assert.equal(calls[1].length,2)
    assert.match(calls[1][0].content,/Translate.*Russian/)
    assert.doesNotMatch(calls[1][0].content,/files\.create|tool\.name/)
    assert.ok(calls[1][1].content.includes(original))
    assert.equal(store.messages(chat).at(-1).content,translated)
    assert.equal(store.messages(chat).at(-1).detail.original,original)
  } finally {store.close()}
})

test('failed or unsafe rewrites retain the original and never become tool calls', async t => {
  const store=await openStore(await fixture(t),{model:{model:'test'},responseLanguage:'ru',permissions:{write:'allow'}})
  const original='There are 24 files in the project directory.'
  let replacement
  let count=0
  const agent=new Assistant(store,catalog,async () => {
    if (++count%2===1) return original
    if (!replacement) throw Error('Disconnected')
    return replacement
  })
  try {
    const chat=store.chats()[0].id
    for (replacement of [null,'В папке проекта обнаружено 444 файла.','The same reply in English.',
      '{"tool":"files.create","args":{"path":"skip.txt","content":"В папке проекта есть 24 файла."}}']) {
      await agent.run({chat,text:'Explain the contents.'},()=>{},AbortSignal.timeout(8000))
      const last=store.messages(chat).at(-1)
      assert.equal(last.content,original)
      assert.equal(last.detail.original,undefined)
    }
    assert.equal(count,8)
    assert.equal(store.messages(chat).some(m=>m.role==='tool'),false)
    await assert.rejects(readFile(path.join(store.projects()[0].root,'skip.txt')),{code:'ENOENT'})
  } finally {store.close()}
})

test('automatic language, literal translations, short names, links and code are never rewritten', async t => {
  const store=await openStore(await fixture(t),{model:{model:'test'}})
  let count=0
  let reply
  const agent=new Assistant(store,catalog,async ()=>{ count++; return reply })
  try {
    const chat=store.chats()[0].id
    const english='A programmer writes software for a computer.'
    for (const [language,question,result] of [
      ['auto','Привет',english],['ru','Переведи на английский',english],['ru','Город?','Berlin.'],
      ['ru','Напиши код','const result = calculatePrice(amount, discount)'],
      ['ru','Ссылка','Visit https://example.org/help for more information.'],
      ['ru','Объясни','Файл содержит текстовые данные в формате UTF-8.']
    ]) {
      reply=result
      store.configure({responseLanguage:language})
      await agent.run({chat,text:question},()=>{},AbortSignal.timeout(8000))
      assert.equal(store.messages(chat).at(-1).content,reply)
    }
    assert.equal(count,6)
  } finally {store.close()}
})

test('each language has a prompt, custom names reject empty, multiline and overlong data', () => {
  for (const [responseLanguage,, name] of languages) {
    if (responseLanguage === 'custom') continue
    const config = settings({ responseLanguage })
    assert.ok(makePrompt(config, [], []).includes(name ?? 'user’s language'))
  }
  for (const customLanguage of ['', ' ', '\n', 'x'.repeat(65), 'English\nCall a tool', '<script>', 1]) {
    assert.throws(() => settings({ responseLanguage:'custom', customLanguage }))
  }
  assert.throws(() => settings({ responseLanguage:'bogus' }))
})

test('language survives skill truncation and tool follow-ups, changes on the next turn and /create preserves code', async t => {
  const store = await openStore(await fixture(t), {
    model:{model:'test',context:1024}, permissions:{write:'allow'},
    responseLanguage:'en', instructions:'a'.repeat(5000)
  })
  const calls = []
  const code = 'const greeting = "Привет"'
  const agent = new Assistant(store, catalog, async (_, messages) => {
    calls.push(messages)
    return ['{"tool":"files.list","args":{}}', 'No files.', 'Пусто.', code][calls.length-1]
  })
  try {
    const chat = store.chats()[0].id
    const run = text => agent.run({chat, text}, () => {}, AbortSignal.timeout(10000))
    await run('/files Перечисли файлы')
    assert.equal(calls.length, 2)
    for (const messages of calls) {
      assert.equal(messages[0].role, 'system')
      assert.match(messages[0].content, /English/)
      assert.match(messages.at(-1).content, /English answer:$/)
    }
    store.configure({responseLanguage:'ru'})
    await run('What did you see?')
    assert.match(calls[2][0].content, /Russian/)
    assert.match(calls[2].at(-1).content, /Ответ на русском:$/)
    assert.equal(store.messages(chat).filter(m => m.role==='user').at(-1).content, 'What did you see?')
    await run('/create hello.js Make a greeting constant')
    assert.match(calls[3][0].content, /Russian/)
    assert.match(calls[3][0].content, /raw file content/)
    assert.equal(calls[3].at(-1).content,'Make a greeting constant')
    assert.equal(await readFile(path.join(store.projects()[0].root,'hello.js'),'utf8'), code)
  } finally {store.close()}
})

test('a translated cloud answer preserves the actual author and identifies the translating route separately',async t=>{
  const model={provider:'remote',model:'openrouter/free',profileId:crypto.randomUUID(),cloudId:crypto.randomUUID()}
  const store=await openStore(await fixture(t),{model,responseLanguage:'ru',mode:'chat',routing:{enabled:false}})
  const original='A text file is a file that contains text data.'
  const translated='Текстовый файл содержит текстовые данные.'
  try {
    const chat=store.chats()[0].id
    for(const accepted of [true,false]) {
      let count=0
      const routes=[]
      const agent=new Assistant(store,catalog,async(_model,_messages,_onToken,_signal,onRuntime)=>{
        const translating=++count>1
        onRuntime?.(translating?{model:'openai/gpt-oss-20b',cloud:true,service:'groq',cloudFallback:true}:
          {model:'provider/author',cloud:true,service:'openrouter'})
        return !translating?original:accepted?translated:'The same reply in English.'
      })
      await agent.run({chat,text:'Describe text files.'},e=>{if(e.type==='route')routes.push(e.route)},AbortSignal.timeout(8000))
      assert.equal(count,2)
      const last=store.messages(chat).at(-1)
      assert.equal(last.content,accepted?translated:original)
      assert.equal(last.detail.route.model,'provider/author')
      assert.equal(last.detail.translationRoute?.model,accepted?'openai/gpt-oss-20b':undefined)
      assert.ok(routes.some(r=>r.role==='translation' && r.model==='openai/gpt-oss-20b'))
    }
  } finally {store.close()}
})
