export const maxEntries = 2000
export const maxFile = 8_000_000
export const maxFiles = 6

const ignored = /^(?:\.|node_modules$|__pycache__$|venv$|dist$|build$|target$|coverage$|vendor$|\$RECYCLE\.BIN$|System Volume Information$|Thumbs\.db$|desktop\.ini$)/i
const privateName = /(?:^|[-_. ])(?:passwords?|passwd|api[-_]?key|secrets?|tokens?|credentials?|cookies?|auth|id_(?:rsa|dsa|ecdsa|ed25519)|private[-_]?key|service[-_]?account)(?:[-_. ]|$)|\.(?:env|pem|pfx|p12|key|kdbx|jks|keystore|ovpn|lnk|url|webloc|sqlite\d*|db|log|bak|gguf|safetensors)$/i
const device = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i
const identity = /^(?:Login Data(?: For Account)?|Local State|wallet\.dat|kubeconfig|key4\.db|logins\.json)$|\.(?:ppk|kdb|rdp|p8|p7b|jceks)$/i
const profile = /(?:^|\/)AppData\/(?:Roaming|LocalLow|Local\/(?:Google|Microsoft|BraveSoftware|Mozilla))(?:\/|$)/i

export function safeName(name) {
  return typeof name==='string' && name.length<=1400 && !profile.test(name) && name.split('/').every(part=>
    part.length && part.length<=255 && !ignored.test(part) && !privateName.test(part) && !identity.test(part) &&
    !device.test(part) && !/[\\:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]|[. ]$/u.test(part))
}

// Filename rules operate on metadata only. Scan content only after selection.
export function checkContents(bytes) {
  const encoding=bytes[0]===255 && bytes[1]===254?'utf-16le':bytes[0]===254 && bytes[1]===255?'utf-16be':'utf-8'
  const text=new TextDecoder(encoding).decode(bytes)
  if(/\b(?:Authorization\s*:\s*Bearer\s+[\w./+=-]{12,}|[a-z][\w+.-]*:\/\/[^\s/:@]{1,128}:[^\s/@]{3,}@)/i.test(text))
    throw Error('Похоже, файл содержит ключ доступа или пароль. Удалите секрет и повторите вставку.')
  if(/-----BEGIN [^\n-]{0,80}PRIVATE KEY-----|(?:^|[\s"'])(?:[A-Z0-9_]*_)?(?:api[_-]?key|access[_-]?token|password|secret|token|client[_-]?secret)["']?\s*[:=]\s*["']?[^\s"']{6,}|(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[a-z0-9_-]{20,}|AKIA[A-Z0-9]{16}/im.test(text)) {
    throw Error('Похоже, файл содержит ключ доступа или пароль. Удалите секрет и повторите вставку.')
  }
}

export async function browserFiles(transfer) {
  // DataTransfer is protected once the event handler yields. Capture every handle here.
  const items=Array.from(transfer.items||[]).filter(item=>item.kind==='file')
  const sources=items.length?items.map(item=>item.webkitGetAsEntry?.()||item.getAsFile?.()):Array.from(transfer.files||[])
  const entries=[]
  let visited=0,skipped=0,folder=false
  async function visit(item,prefix='',depth=0) {
    if(++visited>maxEntries || !item || depth>24){skipped++;return}
    const name=prefix+item.name
    if(!safeName(name)){skipped++;return}
    if(item.isDirectory){
      folder=true
      const reader=item.createReader()
      while(visited<=maxEntries) {
        const batch=await new Promise((ok,fail)=>reader.readEntries(ok,fail))
        if(!batch.length)break
        for(const child of batch) {
          await visit(child,name+'/',depth+1)
          if(visited>maxEntries)break
        }
      }
      return
    }
    const file=item.isFile?await new Promise((ok,fail)=>item.file(ok,fail)):item
    entries.push({name,size:file.size,file})
  }
  for(const item of sources)await visit(item)
  return {entries,skipped,folder,truncated:visited>maxEntries}
}
