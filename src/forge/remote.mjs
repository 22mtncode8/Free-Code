import {check, choice, string} from '../validate.mjs'

const enc=encodeURIComponent
const segment=path=>path.split('/').map(enc).join('/')
const sha=value=>{
  check(/^[0-9a-f]{40,64}$/.test(value),'Сервис вернул неверный идентификатор версии')
  return value
}
export const pagesBranch='free-code-pages'
export function branchName(name) {
  check(/^[a-zA-Z0-9_-][a-zA-Z0-9._/-]*$/.test(string(name,'Ветка',200)) &&
    !name.includes('..') && !name.includes('/.') && !name.includes('//') && !/[/.]$|\.lock$/i.test(name),
  'Проверьте название ветки')
  return name
}
export function repository(service,repository) {
  const github=choice(service,['github','gitlab'],'Сервис')==='github'
  const host=github?'github.com':'gitlab.com'
  const input=string(repository,'Репозиторий',400).trim()
  const name=input.replace('https://'+host+'/','').replace(/\/$/,'').replace(/\.git$/,'')
  const parts=name.split('/')
  check((github?parts.length===2:parts.length>=2) && parts.every(p=>/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(p)&&!p.includes('..')),
    'Укажите путь вида owner/project или ссылку на репозиторий')
  return {service,name,url:'https://'+host+'/'+name,
    base:github?'https://api.github.com/repos/'+name:'https://gitlab.com/api/v4/projects/'+enc(name)}
}

async function body(response) {
  if (!response.body) return null
  let size=0
  const chunks=[]
  for await (const chunk of response.body) {
    size+=chunk.byteLength
    check(size<=6*1024*1024,'Слишком большой ответ сервиса')
    chunks.push(chunk)
  }
  if (!size) return null
  try {return JSON.parse(Buffer.concat(chunks).toString('utf8'))}
  catch {throw Error('Сервис вернул неверный ответ')}
}

