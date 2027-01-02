import { esc, icon } from './ui.mjs'
import { locale, t } from './i18n.mjs'

const tabs=[
  ['search','search-models','search','Поиск моделей'],
  ['recommend','recommend','spark','Подбор'],
  ['library','library','drive','Загруженные'],
  ['cloud','cloud-mode','globe','Облако'],
  ['api','api-hub','apiKey','API'],
  ['advanced','advanced-models','folder','Своя модель']
]

export function modelNav(active) {
  const title=(id,label)=>id==='cloud' && locale()!=='ru'?'Cloud':
    id==='search' && locale()==='en'?'Search models':t(label)
  return '<nav class="model-nav" aria-label="'+esc(t('Модели'))+'">'+tabs.map(([id,action,symbol,label])=>
    '<button type="button" data-action="'+action+'"'+(active===id?' aria-current="page"':'')+'>'+
    icon(symbol,16)+'<span>'+esc(title(id,label))+'</span></button>').join('')+'</nav>'
}
