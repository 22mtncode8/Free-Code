import assert from 'node:assert/strict'
import test from 'node:test'
import { codeInReply, creationRequest, generatedSiteRequest, shortcut } from '../src/shortcuts.mjs'
import { previewDeclined, siteEditRequest } from '../src/routing/site.mjs'

const previous=[{role:'tool',detail:{tool:'site.open',path:'index.html'}}]

test('the preview preference applies to reloads as well as opening a page',()=>{
  for (const text of ['Измени цвет, не обновляй страницу','Измени сайт без перезагрузки',
    'Edit the page but do not reload','Fix this website without refreshing']) assert.equal(previewDeclined(text),true)
  assert.equal(previewDeclined('Обнови сайт и открой страницу'),false)
})

test('fresh designs accept subjects, intended audiences and mobile layout requests without editing a previous page',()=>{
  for (const text of [
    'Создай сайт для моей студии керамики, чтобы хорошо выглядел на телефоне',
    'Сделай с нуля сайт кузницы без шаблонов',
    'Сделай мне с нуля совершенно новый сайт кофейни',
    'Сделай новый, оригинальный сайт кафе',
    'Сделай оригинальный сайт-портфолио. Хочу, чтобы он выглядел лучше других.',
    'Сделай без шаблона сайт для моей мастерской',
    'Сделай с нуля страницу гончарной мастерской',
    'Теперь сделай мне с нуля одностраничный сайт издательства',
    'Разработай уникальный сайт планетария с мобильной версией',
    'Сверстай лендинг для нашего театра с афишей. Без шаблонов.',
    'Сделай сайт мастерской, чтобы работал на мобильных устройствах',
    'Сделай с нуля мобильный сайт выставки',
    'Создай сайт театра для телефонов',
    'Создай сайт выставки подводной фотографии «Бездна». Покажи крупную фотографию светящейся медузы в глубине океана. Выставка проходит с 3 по 19 мая в галерее «Риф», с 12 до 21. Добавь короткое описание выставки.',
    'Создай сайт кафе, добавь меню с ценами и фильтр напитков',
    'Создай сайт кофейни. Добавь меню и контактный телефон +7 900 000 00 00',
    'Сделай сайт студии. Добавь блок с номером телефона',
    'Создай сайт без готового шаблона и добавь фото',
    'Сделай новый лендинг. Добавь на страницу три интерактивные карточки.',
    'Design a new website for a museum. Add a short description and a large illustration.',
    'Build a photography website and add an interactive gallery',
    'Создай сайт планетария «Орбита» с афишей сеансов на три дня и переключением дат. У каждого сеанса покажи время, длительность и возраст. Придумай дизайн сам, без шаблонов.',
    'Create a custom jazz festival website with a mobile-friendly schedule',
    'Design a website for a science museum from scratch',
    'Build a mobile-first urban photography landing page',
    'Design an interactive web page for my workshop',
    'Build a website for a designer on desktop and mobile',
    'Create an art deco travel website. No templates.',
  ]) {
    assert.equal(shortcut(text),null,text)
    assert.equal(codeInReply(text),false,text)
    assert.equal(siteEditRequest(text,previous),false,text)
    const request=creationRequest(text)
    assert.equal(request?.standalone,true,text)
    assert.equal(request.path,'index.html')
    assert.equal(request.task,'Standalone HTML page:\n'+text)
    assert.equal(generatedSiteRequest(text),true,text)
  }
})

test('a standalone web app still receives its behavioral contract, unlike an informational site',()=>{
  assert.match(creationRequest('Создай калькулятор').task,/working controls.*arithmetic/)
  assert.match(creationRequest('Create a timer').task,/working controls/)
  const task='Создай сайт выставки. Покажи даты, адрес и время работы.'
  assert.ok(creationRequest(task).task.endsWith(task))
  assert.doesNotMatch(creationRequest(task).task,/working controls|interaction/i)
})

