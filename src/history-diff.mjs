// Keep large generated bundles bounded. Small ranges use a line LCS. If a
// range is too large, show it as one replacement rather than guessing matches.
const lines=text=>text.match(/[^\n]*\n|[^\n]+$/g)||[]

function bounds(left,right) {
  let prefix=0,suffix=0
  while(prefix<left.length && left[prefix]===right[prefix]) prefix++
  while(suffix<Math.min(left.length,right.length)-prefix && left[left.length-suffix-1]===right[right.length-suffix-1]) suffix++
  return {prefix,suffix}
}

// Only reverse a unique block of complete lines whose original prefix or
// suffix is still intact. No fuzzy matching or replacement across conflicts.
export function inverseEdit(before,after,current) {
  const prior=lines(before),saved=lines(after)
  const {prefix,suffix}=bounds(prior,saved)
  const original=prior.slice(prefix,prior.length-suffix).join('')
  const changed=saved.slice(prefix,saved.length-suffix).join('')
  if(!changed || !changed.trim() || changed===original) return null
  const offset=after.indexOf(changed),pos=current.indexOf(changed)
  if(pos<0 || current.lastIndexOf(changed)!==pos || after.lastIndexOf(changed)!==offset) return null
  if(pos>0 && current[pos-1]!=='\n') return null
  if(!changed.endsWith('\n') && pos+changed.length!==current.length) return null
  const head=current.slice(0,pos),tail=current.slice(pos+changed.length)
  if(head!==after.slice(0,offset) && tail!==after.slice(offset+changed.length)) return null
  if(tail && original && !original.endsWith('\n')) return null
  return head+original+tail
}

export function lineDiff(before,after) {
  const left=lines(before),right=lines(after)
  const {prefix,suffix}=bounds(left,right)
  const n=left.length-prefix-suffix,m=right.length-prefix-suffix
  const exact=n*m<=500000 && n+m<=8000
  const table=exact?new Uint16Array((n+1)*(m+1)):null
  const at=(i,j)=>i*(m+1)+j
  if(table) for(let i=n-1;i>=0;i--) for(let j=m-1;j>=0;j--)
    table[at(i,j)]=left[prefix+i]===right[prefix+j]?table[at(i+1,j+1)]+1:
      Math.max(table[at(i+1,j)],table[at(i,j+1)])
  const result={rows:[],added:0,removed:0,exact,truncated:false}
  let size=0
  function push(kind,a,b,line) {
    if(kind==='+') result.added++
    if(kind==='-') result.removed++
    if(result.rows.length>=600 || size>=100000) {result.truncated=true;return}
    const text=line.replace(/\r?\n$/,'')
    if(text.length>2000) result.truncated=true
    result.rows.push({kind,a,b,text:text.slice(0,2000),noNewline:!line.endsWith('\n')})
    size+=Math.min(2000,text.length)
  }
  for(let i=Math.max(0,prefix-3);i<prefix;i++) push(' ',i+1,i+1,left[i])
  let i=0,j=0
  while(i<n || j<m) {
    const a=prefix+i,b=prefix+j
    if(table && i<n && j<m && left[a]===right[b]) {
      push(' ',a+1,b+1,left[a]);i++;j++
    } else if(i<n && (!table || j===m || table[at(i+1,j)]>=table[at(i,j+1)])) {
      push('-',a+1,null,left[a]);i++
    } else {
      push('+',null,b+1,right[b]);j++
    }
  }
  for(let k=0;k<Math.min(suffix,3);k++) push(' ',prefix+n+k+1,prefix+m+k+1,left[prefix+n+k])
  return result
}
