import test from 'node:test'
import assert from 'node:assert/strict'
import { languages } from '../public/languages.mjs'
import { interfaceStrings, setLanguage, t } from '../public/i18n.mjs'
import { modelFeatureStrings } from '../public/model-feature-strings.mjs'
import { roleNames, requireRole } from '../public/model-roles.mjs'
import { mediaOptions } from '../src/models/media-options.mjs'

const locales=languages.filter(([id])=>!['auto','custom'].includes(id))
const rows=modelFeatureStrings(locales)
const use=code=>setLanguage({responseLanguage:code})
const select=key=>interfaceStrings.filter(row=>row[0]===key)
const placeholders=s=>s.match(/\{[a-z]+\}/g)?.sort() || []

test('model UI messages retain Russian originals and English fallback with matching placeholders',()=>{
  for (const [source,english] of rows) {
    assert.equal(select(source).length,1,source)
    assert.ok(english.trim(),source)
    assert.doesNotMatch(english,/[а-яё]/iu,source)
    assert.deepEqual(placeholders(english),placeholders(source))
  }
  for(const [code] of locales) {
    use(code)
    for (const [ru,en] of rows) assert.equal(t(ru),code==='ru'?ru:en,code+' '+ru)
  }
  use('ru')
})

test('model roles, phases, media cards, storage and safety prompts have English labels',()=>{
  use('en')
  for(const label of [...Object.values(roleNames),
    'Снять назначение','Восстановить движок','Исходные веса','Открыть готовую копию','Движок восстановлен',
    'Подтвердить источник','Токен Hugging Face','Не найдены проверенные веса для измерения чтения',
    'Проверяю исходную модель','Сравниваю ответы на примерах','Обрабатываю копию','Сохраняю веса','Проверяю новую копию',
    'Назначить для','Файлы и размещение','Загрузка приостановлена. Продолжить можно в «Загруженных».',
    'Убрать цензуру · Экспериментально','Вернуться к оригиналу','Остановлено. Проверенные загрузки сохранены.',
    'Свободная RAM','Куда скачивать модели по умолчанию','Диск недоступен','Копирование','Выберите другую папку',
    'Файлы модели изменены. Проверьте и подключите её заново.','Быстро · системный голос Windows']) {
    assert.doesNotMatch(t(label),/[а-яё]/iu,label)
  }
  for(const option of mediaOptions) {
    for(const text of [option.name,option.description,option.license]) assert.doesNotMatch(t(text),/[а-яё]/iu,option.id+' '+text)
  }
  assert.equal(t('ГиБ'),'GiB')
  assert.equal(t('ток/с'),'tokens/s')
  assert.equal(t('с'),'s')
  use('ru')
})

test('diagnostic translation preserves literal model names and paths in strings returned by the server',()=>{
  use('en')
  assert.throws(()=>requireRole({kind:'media',roles:['tts'],name:'Мой голос · $&'},'generateImage'),error=>{
    assert.equal(t(error.message),'Incompatible model · Мой голос · $& → '+t(roleNames.generateImage))
    return true
  })
  assert.equal(t('Повреждена копия · Модели\\Голос.onnx'),'The copy is corrupt · Модели\\Голос.onnx')
  assert.equal(t('Моя модель · Скачать'),'Моя модель · Скачать')
  assert.equal(t('Исходные веса недоступны · HTTP 404'),'Original weights unavailable · HTTP 404')
  assert.equal(t('C:\\Проекты\\Проверка\\Диск недоступен'),'C:\\Проекты\\Проверка\\Диск недоступен')
  use('ru')
  assert.equal(t('Повреждена копия · Модели\\Голос.onnx'),'Повреждена копия · Модели\\Голос.onnx')
})
