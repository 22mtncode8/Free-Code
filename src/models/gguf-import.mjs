// https://github.com/ggml-org/ggml/blob/master/docs/gguf.md
// Only inspect a bounded prefix. No model code, templates or tokenizer data
// is interpreted. Parameter estimates are not permission-tier evidence.
import path from 'node:path'
import { open } from 'node:fs/promises'
import { check } from '../validate.mjs'
import { sourceChoices } from './origins.mjs'

const part=/^(.*)-(\d{5})-of-(\d{5})\.gguf$/i
const maxPrefix=64*1024**2
const incomplete=Symbol('incomplete')
const invalid='Некорректный заголовок GGUF.'
const widths=[1,1,2,2,4,4,4,1,0,0,8,8,8]

export function orderedGGUF(files,expand=false) {
  check(files.length>0 && files.length<=1024,'Выберите от одной до 1024 частей GGUF.')
  const match=part.exec(files[0])
  if (!match) {
    check(files.length===1 && !/-\d+-of-\d+\.gguf$/i.test(files[0]),'Выберите одну модель или все части в формате -00001-of-00002.gguf.')
    return [...files]
  }
  const [,stem,index,total]=match
  const n=Number(total)
  check(n>=1 && n<=1024 && Number(index)>0 && Number(index)<=n,'Проверьте номера частей GGUF.')
  const expected=Array.from({length:n},(_,i)=>stem+'-'+String(i+1).padStart(5,'0')+'-of-'+total+path.extname(files[0]))
  if (!expand || files.length>1) {
    const found=new Set(files)
    const missing=expected.find(file=>!found.has(file))
    check(!missing && files.length===n,'Нужен полный набор частей одной модели GGUF.'+(missing?' Отсутствует '+missing:''))
  }
  return expected
}

function decode(bytes,size) {
  let pos=0
  const take=n=>{
    check(Number.isSafeInteger(n) && n>=0 && pos+n<=size,invalid)
    if (pos+n>bytes.length) throw incomplete
    const start=pos
    pos+=n
    return start
  }
  const u32=()=>bytes.readUInt32LE(take(4))
  const u64=()=>{
    const n=Number(bytes.readBigUInt64LE(take(8)))
    check(Number.isSafeInteger(n),invalid)
    return n
  }
  const text=(max=65535)=>{
    const length=u64()
    check(length<=max,invalid)
    const start=take(length)
    return bytes.toString('utf8',start,pos)
  }
  const value=(type,keep)=>{
    check(type<=12,invalid)
    if (type===8) {
      const length=u64(),start=take(length)
      if (keep && length<=2048) return bytes.toString('utf8',start,pos)
    } else if (type===9) {
      const subtype=u32(),count=u64()
      check(subtype<=12 && subtype!==9 && count<=4000000,invalid)
      if (subtype===8) for (let i=0;i<count;i++) take(u64())
      else take(widths[subtype]*count)
    } else {
      const start=take(widths[type])
      if (keep && type!==6 && type!==12) {
        const n=widths[type]===8?Number(bytes.readBigUInt64LE(start)):bytes.readUIntLE(start,widths[type])
        if (Number.isSafeInteger(n)) return n
      }
    }
  }
  check(u32()===0x46554747 && [2,3].includes(u32()),'Нужен файл GGUF версии 2 или 3.')
  const tensors=u64(),fields=u64()
  check(tensors<=200000 && fields<=100000,invalid)
  const meta=Object.create(null)
  for (let i=0;i<fields;i++) {
    const key=text()
    const keep=/^(?:general\.(?:architecture|name|type|basename|organization|finetune|repo_url|url|source\.(?:repo_url|url)|alignment)|split\.(?:no|count|tensors\.count)|[a-z0-9_]+\.context_length)$/.test(key)
    const data=value(u32(),keep)
    if (keep) {
      check(!Object.hasOwn(meta,key),invalid)
      meta[key]=data
    }
  }
  let elements=0,offset=0
  for (let i=0;i<tensors;i++) {
    text(255)
    const rank=u32()
    check(rank>0 && rank<=4,invalid)
    let count=1
    for (let n=0;n<rank;n++) count*=u64()
    check(count>0 && Number.isSafeInteger(count),invalid)
    elements+=count
    u32()
    offset=Math.max(offset,u64())
  }
  const alignment=meta['general.alignment']??32
  check(Number.isInteger(alignment) && alignment>=1 && alignment<=65536 && (alignment & (alignment-1))===0,invalid)
  check(!tensors || Math.ceil(pos/alignment)*alignment+offset<size,invalid)
  check(Number.isSafeInteger(elements),invalid)
  return {meta,tensors,elements}
}

