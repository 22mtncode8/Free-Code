import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { validateFunding } from './funding.mjs'
import { makeArchive, makeSource } from './source.mjs'
import { catalog } from '../src/catalog.mjs'
import { permissions } from '../src/settings.mjs'
import { languages } from '../public/languages.mjs'
import { catalogLanguages } from '../public/catalog-languages.mjs'
import { designExamples } from '../public/design-sources-languages.mjs'

const root = fileURLToPath(new URL('../',import.meta.url))
const symbols = readFileSync(path.join(root,'site','icons.svg'),'utf8')
const name = 'Free-Code-win-x64.zip'
const setup = 'Free-Code-Setup-x64.exe'
const folder = path.join(root,'dist','site')

function escape(s) {
  return String(s).replace(/[&"<>]/g,c=>({'&':'&amp;','"':'&quot;','<':'&lt;','>':'&gt;'}[c]))
}

export function repoUrl(slug) {
  if (!slug) return ''
  if(!/^[a-z\d][\w.-]*\/[a-z\d_.-]+$/i.test(slug) || ['.','..'].includes(slug.split('/')[1])) throw Error('Укажите GITHUB_REPOSITORY в формате владелец/репозиторий')
  return 'https://github.com/'+slug
}

const example = {
  ...designExamples,
  navigator:'Найди символ calculate',
  quality:'Проверь код index.html',
  layout:'Проверь вёрстку index.html',
  files:'Покажи список файлов проекта',
  code:'Замени в price.py название discount на discount_percent и покажи правку.',
  terminal:'Запусти тесты проекта и найди причину первой ошибки.',
  review:'Проверь изменения Git и укажи, какие граничные случаи стоит проверить.',
  video:'Собери из записи три ярких момента по 10 секунд. Сделай вертикальный ролик с озвучкой.',
  animation:'Сделай трёхсекундную анимацию с вращением фигур и сохрани в APNG.',
  speech:'Озвучь текст: Добро пожаловать в Free Code!',
  sound:'Создай звук whoosh',
  image:'Создай PNG размером 960 × 540 с солнцем на градиентном фоне.',
  telegram:'Как подключить телефон к Free Code через Telegram?',
  desktop:'Покажи, какие окна открыты на рабочем столе.',
  web:'Открой сайт в отдельном браузере и найди поля формы регистрации.',
  roblox:'Создай серверный скрипт Luau, который начисляет очко при касании финиша.',
  unity:'Определи версию Unity и создай компонент вращения объекта на C#.'
}

function icon(id) {
  return '<svg class="ico" aria-hidden="true"><use href="#icon-'+id+'"/></svg>'
}

function plugin(p) {
  const title=escape(p.name)
  const rights=[...new Set(p.tools.flatMap(t=>t.permissions))].map(k=>'<span data-i18n="perm.'+escape(k)+'">'+escape(permissions[k][0])+'</span>')
  const tools=p.tools.map(t=>'<li><code>'+escape(t.name)+'</code><span data-i18n="'+escape(t.name)+'">'+escape(t.description)+'</span></li>').join('')
  return [
    '<article data-category="'+escape(p.category)+'">',
    '<button type="button" class="plugin" data-plugin="'+p.id+'" aria-haspopup="dialog">',
    '<span class="glyph">'+icon(p.id)+'</span><span class="plugin-label"><strong data-i18n="'+p.id+'">'+title+'</strong>',
    '<span data-i18n="'+p.id+'.about">'+escape(p.description)+'</span></span>'+icon('arrow')+'</button>',
    '<template id="about-'+p.id+'"><div class="plugin-heading"><span class="glyph">'+icon(p.id)+'</span>',
    '<div><small data-i18n="'+escape(p.category)+'">'+escape(p.category)+'</small><h2 id="plugin-title-'+p.id+'" data-i18n="'+p.id+'">'+title+'</h2></div></div>',
    '<p data-i18n="'+p.id+'.about">'+escape(p.description)+'</p><h3 data-i18n="try">Попробуйте в чате</h3>',
    '<div class="prompt"><p data-i18n="'+p.id+'.example">'+escape(example[p.id]||p.instructions)+'</p>',
    '<button class="round" data-copy="prompt" data-aria="copy" aria-label="Скопировать пример">'+icon('copy')+'</button></div>',
    '<h3 data-i18n="tools">Инструменты</h3><ul class="tools">'+tools+'</ul>',
    '<h3 data-i18n="rights">Разрешения</h3><p>'+rights.join(' · ')+'</p>',
    '<p class="footnote" data-i18n="install">Установите плагин и опишите задачу в чате обычными словами.</p>',
    '</template></article>'
  ].join('')
}

export function pageTemplate(source, info) {
  const repository=repoUrl(info.repository)
  const donation=info.donation?validateFunding(info.donation):''
  const external = href=>'href="'+escape(href)+'" target="_blank" rel="noopener noreferrer"'
  const tokens={
    symbols,
    repositorySlug:repository?escape(info.repository):'',
    statsOrigin:repository?'https://api.github.com':"'none'",
    bytes:escape(info.bytes),
    languageOptions:languages.filter(([, ,name])=>name).map(([id,label])=>
      '<option lang="'+escape(id)+'" value="'+escape(id)+'" dir="auto">'+escape(label)+'</option>').join(''),
    catalogLocales:JSON.stringify(catalogLanguages).replaceAll('<','\\u003c'),
    fundingLabel:donation?'available':'unavailable',
    version:escape(info.version), size:escape((info.bytes/1e6).toFixed(1).replace('.',',')),
    download:setup, portable:name, portableSha:escape(info.portableSha||''), portableBytes:escape(info.portableBytes||0), sha256:escape(info.sha),
    repository:repository?external(repository):'href="Free-Code-source.zip" download data-info="github" aria-haspopup="dialog"',
    donation:donation?external(donation):'href="#support" data-info="donate" aria-haspopup="dialog"',
    support:donation?'Поддержка добровольна. Все функции доступны бесплатно.':'Ссылка на донаты пока не добавлена. Все функции доступны бесплатно.',
    pluginCount:catalog.length, toolCount:catalog.reduce((sum,p)=>sum+p.tools.length,0),
    plugins:catalog.map(plugin).join('\n')
  }
  return source.replace(/\{\{(\w+)\}\}/g,(_,key)=>{
    if(!Object.hasOwn(tokens,key)) throw Error('Неизвестный параметр сайта '+key)
    return tokens[key]
  })
}

async function checksum(file) {
  const hash=createHash('sha256')
  for await (const part of createReadStream(file)) hash.update(part)
  return hash.digest('hex')
}

async function build() {
  const dist=path.join(root,'dist')
  const release=path.join(dist,setup)
  const portable=path.join(dist,name)
  const portableData=await stat(portable).catch(()=>null)
  const data=await stat(release).catch(()=>null)
  if(!data?.isFile() || !portableData?.isFile())throw Error('Сначала соберите установщик и архив командой npm run package')
  const source=path.join(root,'site')
  const page=await readFile(path.join(source,'index.html'),'utf8')
  const {version}=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'))
  const {url}=JSON.parse(await readFile(path.join(root,'support.json'),'utf8'))
  await mkdir(folder,{recursive:true})
  const temporary=path.join(folder,setup+'.part')
  try {
    await copyFile(release,temporary)
    const sha=await checksum(temporary)
    await copyFile(portable,path.join(folder,name))
    const portableSha=await checksum(path.join(folder,name))
    const html=pageTemplate(page,{version,portableSha,portableBytes:portableData.size,bytes:data.size,sha,repository:process.env.GITHUB_REPOSITORY||'22mtncode8/Free-Code',donation:url})
    const sourceZip=await makeSource(root)
    await copyFile(path.join(dist,sourceZip),path.join(folder,sourceZip))
    const assets=[setup,name,sourceZip,'index.html','SHA256SUMS.txt','free-code.png']
    for(const entry of await readdir(source,{withFileTypes:true})) {
      if(!entry.isFile() || !/^[a-z0-9_-]+\.(css|js|svg|png|webp|woff2|ttf)$/i.test(entry.name) && entry.name!=='Onest-OFL.txt')continue
      await copyFile(path.join(source,entry.name),path.join(folder,entry.name))
      assets.push(entry.name)
    }
    await copyFile(path.join(root,'docs','free-code.png'),path.join(folder,'free-code.png'))
    await rename(temporary,path.join(folder,setup))
    const sums=sha+'  '+setup+'\n'+portableSha+'  '+name+'\n'+await checksum(path.join(folder,sourceZip))+'  '+sourceZip+'\n'
    await writeFile(path.join(folder,'SHA256SUMS.txt'),sums)
    await writeFile(path.join(folder,'index.html'),html)
    const siteZip=await makeArchive(folder,dist,'Free-Code-site.zip',assets)
    await writeFile(path.join(dist,'SHA256SUMS.txt'),sums+await checksum(path.join(dist,siteZip))+'  '+siteZip+'\n')
    console.log('Готово · dist/site/index.html · '+sha)
  } finally {await rm(temporary,{force:true})}
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) await build()
