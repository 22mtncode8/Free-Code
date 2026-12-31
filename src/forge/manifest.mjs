import {createHash} from 'node:crypto'
import {files,paths,readSmall,splitPath} from '../paths.mjs'
import {check,choice,string} from '../validate.mjs'
import {branchName,pagesBranch} from './remote.mjs'

const digest=data=>createHash('sha256').update(data).digest('hex')
const excluded=/(?:^|\/)(?:\.|node_modules(?:\/|$)|__pycache__(?:\/|$)|venv(?:\/|$)|(?:secrets?|credentials?|private[-_]?key|tokens?|passwords?|id_rsa)(?:[._/-]|$))|\.(?:env|pem|key|pfx|p12|kdbx|sqlite\d*|db|log|bak|gguf|safetensors)$/i
const siteFile=/\.(?:html?|css|js|mjs|png|jpe?g|gif|webp|avif|ico|svg|woff2?|ttf|otf|mp4|webm|ogg|mp3|wav|webmanifest|json|txt|xml|wasm)$/i
const secret=/(?:-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|glpat-|sk-[a-zA-Z0-9_-]{5})[a-zA-Z0-9_-]{15,}|(?:api[-_]?key|password|access[-_]?token|private[-_]?token|client[-_]?secret)["']?\s*[:=]\s*["'][^"'\s]{10,}["'])/i
const pipeline='deploy-free-code:\n  image: alpine:3.22\n  script:\n    - test -s free-code-site/index.html\n  pages:\n    publish: free-code-site\n  rules:\n    - if: \'$CI_COMMIT_BRANCH == "free-code-pages"\'\n'
const maxFiles=120
export function safeFile(name) {
  check(splitPath(name).join('/')===name && !excluded.test(name) && !/[\u202a-\u202e\u2066-\u2069]/u.test(name),
    'Скрытый, служебный или конфиденциальный файл')
  return name
}
export function checkedContent(bytes,token) {
  check(!bytes.includes(token) && !secret.test(bytes.toString('utf8')),'В выбранном файле найдены возможные секретные данные')
}
export async function listFiles(root,folder,signal) {
  const ctx={root,...paths(root)}
  const base=folder && folder!=='.'?safeFile(folder):'.'
  const queue=[base], result=[]
  for(const name of queue) {
    signal.throwIfAborted()
    const rows=await files(ctx,name)
    check(rows.length<1000,'Уточните папку проекта')
    for(const entry of rows) {
      if(excluded.test(entry.path)) continue
      try {safeFile(entry.path)} catch {continue}
      if(entry.dir) queue.push(entry.path)
      else result.push(entry.path)
      check(queue.length<=400 && result.length<=3000,'Выберите более узкую папку проекта')
    }
  }
  return result
}

export function selection(data) {
  const kind=choice(data.kind,['commit','pages'],'Тип отправки')
  const folder=data.folder && data.folder!=='.'?safeFile(data.folder):''
  const branch=kind==='pages'?pagesBranch:branchName(data.branch)
  check(kind==='pages' || branch!==pagesBranch,'Для этой ветки используйте режим Pages')
  const message=string(data.message,'Сообщение коммита',200).trim()
  check(!/[\x00-\x1f]/.test(message),'Проверьте сообщение коммита')
  check(Array.isArray(data.paths) && data.paths.length && data.paths.length<=maxFiles,'Выберите от 1 до 120 файлов')
  const selected=data.paths.map(safeFile)
  check(new Set(selected.map(f=>f.toLowerCase())).size===selected.length,'Уберите повторяющиеся файлы')
  const prefix=folder?folder+'/':''
  check(selected.every(f=>f.startsWith(prefix)),'Проверьте папку проекта')
  if(kind==='pages') {
    check(selected.includes(prefix+'index.html'),'Выберите index.html в корне сайта')
    check(selected.every(f=>siteFile.test(f)),'Для Pages выберите только статические файлы')
  }
  return {kind,folder,branch,message,paths:selected}
}

// Build the same immutable manifest both for the review screen and for the
// approved submission. The data buffers never go into the approval record.
export async function prepare({client,profile,root,input,signal,token}) {
  const options=selection(input)
  const {kind,branch,folder,message}=options
  checkedContent(Buffer.from(JSON.stringify(options)),token)
  const gh=profile.service==='github', site=kind==='pages'
  const remote=await client.info()
  check(remote.id===profile.remoteId,'Адрес указывает на другой репозиторий. Подключите его заново.')
  const head=await client.head(branch)
  if(site) check(remote.public && remote.defaultBranch!==branch,'Для Pages нужен публичный проект с отдельной основной веткой')
  const pages=site?await client.pages():null
  if(gh && pages) check(pages.source===branch && pages.path==='/','У этого сайта уже настроен другой источник Pages')
  if(!gh && pages?.status==='deployed' && !head) throw Error('Для этого проекта уже настроен другой сайт GitLab Pages')
  const baseHead=head || (site && gh ? null : await client.head(remote.defaultBranch))
  check(baseHead || (site && gh),'Для создания ветки нужен первый коммит, например README')
  const tree=baseHead?await client.tree(baseHead):{entries:[],id:null}
  const index=new Map(tree.entries.map(e=>[e.path,e]))
  const scope=paths(root)
  const files=[]
  let total=0
  for(const path of options.paths) {
    signal.throwIfAborted()
    const data=await readSmall(await scope.input(path),5*1024*1024)
    check((total+=data.length)<=16*1024*1024,'Выберите файлы общим размером до 16 МБ')
    checkedContent(data,token)
    const target=site?(gh?'':'free-code-site/')+path.slice(folder?folder.length+1:0):path
    if(site && target.endsWith('index.html')) check(data.length,'Файл index.html пуст')
    files.push({path,target,data})
  }
  if(site) {
    files.push(gh?{path:null,target:'.nojekyll',data:Buffer.alloc(0)}:
      {path:null,target:'.gitlab-ci.yml',data:Buffer.from(pipeline)})
    const selected=new Set(files.map(f=>f.target))
    for (const {path} of tree.entries) {
      if(gh || path.startsWith('free-code-site/')) {
        check(selected.has(path),'В целевой ветке есть другие файлы сайта. Проверьте состав публикации.')
      }
    }
  }
  for(const f of files) {
    const existing=index.get(f.target)
    if(existing) check(['100644','100755'].includes(existing.mode),'Нельзя заменить ссылку или вложенный репозиторий')
    f.mode=existing?.mode || '100644'
    f.action='create'
    if(existing) {
      const current=await client.file(f.target,baseHead)
      f.action=current.bytes.equals(f.data)?'same':'update'
      f.last=current.last
      if(site && !gh && head && f.target==='.gitlab-ci.yml')
        check(f.action==='same','Проверьте существующий сценарий CI в ветке сайта')
    }
  }
  check(files.some(f=>f.action!=='same') || (gh && site && !pages),'Выбранные файлы уже совпадают с веткой')
  const manifest=files.map(({path,target,data,action,mode,last})=>({path,target,action,mode,last,
    bytes:data.length,hash:digest(data),...(!path?{generated:data.toString('utf8')}:{})}))
  const plan={profileId:profile.id,repository:profile.name,url:profile.url,public:remote.public,
    branch,message,kind,head,baseHead,treeId:tree.id,files:manifest,pages:pages?{source:pages.source,path:pages.path,url:pages.url}:null}
  return {plan,files,digest:digest(JSON.stringify(plan))}
}