export async function inspectGGUFHeader(file,signal) {
  const handle=await open(file,'r')
  try {
    const info=await handle.stat()
    check(info.isFile() && info.size>=24,invalid)
    for (let length=Math.min(info.size,256*1024);;length=Math.min(info.size,maxPrefix,length*4)) {
      signal.throwIfAborted()
      const bytes=Buffer.alloc(length)
      let done=0
      while (done<bytes.length) {
        const {bytesRead}=await handle.read(bytes,done,length-done,done)
        check(bytesRead>0,invalid)
        done+=bytesRead
      }
      try { return decode(bytes,info.size) }
      catch (error) {
        if (error!==incomplete) throw error
        check(length<maxPrefix && length<info.size,'Не удалось безопасно прочитать заголовок GGUF в пределах 64 МБ.')
      }
    }
  } finally { await handle.close() }
}

export function ggufInfo(headers) {
  const meta=headers[0].meta
  const arch=meta['general.architecture']
  check(typeof arch==='string' && /^[a-z0-9_-]{1,60}$/i.test(arch) && arch!=='clip' &&
    (!meta['general.type'] || meta['general.type']==='model'),'Нужна языковая модель GGUF, а не адаптер или отдельный проектор.')
  const tensors=headers.reduce((sum,h)=>sum+h.tensors,0)
  check(tensors>0,invalid)
  for (const [i,h] of headers.entries()) {
    if (headers.length>1 || h.meta['split.count']!=null) {
      check(h.meta['split.count']===headers.length && h.meta['split.no']===i &&
        (h.meta['split.tensors.count']==null || h.meta['split.tensors.count']===tensors) &&
        (h.meta['general.architecture']==null || h.meta['general.architecture']===arch),
      'Номера или метаданные частей GGUF не совпадают.')
    }
  }
  const name=typeof meta['general.name']==='string'?meta['general.name'].replace(/[\p{C}]/gu,' ').trim().slice(0,160):''
  const context=meta[arch+'.context_length']
  const elements=headers.reduce((sum,h)=>sum+h.elements,0)
  return {arch,name,context:Number.isInteger(context)?Math.max(1024,Math.min(context,8192)):4096,elements,meta}
}

const canonical=s=>s.toLowerCase().replace(/[^a-z0-9]/g,'')
// A parent model alone is not evidence that the file is that model. Require
// the full variant, a direct upstream reference and a compatible tensor count.
export function originCandidates({arch,name,elements,meta}) {
  const architecture={llama:'LlamaForCausalLM',qwen2:'Qwen2ForCausalLM'}[arch]
  if (!architecture || !name || !Number.isSafeInteger(elements)) return []
  const refs=['general.source.repo_url','general.source.url','general.repo_url','general.url']
    .map(key=>meta[key]).filter(s=>typeof s==='string' && /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/?$/i.test(s))
    .map(s=>s.replace(/^https:\/\/huggingface\.co\//i,'').replace(/\/$/,'').toLowerCase())
  return sourceChoices.filter(s=>{
    const normalized=canonical(s.name.split('/')[1])
    const tune=meta['general.finetune']
    return s.architecture===architecture && Math.abs(elements/s.parameters-1)<=.065 &&
      [normalized,canonical(s.name)].includes(canonical(name)) && refs.includes(s.name.toLowerCase()) &&
      (!tune || typeof tune==='string' && normalized.endsWith(canonical(tune)))
  }).map(s=>s.key)
}
