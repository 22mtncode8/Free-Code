import { esc, icon } from './ui.mjs'
import { t } from './i18n.mjs'

const tabs=[
  ['recommend','recommend','spark','Подбор'],
  ['library','library','drive','Загруженные'],
  ['api','api-hub','apiKey','API'],
  ['advanced','advanced-models','folder','Своя модель']
]

export function modelNav(active) {
  return '<nav class="model-nav" aria-label="'+esc(t('Модели'))+'">'+tabs.map(([id,action,symbol,label])=>
    '<button type="button" data-action="'+action+'"'+(active===id?' aria-current="page"':'')+'>'+
    icon(symbol,16)+'<span>'+esc(t(label))+'</span></button>').join('')+'</nav>'
}
