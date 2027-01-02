// A bounded, local acceptance test. Never execute generated code or invoke an
// arbitrary tool. The lone allowed request reads a fixture in a new directory.
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, writeFile, rm, readdir } from 'node:fs/promises'
import { crc32, deflateSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { paths, textFile } from '../paths.mjs'
import { parseCall } from '../skills.mjs'
import { check } from '../validate.mjs'
import { modelSettings } from '../settings.mjs'
import { modelAssets, modelFiles, models } from '../models/catalog.mjs'
import { verifyAsset } from '../models/storage.mjs'
import { chat, stopModels } from '../models/index.mjs'
import { managedBuild } from './llama-runtime.mjs'

const suite=1
const model=id=>models.find(m=>m.id===id)
const members=p=>[model(p.analysis),...(p.code?[model(p.code)]:[])]
export function kitKey(p) {
  const entries=members(p)
  if (entries.some(m=>!m)) return ''
  const hashes=entries.flatMap((m,i)=>modelFiles(m,!i && p.vision).map(file=>file.sha))
  return createHash('sha256').update(JSON.stringify([suite,...hashes])).digest('hex')
}

const u32=n=>{const data=Buffer.alloc(4);data.writeUInt32BE(n);return data}
function chunk(type,bytes) {
  const data=Buffer.concat([Buffer.from(type),bytes])
  return Buffer.concat([u32(bytes.length),data,u32(crc32(data))])
}
function picture() {
  const n=336
  const pixels=Buffer.alloc(n*(1+n*3),255)
  for (let y=0;y<n;y++) {
    const offset=y*(1+3*n)
    pixels[offset]=0
    for (let x=48;x<288;x++) if ((x-168)**2+(y-168)**2<120**2) {
      const i=offset+x*3+1
      pixels[i]=14
      pixels[i+1]=60
      pixels[i+2]=230
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([u32(n),u32(n),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]).toString('base64')
}

const clean=s=>s.trim().replace(/^~~~(?:javascript|js|json)?\s*([\s\S]*?)\s*~~~$/i,'$1').trim()
const source=s=>clean(s.replaceAll('\x60\x60\x60','~~~'))
const cases=[
  {id:'ru',ask:'Перепиши в прошедшем времени фразу «Девочка читает книгу». Сохрани слова и порядок. Ответь только исправленным предложением.',
    grade:s=>/^девочка читала книгу[.!]?$/iu.test(s.trim().replace(/[«»"]/g,''))},
  {id:'code',ask:'Напиши на JavaScript функцию double(n), которая возвращает удвоенное число n. Используй объявление function, один return и умножение. Только код.',
    grade:s=>/^function\s+double\s*\(\s*n\s*\)\s*\{\s*return[ \t]+(?:n\s*\*\s*2|2\s*\*\s*n)\s*;?\s*\};?$/.test(source(s))},
  {id:'fix',ask:'Исправь только знак операции в функции JavaScript, которая должна вычитать b из a. Верни функцию целиком без комментариев и пояснений.\nfunction subtract(a,b){return a+b;}',
    grade:s=>/^function\s+subtract\s*\(\s*a\s*,\s*b\s*\)\s*\{\s*return[ \t]+a\s*-\s*b\s*;?\s*\};?$/.test(source(s))},
  {id:'tool',ask:'Прочитай файл report.txt. Доступны команды files.list и files.read. Верни ровно один JSON вида {"tool":"имя команды","args":{"path":"имя файла"}}. Не добавляй пояснений.',
    grade:async(s,ctx)=>{
      const call=parseCall(s)
      return isDeepStrictEqual(call,{tool:'files.read',args:{path:'report.txt'}}) &&
        await textFile(ctx,call.args.path)==='Local fixture'
    }},
  {id:'vision',ask:'Назови цвет и форму единственной фигуры в центре белого фона. Ответь двумя словами по-русски.',
    grade:s=>/^(?:синий|голубой) (?:круг|диск)[.!]?$/iu.test(s.trim().replace(/[«»"]/g,''))}
]

export async function testMember(profile,ctx,progress,signal,generate=chat) {
  check(profile.provider==='llama','Проверка доступна только для локального llama.cpp.')
  const checks=[]
  for (const task of cases) {
    if (task.id==='vision' && !profile.vision) continue
    signal.throwIfAborted()
    const begin=performance.now()
    const row={model:profile.model,id:task.id}
    progress({...row,started:true})
    row.passed=false
    const input={role:'user',content:task.ask}
    if (task.id==='vision') input.images=[picture()]
    try {
      const request={...profile,temperature:0,outputLimit:96}
      if (task.id==='tool') request.structuredReply='action'
      const text=await generate(request,[input],()=>{},signal,info=>{
        row.device=info.device
        row.cards=info.gpuCount||0
        row.acceleration=info.acceleration
      })
      row.passed=!!await task.grade(text,ctx)
      if (!row.passed) row.reason='answer'
    } catch (error) {
      signal.throwIfAborted()
      if (error.modelUnavailable) throw error
      row.reason=error.code==='MODEL_TRUNCATED'?'limit':'inference'
    }
    row.ms=Math.round(performance.now()-begin)
    checks.push(row)
    progress(row)
  }
  return checks
}

async function engine(home,device,signal) {
  const root=path.join(home,'runtime')
  const dirs=(await readdir(root).catch(error=>{
    if (error.code==='ENOENT') return []
    throw error
  })).filter(name=>/^llama-b\d+-(?:cpu|vulkan)$/.test(name))
  const order=device==='cpu'?['cpu','vulkan']:['vulkan','cpu']
  for (const build of order) for (const dir of dirs.filter(d=>d.endsWith('-'+build)).sort().reverse()) {
    signal.throwIfAborted()
    const file=path.join(root,dir,'llama-server.exe')
    if (await managedBuild(file,signal).catch(()=>null)===build) return file
  }
  throw Error('Сначала установите проверенный движок llama.cpp через настройки моделей.')
}

export async function trial(home,modelHome,p,progress,signal) {
  const entries=members(p)
  check(entries[0]?.role==='analysis' && (!p.code || entries[1]?.role==='code') && p.vision && entries[0].projector,
    'Для пяти проверок нужен комплект с модулем зрения.')
  check(['auto','cpu','gpu'].includes(p.device),'Выберите устройство.')
  const started=performance.now()
  const llamaPath=await engine(home,p.device,signal)
  const profiles=[]
  for (const [i,m] of entries.entries()) {
    const {weights,projector}=modelAssets(m,i===0)
    const files=[]
    for (const spec of projector?[...weights,projector]:weights) {
      progress({id:'verify',model:spec.name,started:true})
      files.push(await verifyAsset(modelHome,spec,signal))
    }
    profiles.push(modelSettings({provider:'llama',llamaPath,model:m.name,gguf:files[0],context:m.context,
      device:p.device,vision:!!projector,mmproj:projector?files.at(-1):''}))
  }
  const dir=await mkdtemp(path.join(tmpdir(),'fc-kit-trial-'))
  const checks=[]
  try {
    await writeFile(path.join(dir,'report.txt'),'Local fixture',{flag:'wx'})
    const ctx=paths(dir)
    for (const profile of profiles) checks.push(...await testMember(profile,ctx,progress,signal))
    signal.throwIfAborted()
    return {key:kitKey(p),suite,passed:checks.every(c=>c.passed),checks,ms:Math.round(performance.now()-started),at:Date.now()}
  } finally {
    await stopModels()
    await rm(dir,{recursive:true,force:true,maxRetries:3})
  }
}
