import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { paths, readSmall } from '../paths.mjs'
import { check, string } from '../validate.mjs'
import { findItem, iconSvg, isReact, origin, reference } from '../../public/design-sources-lib.mjs'
import { notice } from './brief.mjs'
import { compileReact } from './react.mjs'

const sha=data=>createHash('sha256').update(data).digest('hex')
const directory=(id,item)=>'fc-design/'+id+'/'+item.name
const receipt=(ctx,dir,files)=>{
  const inventory=[...files].map(([name,value])=>[name,sha(value)]).sort(([a],[b])=>a<b?-1:a>b?1:0)
  return 'design-receipts/'+sha(JSON.stringify([ctx.root,ctx.projectId,dir,inventory]))+'.json'
}

function selection(id,name) {
  const item=findItem(id,string(name,'Позиция',96))
  check(item,'Сначала найдите точное название через '+id+'.search.')
  check(!item.linkOnly,'Проверьте условия и внешние ресурсы вручную. Исходник: '+origin(id,item.file))
  return item
}

async function materialize(id,item,label,ctx) {
  let files=new Map(),notices=notice(id,item)
  if (id==='lucide') {
    const title=string(label??'','Подпись',160,true).trim()||item.name.replaceAll('-',' ')
    files.set(item.name+'.svg',iconSvg(item.name,title))
  } else if (id==='awesome') {
    const palette=item.palette.map((color,i)=>'  --reference-'+(i+1)+': #'+color+';')
    files.set('palette.css',[':root {',...palette,'}',''].join('\n'))
    files.set('principles.md',['# '+item.name,reference(item),reference(item,true),
      'Создайте самостоятельную композицию без фирменных текстов, шрифтов и логотипов.',origin(id,item.file)].join('\n\n'))
  } else {
    check(isReact(id) && !ctx.telegram,'Зависимости компонентов устанавливаются на ПК.')
    const authorize=()=>{ctx.assertSiteAccess();ctx.authorizeInstall?.()}
    authorize()
    const result=await compileReact(id,item,{signal:ctx.signal,assertSiteAccess:authorize})
    files=result.files
    notices+='\n\n'+result.notices
    const escaped=notices.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    const preview=files.get('preview.html')
    const at=preview.lastIndexOf('</body>')
    files.set('preview.html',preview.slice(0,at)+'<template id="fc-design-notices">THIRD_PARTY_NOTICES\n'+escaped+'</template>'+preview.slice(at))
  }
  files.set('THIRD_PARTY_NOTICES',notices+'\n')
  return files
}

async function absent(file) {
  const existing=await lstat(file).catch(error=>{if(error.code!=='ENOENT') throw error})
  check(!existing,'Папка уже существует. Выберите другой элемент или откатите прежнюю установку.')
}

export async function addItem(id,args,ctx) {
  const item=selection(id,args.item)
  const dir=directory(id,item)
  const parent=path.posix.dirname(dir)
  ctx.assertSiteAccess()
  const base=await ctx.folder(parent,true)
  const target=path.join(base,item.name)
  await absent(target)
  const files=await materialize(id,item,args.label,ctx)
  ctx.assertSiteAccess()
  check(base===await ctx.folder(parent),'Папка проекта изменилась.')
  const temp=await mkdtemp(path.join(base,'.prepare-'))
  let published=false
  try {
    for (const [file,body] of files) {
      check(/^[A-Za-z0-9._-]+$/.test(file),'Недопустимый файл компонента.')
      await writeFile(await paths(temp).output(file),body,{flag:'wx'})
    }
    const record=receipt(ctx,dir,files)
    const home=paths(ctx.home)
    const vault=await home.folder('design-receipts',true)
    const data=JSON.stringify({dir,files:[...files.keys()]})
    await writeFile(path.join(vault,path.basename(record)),data,{flag:'wx'}).catch(error=>{if(error.code!=='EEXIST') throw error})
    ctx.assertSiteAccess()
    check(base===await ctx.folder(parent),'Папка проекта изменилась.')
    await absent(target)
    await rename(temp,target)
    published=true
    const preview=files.has('preview.html')?dir+'/preview.html':undefined
    return {path:dir,preview,files:[...files.keys()],source:origin(id,item.file),undo:id+'.undo'}
  } finally {
    if (!published && await ctx.folder(parent)===base) await rm(temp,{recursive:true,force:true})
  }
}

export async function undoItem(id,args,ctx) {
  const item=selection(id,args.item)
  const dir=directory(id,item)
  ctx.assertSiteAccess()
  const source=await ctx.folder(dir)
  const entries=await readdir(source,{withFileTypes:true})
  const changed='Состав папки изменён или запись установки отсутствует. Файлы сохранены.'
  check(entries.length>0 && entries.length<=16 && entries.every(e=>e.isFile()),changed)
  const files=new Map()
  for (const e of entries) files.set(e.name,await readSmall(await ctx.input(dir+'/'+e.name),8*1024**2))
  const record=receipt(ctx,dir,files)
  await paths(ctx.home).input(record).catch(()=>{throw Error(changed)})
  const archive='fc-design/.undo-'+randomUUID()
  const target=path.join(await ctx.folder('fc-design'),path.basename(archive))
  ctx.assertSiteAccess()
  check(source===await ctx.folder(dir),'Папка проекта изменилась.')
  await rename(source,target)
  return {removed:dir,recovery:archive}
}
