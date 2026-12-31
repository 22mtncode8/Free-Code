import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { readSmall } from '../paths.mjs'
import { detectChecks } from '../diagnostics.mjs'

const digest=data=>createHash('sha256').update(data).digest('hex')
const skip=/^(?:\.|node_modules$|vendor$|dist$|build$|coverage$|target$|obj$|bin$|venv$|__pycache__$|library$|temp$|artifacts$|logs?$)/i
const testName=/(?:^|\/)(?:__tests__|tests?|specs?|e2e|playtests?)\/|(?:^|\/)(?:test[-_].+|tests?|conftest|.+[._-](?:tests?|spec))\.(?:[cm]?[jt]sx?|py|cs|lua[u]?|rb|php|gd)$|(?:^|\/)[^/]+Tests?\.cs$|(?:^|\/)(?:free-code\.playtest\.json|pytest\.ini|(?:jest|vitest|playwright)\.config\.[cm]?[jt]s)$/i
const bounded='Набор проверок изменился или недоступен'

// Fingerprint the runner, scripts and existing test sources. Remember only
// digests across restarts. Additional test files can extend a suite.
async function fingerprints(ctx) {
  const keys=[],dirs=['.']
  let count=0,bytes=0
  for(const dir of dirs) {
    ctx.signal.throwIfAborted()
    const files=await readdir(await ctx.folder(dir),{withFileTypes:true})
    if ((count+=files.length)>30000) throw Error(bounded)
    for (const item of files) {
      if (skip.test(item.name)) continue
      const name=(dir==='.'?'':dir+'/')+item.name
      if (item.isDirectory()) {
        if(dirs.length>=1200) throw Error(bounded)
        dirs.push(name)
      } else if (item.isFile() && testName.test(name) && /\.(?:[cm]?[jt]sx?|py|cs|lua[u]?|rb|php|gd|json|ini|sh|ps1)$/i.test(name)) {
        const data=await readSmall(await ctx.input(name),2*1024*1024)
        if((bytes+=data.length)>32*1024*1024 || keys.length>=2000) throw Error(bounded)
        keys.push(digest(name+'\0'+digest(data)))
      }
    }
  }
  return keys.sort()
}

export async function inspectProject(ctx,previous) {
  const plans=await detectChecks(ctx)
  const runners=plans.filter(p=>p.kind!=='unavailable').map(p=>digest(JSON.stringify(p))).sort()
  const files=runners.length || previous?.files?.length?await fingerprints(ctx):[]
  const all=new Set([...runners,...files])
  const changed=previous && [...previous.runners,...previous.files].some(key=>!all.has(key))
  return {plans,changed,pin:{runners,files}}
}
