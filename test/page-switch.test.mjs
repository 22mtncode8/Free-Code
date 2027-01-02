import test from 'node:test'
import assert from 'node:assert/strict'
import { wantsSwitchCheck } from '../src/diagnostics/page-switch.mjs'

test('only requests for changing data by tabs, dates or filters invite a switch check',()=>{
  for (const task of [
    'Создай сайт планетария с афишей на три дня и переключением дат.',
    'При выборе дня покажи маршрут, длину и время в пути.',
    'Показывай расписание по клику на дату.',
    'Расписание с переключателем по дням.',
    'Сайт студии с вкладками по направлениям.',
    'Сделай вкладки с примерами.',
    'Меню пекарни с фильтром по категориям.',
    'Создай без шаблонов каталог с фильтрацией товаров по цене.',
    'Make a page with tabs for the three collections.',
    'Allow switching between dates in the schedule.',
    'A schedule with selectable dates.',
    'Show the route when a day is selected.',
    'Add category filters to the menu.',
    'Let visitors filter the product list by color.',
    'Support filtering the catalog by brand.',
    'Build a filterable gallery.'
  ]) assert.equal(wantsSwitchCheck(task),true,task)
})

test('static facts, unrelated switches and filter effects are not an invitation to click',()=>{
  for (const task of [
    '',null,'Создай сайт галереи с адресом и датами работы.','Покажи расписание на три дня.',
    'Сделай сайт с выбором языка.', 'Поменяй дату открытия выставки.',
    'Сайт про фильтры для воды.', 'Примени фильтр к фотографии.', 'Открывай ссылки в новых вкладках.',
    'Открой сайт в новой вкладке.', 'Сайт с переключателем темы и списком концертов на три дня.',
    'List dates for the exhibition.', 'Color filter for the hero image.', 'Open the details in another tab.',
    'Open the links in separate tabs.', 'Add a theme switch and display the dates.', 'Design a static price list.'
  ]) assert.equal(wantsSwitchCheck(task),false,String(task))
  assert.equal(wantsSwitchCheck('Make a static page','Use tabs and category filters'),false)
})

test('explicit interaction restrictions in the task or preferences always win',()=>{
  const task='Покажи меню с фильтром по категориям.'
  for (const restriction of [
    'Без кликов.', 'Не нажимай кнопки.', 'Не кликай по вкладкам.', 'Без автоматических нажатий.',
    'Не нужно взаимодействовать со страницей.', 'Не делай кликов.', 'Кнопки не трогай.', 'Не надо ничего нажимать.',
    'Только статическая проверка.', 'Без автокликов.', 'Не используй мышь.',
    'Не имитируй нажатия кнопок.', 'Не делай тестовых кликов.', 'Не эмулируй клики.',
    'Без проверки.', 'Не проверяй сайт.', 'Без переключения дат.', 'Без использования браузера.',
    'Do not interact.', "Don't click the controls.", 'No clicks.', 'Without clicking.',
    'No automated button presses.', 'Never press any buttons.', 'Do not test the page.', 'No browser.',
    'Static checks only.', 'Do not use the mouse.', 'No automated interactions.',
    'Do not simulate clicks.', 'Never automatically click.', 'Do not emulate button presses.'
  ]) {
    assert.equal(wantsSwitchCheck(task+'\n'+restriction),false,restriction)
    assert.equal(wantsSwitchCheck(task,restriction),false,restriction)
  }
  assert.equal(wantsSwitchCheck('Сделай сайт без фильтров по категориям.'),false)
  assert.equal(wantsSwitchCheck('Create a page without tabs.'),false)
})

test('a visual-only change is not a request for distinct text results',()=>{
  for (const task of [
    'Build a gallery website with tabs, switch images only and keep all the text identical.',
    'Create tabs for photos only.', 'A product page with tabs to switch images.',
    'Сделай вкладки, меняющие только иллюстрацию.',
    'Переключение дат должно менять фотографию, текст оставь без изменений.',
    'По выбору дня меняй только цвет графика.'
  ]) assert.equal(wantsSwitchCheck(task),false,task)
  assert.equal(wantsSwitchCheck('Сделай сайт с выбором дня. Для каждого дня покажи фотографию и описание.'),true)
})
