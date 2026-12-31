import {randomUUID} from 'node:crypto'
import {dpapi} from '../models/remote.mjs'
import {check,choice,string} from '../validate.mjs'
import {branchName,remote,repository} from './remote.mjs'
import {listFiles,prepare,selection,safeFile,checkedContent} from './manifest.mjs'

const changed='Подключение, ветка или файлы изменились. Проверьте отправку заново.'
const missing='Сначала подключите GitHub или GitLab на боковой панели.'
const actions=['status','read','draft']
export const forgeTool={
  name:'review.repository',
  description:'GitHub / GitLab. Ветки, просмотр файла или подготовка коммита и статического сайта Pages. Отправка только пользователем через меню GitHub / GitLab. Не запрашивай токен в чате.',
  permissions:['read','web'],
  args:{action:'status | read | draft',branch:'ветка',path:'путь для read',kind:'для draft: commit или pages',
    folder:'папка сайта относительно корня проекта',paths:'для draft: массив путей от корня проекта',message:'название коммита'},
  run:(args,ctx)=>ctx.forge(args,ctx.signal)
}

export function createForge({request=fetch,seal=process.platform==='win32'?dpapi:null}={}) {
  const local=new WeakMap()
  function state(store,id) {
    if(!local.has(store))local.set(store,new Map())
    const map=local.get(store)
    if(!map.has(id))map.set(id,{})
    return map.get(id)
  }
  async function run(store,input,signal=new AbortController().signal) {
    signal.throwIfAborted()
    const {id,root}=store.project(input.project)
    const {action}=input
    const slot=state(store,id),key='repository:'+id
    const current=()=>seal?store.get(key):slot.profile
    const profile=current()
    const guard=()=>{
      signal.throwIfAborted()
      check(current()?.id===profile?.id && store.project(id).root===root,changed)
      const {permissions}=store.config()
      check(permissions.web!=='deny','Разрешите интернет в настройках')
      if(!['connect','status'].includes(action)) check(permissions.read!=='deny','Разрешите чтение проекта')
    }
    function save(value) {
      if(seal) store.set(key,value)
      else slot.profile=value
      delete slot.preview
      delete slot.draft
    }
    if(action==='info') return {persistent:!!seal,profile:profile?repository(profile.service,profile.name):null,draft:slot.draft}
    if(action==='disconnect') {
      save(null)
      return true
    }
    if(action==='local') {
      check(store.config().permissions.read!=='deny','Разрешите чтение проекта')
      return listFiles(root,input.folder,signal)
    }
    guard()
    if(action==='connect') {
      const next={...repository(input.service,input.repository),id:randomUUID()}
      const token=string(input.token,'Токен',4096).trim()
      check(/^[\x21-\x7e]{8,4096}$/.test(token) && !next.name.includes(token),'Проверьте токен')
      const info=await remote(next,token,signal,guard,request).info()
      next.remoteId=info.id
      if(seal)next.sealed=await seal(true,token,next,signal)
      else next.token=token
      guard()
      save(next)
      return info
    }
    check(profile,missing)
    const endpoint=repository(profile.service,profile.name)
    check(endpoint.base===profile.base && endpoint.url===profile.url,changed)
    const token=seal?await seal(false,profile.sealed,profile,signal):profile.token
    const client=remote(endpoint,token,signal,guard,request)
    if(action==='pages' || action==='status' || action==='read') {
      const info=await client.info()
      check(info.id===profile.remoteId,changed)
      if(action==='pages')return client.pages()
      const branch=branchName(input.branch||info.defaultBranch)
      const head=await client.head(branch)
      check(head,'Ветка не найдена')
      if(action==='status') {
        const branches=await client.branches()
        const tree=await client.tree(head)
        const paths=tree.entries.flatMap(e=>{
          try {return [safeFile(e.path)]} catch {return []}
        })
        return {...info,branch,head,branches,files:paths.slice(0,1000),total:paths.length}
      }
      const path=safeFile(input.path)
      const {bytes}=await client.file(path,head)
      check(bytes.length<128*1024 && !bytes.includes(0),'Выберите текстовый файл до 128 КБ')
      checkedContent(bytes,token)
      return {branch,head,path,content:bytes.toString('utf8')}
    }
    if(action==='draft') {
      const options=selection(input)
      checkedContent(Buffer.from(JSON.stringify(options)),token)
      slot.draft=options
      return {repository:profile.name,...options,submitted:false,
        note:'Подборка подготовлена. Откройте GitHub / GitLab на боковой панели, просмотрите файлы и подтвердите отправку.'}
    }
    if(action==='preview') {
      delete slot.preview
      const options=selection(input)
      const {plan,digest}=await prepare({client,profile,root,input:options,signal,token})
      guard()
      const ticket=randomUUID()
      slot.preview={ticket,digest,options,expires:Date.now()+600000}
      return {...plan,ticket}
    }
    check(action==='submit','Неизвестная операция репозитория')
    const preview=slot.preview
    check(input.approved===true && preview && input.ticket===preview.ticket && preview.expires>Date.now() &&
      input.repository===profile.name && input.branch===preview.options.branch && !slot.busy,'Подтвердите выбранные файлы и ветку')
    delete slot.preview
    slot.busy=true
    try {
      const {plan,files,digest}=await prepare({client,profile,root,input:preview.options,signal,token})
      check(digest===preview.digest,changed)
      guard()
      const result=await client.write(plan,files)
      delete slot.draft
      return result
    } finally { slot.busy=false }
  }
  return run
}

export const forgeAction=createForge()
export async function forgeForAgent(store,project,args,signal) {
  choice(args.action,actions,'Действие')
  const result=await forgeAction(store,{...args,project},signal)
  if(args.action==='status') return {...result,files:result.files.slice(0,120),branches:result.branches.slice(0,20)}
  if(args.action==='read')return {...result,content:result.content.slice(0,12000)}
  return result
}
