import test from 'node:test'
import assert from 'node:assert/strict'
import { codeInReply, shortcut } from '../src/shortcuts.mjs'

test('explicit code-only replies across interface languages keep the output in chat',()=>{
  const snippets=[
    'Напиши класс. Верни только исходный код без Markdown.', 'Show only the code.',
    'Поверни лише код.', 'Вярні толькі код.', 'Тек кодты қайтар.',
    'Gib nur den Code zurück.', 'Devuelve solo el código.', 'Renvoie uniquement le code.',
    'Restituisci solo il codice.', 'Zwróć tylko kod.', 'Retorne apenas o código.',
    'Yalnızca kodu döndür.', 'أرجع الكود فقط.', 'केवल कोड लौटाएँ।',
    '只返回代码。', 'コードだけを返してください。', '코드만 반환해 줘.',
    'Напиши функцию. Только код!', 'Do not run or save anything. Return code only.',
    'Напиши калькулятор. Верни только код, не записывай в файл.',
    'Верни только код. В файл main.js не записывай ничего.',
    'Напиши функцию, верни только код, не сохраняй в файл out.py',
    'Верни только исходный код без записи в файл.',
    'Build a calculator, only show the result here. Do not write to a file. Return code only.'
  ]
  for (const text of snippets) assert.equal(codeInReply(text),true,text)
  for (const text of ['Создай файл example.py: верни только код', 'Write to a file and return only the code.',
    'Сохрани в index.html и покажи только код.', 'Выполни тесты. Покажи только код.',
    'Исправь ошибку в файле main.py. В ответе только код.', 'Update main.py. Return only the code.',
    'Напиши новый калькулятор', 'Объясни, что значит «покажи только код»', 'Show only the codec.']) {
    assert.equal(codeInReply(text),false,text)
  }
})

test('explicit requests route to local tools without relying on model syntax', () => {
  assert.deepEqual(shortcut('Создай файл hello.txt с текстом Привет'),{tool:'files.create',args:{path:'hello.txt',content:'Привет'}})
  assert.deepEqual(shortcut('Создай файл «мои заметки.txt» с содержимым: "строка\nдва"').args, {path:'мои заметки.txt',content:'строка\nдва'})
  assert.equal(shortcut('покажи список файлов проекта.').tool,'files.list')
  assert.equal(shortcut('Прочитай файл README.md').tool,'files.read')
  assert.equal(shortcut('Создай папку src/components').tool,'files.mkdir')
  assert.equal(shortcut('Озвучь текст: Привет!').args.text,'Привет!')
  for (const t of ['как создать файл x.js?', 'покажи пример', 'не создавай файл', 'Сколько будет 2+2?', 'покажи файлы и удали их', '/run files.create {}']) assert.equal(shortcut(t),null)
})