export function remote(profile,token,signal,guard,request=fetch) {
  const {base,url,service}=profile
  const github=service==='github'
  const headers={'User-Agent':'Free-Code','Accept':github?'application/vnd.github+json':'application/json',
    ...(github?{Authorization:'Bearer '+token}:{'PRIVATE-TOKEN':token})}
  async function call(path,method='GET',data,optional=false) {
    guard()
    signal.throwIfAborted()
    const timeout=AbortSignal.timeout(30000)
    let response
    try {
      response=await request(base+path,{method,headers:data?{...headers,'Content-Type':'application/json'}:headers,
        body:data?JSON.stringify(data):undefined,redirect:'error',signal:AbortSignal.any([signal,timeout])})
    } catch {
      signal.throwIfAborted()
      throw Error('Нет ответа от сервиса. Проверьте подключение и статус ветки.')
    }
    if (!response.ok) {
      await response.body?.cancel()
      if (optional && response.status===404) return null
      const status=response.status
      const reason=[401,403,404].includes(status)?'Проверьте репозиторий, токен и права доступа':
        [409,422].includes(status)?'Проверьте ветку и изменения в репозитории':'Ошибка сервиса'
      throw Error(reason+' · HTTP '+status)
    }
    return body(response)
  }
  async function info() {
    const row=await call('')
    const name=github?row.full_name:row.path_with_namespace
    check(name?.toLowerCase()===profile.name.toLowerCase(),'Репозиторий не совпадает с адресом подключения')
    check(row.default_branch && !row.empty_repo,'Добавьте первый коммит в репозиторий, например README')
    return {repository:name,service,url,defaultBranch:branchName(row.default_branch),
      public:github?row.private===false:row.visibility==='public',id:String(row.id)}
  }
  async function branches() {
    const list=await call((github?'/branches':'/repository/branches')+'?per_page=100')
    return list.map(row=>({name:row.name,sha:sha(github?row.commit.sha:row.commit.id),protected:!!row.protected}))
  }
  async function head(name) {
    const row=await call((github?'/branches/':'/repository/branches/')+enc(branchName(name)),'GET',null,true)
    if(!row)return null
    check(row.name===name,'Проверьте название ветки')
    return sha(github?row.commit.sha:row.commit.id)
  }
  async function tree(ref) {
    sha(ref)
    if(github) {
      const row=await call('/git/trees/'+ref+'?recursive=1')
      check(!row.truncated && row.tree.length<=10000,'Слишком много файлов для полной проверки ветки')
      return {id:sha(row.sha),entries:row.tree.filter(e=>e.type!=='tree').map(e=>({path:e.path,id:e.sha,mode:e.mode}))}
    }
    const entries=[]
    for(let page=1;page<=50;page++){
      const rows=await call('/repository/tree?recursive=true&ref='+ref+'&per_page=100&page='+page)
      entries.push(...rows.filter(e=>e.type!=='tree').map(e=>({path:e.path,id:e.id,mode:e.mode})))
      if(rows.length<100)return {id:ref,entries}
    }
    throw Error('Слишком много файлов для полной проверки ветки')
  }
  async function file(path,ref) {
    const row=await call((github?'/contents/'+segment(path):'/repository/files/'+enc(path))+'?ref='+sha(ref))
    check(row.encoding==='base64' && typeof row.content==='string' && (!github || row.type==='file'),'Файл недоступен для чтения')
    return {bytes:Buffer.from(row.content,'base64'),last:github?null:sha(row.last_commit_id)}
  }
  async function pages() {
    const row=await call('/pages','GET',null,true)
    if(!row) return null
    const site=github?row.html_url:row.url
    return {url:typeof site==='string' && /^https:\/\//i.test(site)?site:'',
      source:github?row.source?.branch:undefined,path:github?row.source?.path:undefined,
      status:github?row.status:row.deployments?.length?'deployed':'pending'}
  }
  async function write(plan,files) {
    const {branch,head:before,baseHead,treeId,message,kind}=plan
    let commit=before
    const changes=files.filter(f=>f.action!=='same')
    if(github && changes.length) {
      const tree=[]
      for(const f of changes) {
        const blob=await call('/git/blobs','POST',{encoding:'base64',content:f.data.toString('base64')})
        tree.push({path:f.target,type:'blob',mode:f.mode,sha:sha(blob.sha)})
      }
      const root=await call('/git/trees','POST',{tree,...(treeId?{base_tree:treeId}:{})})
      const created=await call('/git/commits','POST',{message,tree:sha(root.sha),parents:baseHead?[baseHead]:[]})
      commit=sha(created.sha)
      if(before) await call('/git/refs/heads/'+segment(branch),'PATCH',{sha:commit,force:false})
      else await call('/git/refs','POST',{ref:'refs/heads/'+branch,sha:commit})
    }
    if (!github && changes.length) {
      const actions=changes.map(f=>({action:f.action,file_path:f.target,content:f.data.toString('base64'),
        encoding:'base64',...(f.last?{last_commit_id:f.last}:{})}))
      const result=await call('/repository/commits','POST',{branch,commit_message:message,actions,
        ...(!before?{start_sha:baseHead}:{})})
      commit=sha(result.id)
    }
    const result={branch,commit,url:url+(github?'/commit/':'/-/commit/')+commit}
    if(kind==='pages') {
      result.settings=url+(github?'/settings/pages':'/-/deployments/pages')
      result.pipeline=url+(github?'/actions':'/-/pipelines')
      try {
        if(github && !plan.pages) await call('/pages','POST',{source:{branch,path:'/'}})
        result.pages=await pages()
      } catch {
        result.warning='Коммит отправлен. Проверьте права Pages и состояние публикации на сайте сервиса.'
      }
    }
    return result
  }
  return {info,branches,head,tree,file,pages,write}
}
