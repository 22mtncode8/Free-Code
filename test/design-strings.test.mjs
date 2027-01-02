import test from 'node:test'
import assert from 'node:assert/strict'
import { languages } from '../public/languages.mjs'
import { interfaceStrings, setLanguage, t } from '../public/i18n.mjs'

const stages=[
  'Вёрстка',
  'Перекрытые элементы управления',
  'Рисунок стал ярче','Рост яркости не обнаружен',
  'Мелкое главное изображение',
  'Вариантов текста после переключения',
  'Обрезано сверху',
  'Наложение текста',
  'Правка не прошла проверку в браузере',
  'Проверяю дизайн на телефоне и компьютере',
  'Автор видел изображение','Оценка по снимкам',
  'Проверяю сюжет изображения','Сюжет проверен','Изображение создано повторно',
  'Слабый контраст',
  'Придумываю дизайн сайта',
  'Проверяю текст сайта',
  'Перерабатываю черновик сайта',
  'Создаю страницу с нуля',
  'Рисую иллюстрацию для сайта',
  'фигур {n}',
  'Страница не поместилась. Собираю компактную версию',
  'Рисунок повторяется. Упрощаю графику',
  'Проверяю код перед сохранением',
  'Исправляю замечания проверки',
  'Исправляю вёрстку по замерам браузера',
  'Проверка вёрстки пропущена',
  'Фотография не создана',
  'Фотография не добавлена на сайт',
  'Иллюстрация не добавлена на сайт',
]
const illustration='Рисую иллюстрацию для сайта'
const locales=languages.filter(([,,name])=>name)

test('website progress and skipped stages have one complete translation per supported locale',()=>{
  const rows=stages.map(key=>{
    const matches=interfaceStrings.filter(row=>row[0]===key)
    assert.equal(matches.length,1,key)
    assert.equal(matches[0].length,locales.length,key)
    return matches[0]
  })
  for (const [index,[id]] of locales.entries()) {
    setLanguage({responseLanguage:id})
    for (const row of rows) {
      assert.ok(row[index].trim(),id+' '+row[0])
      assert.equal(t(row[0]),row[index])
    }
    for (const n of [4,21,128]) {
      const label=t(illustration+' · фигур '+n)
      assert.equal(label,t(illustration)+' · '+t('фигур {n}').replace('{n}',n))
      assert.deepEqual(label.match(/\d+/g),[String(n)])
      assert.doesNotMatch(label,/\{n\}/)
    }
  }
})

test('only the exact drawing status with a numeric count is translated',()=>{
  setLanguage({responseLanguage:'en'})
  assert.equal(t(illustration+' · фигур 12'),'Drawing a website illustration · 12 shapes')
  for (const unrelated of ['фигур 12',illustration+' · фигур 12.svg',illustration+' · фигур <b>', 'Описание '+illustration+' · фигур 4'])
    assert.equal(t(unrelated),unrelated)
})