test('a visual brief never overrides an explicit refusal to save or open the page',()=>{
  for (const text of [
    'Сделай с нуля сайт кузницы. Без шаблонов, только в чате',
    'Создай оригинальный сайт, только код в чат',
    'Создай оригинальный сайт, ничего не сохраняй на диск',
    'Создай оригинальный сайт. Не сохраняй его в файл',
    'Измени index.html, только покажи код',
    'Update index.html. Only show the code.',
    'Создай сайт планетария, только в чате без шаблонов',
    'Разработай сайт для моей студии, не сохраняй в файл. Без шаблонов.',
    'Design a custom website. Only in chat.',
    'Design a mobile-friendly website. Don’t save.',
    'Build a festival website. Return only the code.',
  ]) {
    assert.equal(shortcut(text),null,text)
    assert.equal(codeInReply(text),true,text)
    assert.equal(siteEditRequest(text,previous),false,text)
    assert.equal(creationRequest(text),null,text)
    assert.equal(generatedSiteRequest(text),false,text)
  }
  for (const text of [
    'Сделай с нуля сайт кузницы. Не открывай страницу.',
    'Создай оригинальный сайт без предпросмотра',
    'Создай оригинальный сайт кафе. Не показывай превью.',
    'Create a website. No preview.',
    'Build a website without showing a preview.',
    'Создай сайт для моего театра, без запуска браузера',
    'Сделай сайт пекарни без браузера',
    'Сделай сайт кафе, без использования браузера',
    'Create a landing page. No browser.',
    'Build a bakery site without a browser',
    'Build a website without using the browser',
    'Design a website for a workshop, do not open it.',
    'Create a photography website. Don’t open the page.',
  ]) {
    assert.equal(previewDeclined(text),true,text)
    assert.equal(creationRequest(text)?.standalone,true,text)
    assert.equal(generatedSiteRequest(text),false,text)
    assert.equal(siteEditRequest(text,previous),false,text)
  }
})

test('declining a preview preserves an explicit edit',()=>{
  for (const text of [
    'Улучши сайт кафе. Не нужно открывать его в браузере.',
    'Исправь сайт, без превью',
    'Improve the website. Do not launch the browser.',
    'Update the page. Don’t show the preview.',
    'Update the site without opening it.',
  ]) {
    assert.equal(previewDeclined(text),true,text)
    assert.equal(siteEditRequest(text,previous),true,text)
    assert.equal(codeInReply(text),false,text)
  }
  for (const text of ['Добавь кнопку предпросмотра','Открой сайт без шаблонов', 'Show the preview']) {
    assert.equal(previewDeclined(text),false,text)
  }
})

test('a new design never implies a standalone HTML file for another stack, existing project or multi-action request',()=>{
  for (const text of [
    'Разработай сайт на React с мобильной версией',
    'Создай сайт для моей студии и мобильное приложение',
    'Создай сайт для моего проекта','Сделай сайт в моей папке',
    'Создай приложение для телефона','Сделай мобильное приложение для Windows',
    'Сделай с нуля сайт кузницы в трёх файлах',
    'Разработай многостраничный сайт с мобильной версией',
    'Сделай новый сайт из 3 страниц',
    'Создай сайт для моей студии и опубликуй его',
    'Создай сайт для моей студии, используй файлы из проекта',
    'Сделай сайт для нашей студии и удали старый',
    'Создай сайт кузницы, затем открой терминал',
    'Создай сайт и добавь его в проект',
    'Создай сайт, добавь фото в существующий проект',
    'Создай лендинг и добавь ссылку в файл',
    'Сделай сайт и добавь меня в администраторы',
    'Создай новый сайт и добавь ссылку на него на главную страницу другого сайта',
    'Создай сайт и добавь кнопку на старую страницу',
    'Создай сайт и приложение для телефона с номером телефона',
    'Build a new website and add a link to it on the home page of the old site',
    'Create a site and add it to the project',
    'Build a website and add a button in the existing project',
    'Build a website and add a link to the repository',
    'Создай сайт для моей студии?', 'Сделай сайт с мобильной версией и запусти тесты',
    'Design a jazz festival website using my existing code',
    'Design a mobile app for a website','Create a site and a mobile app',
    'Create an experimental artist website in separate files',
    'Create a multi-page festival website','Create a festival website with Vue.js',
    'Design a website and separate desktop and mobile applications',
    'Design a website for my project', 'Create a mobile-friendly website and deploy it',
    'Design a website with a backend', 'Design a logo for a website',
    'Write an article about a jazz website', 'Can you design a mobile-friendly website?',
    'Create a custom calculator app for Windows', 'Design a mobile app',
  ]) {
    assert.equal(creationRequest(text),null,text)
    assert.equal(generatedSiteRequest(text),false,text)
  }
  for (const text of ['Сделай сайт ресторана удобнее на телефоне','Сделай мой сайт тёмным','Измени мобильную версию сайта','Improve our current website']) {
    assert.equal(creationRequest(text),null,text)
    assert.equal(siteEditRequest(text,previous),true,text)
  }
  assert.equal(creationRequest('Создай сайт для моей студии в файл museum.html')?.path,'museum.html')
  assert.equal(creationRequest('Create a custom jazz festival website and save it as jazz.html')?.path,'jazz.html')
  assert.equal(generatedSiteRequest('Напиши код сайта и открой его в браузере'),true)
})
