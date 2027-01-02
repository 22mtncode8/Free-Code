import { check } from '../validate.mjs'
import { checkEntry } from '../diagnostics/local.mjs'
import { layoutBrowser } from '../diagnostics/browser.mjs'

async function checkLayout(args,ctx) {
  ctx.signal.throwIfAborted()
  const entry=checkEntry(args.path)
  check(/\.html$/i.test(entry) && Object.keys(args).length===1,'Укажите только путь к HTML-файлу проекта.')
  // The assistant may inspect an unsaved page. The draft is never a tool
  // argument and even its destination need not exist in the project yet.
  if (typeof ctx.siteDraft!=='string') await ctx.input(entry)
  ctx.signal.throwIfAborted()
  return layoutBrowser(entry,ctx)
}

export const layoutPlugin={
  id:'layout',name:'Проверка вёрстки',icon:'monitor',category:'Разработка',
  description:'Проверяет локальную страницу на ширинах 320, 390 и 1280 пикселей в отдельном браузере.',
  instructions:'Проверь HTML через layout.check. Указывай ширину и найденные ошибки. При ok=null проверка неполная. Инструмент не нажимает кнопки и не проверяет логику действий.',
  tools:[{name:'layout.check',description:'Проверить вёрстку, загрузку изображений, подписи и ошибки JavaScript',
    args:{path:'путь к .html в проекте'},permissions:['read','browser','web','launch'],run:checkLayout}]
}
