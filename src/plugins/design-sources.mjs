import { string } from '../validate.mjs'
import { addItem, undoItem } from '../design-sources/install.mjs'
import { sources, search, count, availableCount, isReact, reference, origin } from '../../public/design-sources-lib.mjs'

export { designBrief, embedDesignAssets } from '../design-sources/brief.mjs'

const descriptions={
  lucide:['image','Поиск SVG по смыслу, предпросмотр и доступные подписи. В проект попадёт только выбранная иконка.'],
  reactbits:['spark','Живые примеры React. Компонент загружается прямо с GitHub для сайта. Отдельное распространение запрещено.'],
  awesome:['globe','Композиция, сетка, типографика и цвет по референсам, включая Apple и Tesla.'],
  motion:['play','Переходы, жесты и состояния React с учётом настройки уменьшенного движения.'],
  shadcn:['blocks','Редактируемые компоненты React, поля, карточка и таблица с согласованными стилями.'],
  radix:['panel','Доступные диалоги, вкладки и меню с клавиатурным управлением.']
}

export const designPlugins=Object.values(sources).map(({id,name,author,license})=>{
  const [icon,summary]=descriptions[id]
  const react=isReact(id),item='Точное название из '+id+'.search'
  const total=count(id),available=availableCount(id)
  return {
    id,name,icon,category:'Разработка',
    description:summary+' '+(available===total?total:available+' из '+total+' для установки')+' · '+author+' · '+license,
    instructions:'Search with '+id+'.search first. Use an exact installable name with '+id+'.add to create a new isolated folder fc-design/'+id+'/NAME only if requested. '+id+'.undo archives an unchanged installation. Keep THIRD_PARTY_NOTICES. '+
      (react?'Inspect the editable React project and use preview.html for a real built demo. Never put JSX into standalone HTML. ':'')+
      (id==='reactbits'?'Use only inside an end product. No redistribution of components or tools.':'')+
      (id==='awesome'?'Use principles only. Do not copy brand assets, text or pages.':''),
    tools:[
      {name:id+'.search',description:'Найти в локальном индексе '+name,args:{query:'Запрос на русском или английском'},permissions:['read'],
        async run({query=''}) {
          const matches=search(id,string(query,'Поиск',120,true),15)
          return {name,total,available,author,license,source:origin(id),items:matches.map(i=>({
            item:i.name,installable:!i.linkOnly,preview:id==='awesome'?reference(i):i.type||i.tags?.slice(0,100),file:origin(id,i.file)
          }))}
        }},
      {name:id+'.add',description:react?'Установить и собрать '+name+' с npm в новой папке проекта':'Добавить в проект из '+name,
        args:{item,...(id==='lucide'?{label:'Доступная подпись иконки'}:{})},
        permissions:react?['read','write','web','shell','launch']:['read','write'],alwaysAsk:true,
        run:(args,ctx)=>addItem(id,args,ctx)},
      {name:id+'.undo',description:'Переместить неизменённую установку '+name+' в архив проекта',args:{item},
        permissions:['read','write','remove'],alwaysAsk:true,run:(args,ctx)=>undoItem(id,args,ctx)}
    ]
  }
})
