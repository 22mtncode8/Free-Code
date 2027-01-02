import { execFile } from 'node:child_process'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { check, string } from '../validate.mjs'
import { apiServices } from '../../public/api-services.mjs'
import { profileId } from './remote-config.mjs'
import { apiBase, fetchModels, streamRemote } from './remote-transport.mjs'
import { profileFor } from './router.mjs'
import { cloudPlan, cloudStatus, cloudModel, cloudChat } from './cloud-chain.mjs'
import { cloudProviders, cloudSpec } from '../../public/cloud-catalog.mjs'
import { defaults } from '../settings.mjs'

const persistent=process.platform==='win32'
const sessions=new WeakMap()
const missing='Подключение API не найдено. Добавьте ключ заново.'
const fixedScript=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$p=[Console]::In.ReadToEnd() | ConvertFrom-Json
$v=[Convert]::FromBase64String($p.value)
$entropy=[Convert]::FromBase64String($p.entropy)
$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
try {
  if($p.seal){
    $out=[Security.Cryptography.ProtectedData]::Protect($v,$entropy,$scope)
  } else {
    $out=[Security.Cryptography.ProtectedData]::Unprotect($v,$entropy,$scope)
  }
  [Console]::Write([Convert]::ToBase64String($out))
} finally {
  [Array]::Clear($v,0,$v.Length)
  if($out){[Array]::Clear($out,0,$out.Length)}
}
`
const encoded=Buffer.from(fixedScript,'utf16le').toString('base64')

// Bind each encrypted credential to the chosen service, account ID and HTTPS
// destination. Never pass a credential in argv, the environment or a file.
export function dpapi(seal,value,{id,service,base},signal) {
  signal?.throwIfAborted()
  const entropy=Buffer.from(JSON.stringify(['Free Code API v1',id,service,base])).toString('base64')
  const program=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const args=['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded]
  return new Promise((resolve,reject)=>{
    const child=execFile(program,args,{signal,timeout:30000,maxBuffer:64*1024,windowsHide:true},(error,out)=>{
      if(signal?.aborted) return reject(signal.reason)
      if(error || !/^[a-zA-Z0-9+/]+=*$/.test(out))
        return reject(Error('Windows не удалось защитить или прочитать ключ API. Проверьте учётную запись.'))
      resolve(seal?out:Buffer.from(out,'base64').toString('utf8'))
    })
    child.stdin.on('error',()=>{}) // The exit callback reports launch and pipe failures.
    child.stdin.end(JSON.stringify({seal,entropy,value:seal?Buffer.from(value).toString('base64'):value}))
  })
}

function metadata({id,name,service,base,models}) {
  profileId(id)
  const preset=apiServices.find(item=>item.id===service)
  check(preset,'Выберите сервис API')
  if (preset.base) {
    check(!base || base===preset.base,'Адрес сервиса API не совпадает')
    base=preset.base
  } else base=apiBase(base)
  const label=string(name||'','Название подключения',100,true).trim() || (preset.base?preset.name:new URL(base).hostname)
  check(!/[\x00-\x1f\x7f]/.test(label),'Укажите название подключения')
  // A legacy or manually entered API profile has no verified free model list.
  // Never infer its eligibility from a matching host or a name supplied by the UI.
  const allowed=Array.isArray(models)?models.filter(model=>cloudSpec(service,model)):null
  return {id,name:label,service,base,...(allowed?{models:allowed}:{})}
}

function credential(value,profile) {
  const key=string(value,'Ключ API',8192).trim().replace(/^Bearer +/i,'')
  check(/^[\x21-\x7e]+$/.test(key),'Проверьте ключ API')
  check(!profile.name.includes(key) && !profile.base.includes(key),'Не вставляйте ключ в имя или адрес подключения')
  return key
}

function records(store) {
  check(store && typeof store.get==='function',missing)
  return (persistent?store.get('apiProfiles'):sessions.get(store)) || []
}

function change(store,work) {
  store.transaction(()=>{
    const next=work(records(store))
    if (persistent) store.set('apiProfiles',next)
    else sessions.set(store,next)
  })
}

function find(store,id) {
  profileId(id)
  const row=records(store).find(p=>p.id===id)
  check(row,missing)
  return row
}

export function remoteState(store) {
  return {persistent,profiles:records(store).map(metadata),cloud:cloudStatus(store)}
}

const roles=['default','analysis','code','vision']
function permits(current,requested) {
  return current?.provider==='remote' && current.profileId===requested.profileId && current.cloudId===requested.cloudId &&
    current.model===requested.model && (!requested.vision || current.vision)
}

// Compare the destinations actually used by the assistant. Merely toggling
// routing can activate a dormant API role, or send a local role to the
// remote main model. Other preferences do not require renewed consent.
export function checkRemoteChange(store,before,after,consent) {
  for(const role of roles) {
    const next=profileFor(after,role)
    if(next.provider!=='remote' || permits(profileFor(before,role),next)) continue
    check(!next.cloudId,'Выберите очередь в разделе «Облако»')
    find(store,next.profileId)
    check(consent===next.profileId,'Подтвердите отправку данных выбранному API')
  }
}

async function connection(store,id,signal) {
  const row=find(store,id)
  const profile=metadata(row)
  const key=persistent ? await dpapi(false,row.sealed,profile,signal) : row.key
  check(persistent?find(store,id).sealed===row.sealed:find(store,id)===row,missing)
  return {...profile,key:credential(key,profile)}
}

export function prepareCloud(store,input) {
  const profiles=records(store).map(metadata)
  const plan=cloudPlan(input,profiles)
  const original=store.config()
  // Resolve and validate the user's choice before stopping the old runtime.
  // The actual switch is synchronous, after cancellation and state checks.
  return ()=>{
    check(isDeepStrictEqual(original,store.config()) && isDeepStrictEqual(profiles,records(store).map(metadata)),
      'Настройки изменились. Повторите выбор.')
    const {model,routing}=original
    return store.transaction(()=>{
      if(model.provider!=='remote') store.set('beforeApi',{model,
        routing:Object.values(routing).some(p=>p?.provider==='remote')?defaults.routing:routing})
      const prior=store.get('cloudPlan')?.choices
      if(prior)plan.choices=Object.fromEntries(Object.entries(prior).filter(([,service])=>
        plan.routes.some(route=>route.service===service)))
      store.set('cloudPlan',plan)
      store.set('modelWelcome',true)
      return store.configure({model:cloudModel(plan),routing:{...defaults.routing,enabled:false},taskMode:'normal'})
    })
  }
}

function cloudMember(store,id) {
  return store.get('cloudPlan')?.routes.some(r=>r.keyIds.includes(id))
}

export async function remoteAction(store,input,signal) {
  signal?.throwIfAborted()
  const {op,id}=input
  if (op==='apiRemove') {
    change(store,rows=>{
      find(store,id)
      const {model,routing}=store.config()
      check(![model,...Object.values(routing)].some(m=>m?.provider==='remote' && m.profileId===id),
        'Сначала отключите этот API в основной модели и её ролях')
      if(cloudMember(store,id)) {
        check(!store.config().model.cloudId,'Сначала отключите этот ключ в разделе «Облако»')
        store.set('cloudPlan',null)
      }
      return rows.filter(row=>row.id!==id)
    })
    return true
  }
  const cloudKey=op==='cloudKey'
  check(op==='apiSave' || op==='apiModels' || cloudKey,'Неизвестная операция API')
  if(cloudKey) check(!id && cloudProviders.some(p=>p.id===input.service),'Выберите облачный сервис')
  if (op==='apiModels' && id && !input.key) return fetchModels(await connection(store,id,signal),signal)

  const previous=id?find(store,id):null
  const profile=metadata({id:id||randomUUID(),service:input.service||previous?.service,
    base:input.base||previous?.base,name:input.name||previous?.name})
  if(previous) check(profile.base===previous.base && profile.service===previous.service,
    'Для другого адреса создайте новое подключение API')
  const key=credential(input.key,profile)
  if(op==='apiModels') return fetchModels({...profile,key},signal)
  let models
  if(cloudKey) {
    models=(await fetchModels({...profile,key},signal)).map(row=>row.name).filter(model=>cloudSpec(profile.service,model))
    check(models.length,'У этого аккаунта нет доступных моделей из бесплатного каталога')
  }
  const record=persistent?{...profile,sealed:await dpapi(true,key,profile,signal)}:{...profile,key}
  if(cloudKey) record.models=models
  signal?.throwIfAborted()
  change(store,rows=>{
    if(!previous) return [...rows,record]
    if(cloudMember(store,id)) {
      check(!store.config().model.cloudId,'Перед заменой ключа отключите облако')
      store.set('cloudPlan',null)
    }
    const latest=find(store,id)
    check(persistent?latest.sealed===previous.sealed:latest===previous,'Подключение изменилось. Повторите сохранение.')
    return rows.map(row=>row.id===id?record:row)
  })
  return cloudKey?{...profile,models}:profile
}

export async function remoteChat(config,messages,onToken,signal,onRuntime) {
  const store=config.remoteStore
  if(config.cloudId) return cloudChat({store,config,messages,onToken,onRuntime,signal,
    connect:(id,abort)=>connection(store,id,abort)})
  const profile=await connection(config.remoteStore,config.profileId,signal)
  // An agent may be holding an old config after the user disconnected it.
  const active=config.remoteStore.config()
  check(roles.some(role=>permits(profileFor(active,role),config)),'Подключение API больше не выбрано')
  return streamRemote(profile,{model:config.model,messages,stream:true},onToken,signal,
    {onModel:model=>onRuntime?.({model,service:profile.service,remote:true})})
}
