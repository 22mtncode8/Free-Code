// Check a single pure arithmetic return expression without starting the
// project's interpreter, importing a module or evaluating project code.
function calculate(source,parameters) {
  const tokens=source.match(/[a-z_]\w*|\d+(?:\.\d+)?|[^\s]/gi) || []
  if (!tokens.length || tokens.length>128) return
  let i=0
  function atom() {
    const next=tokens[i++]
    if (next==='(') {
      const value=sum()
      return tokens[i++]===')'?value:NaN
    }
    if (next==='-') return -atom()
    if (next==='+') return atom()
    if (/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(next)) return Number(next)
    return parameters.get(next) ?? NaN
  }
  function product() {
    let n=atom()
    while (tokens[i]==='*' || tokens[i]==='/') {
      const op=tokens[i++], right=atom()
      n=op==='*'?n*right:n/right
    }
    return n
  }
  function sum() {
    let n=product()
    while (tokens[i]==='+' || tokens[i]==='-') {
      const op=tokens[i++], right=product()
      n=op==='+'?n+right:n-right
    }
    return n
  }
  const value=sum()
  if (i===tokens.length && Number.isFinite(value) && Math.abs(value)<=Number.MAX_SAFE_INTEGER)
    return Number(value.toPrecision(14))
}

const aliases = new Map([
  ['price','цен(?:а|е|у|ы|ой)'],['cost','стоимост(?:ь|и|ью)'],['discount','скидк(?:а|е|у|и|ой)']
])

function namedValues(question,args) {
  // Free prose may mention a value before a different argument. Only bind
  // a number adjacent to its parameter name or an unambiguous translation.
  const indexes=new Set()
  const values=args.map(name=>{
    const term=aliases.has(name)?name+'|'+aliases.get(name):name
    const pattern=new RegExp('(?:^|[^\\p{L}\\p{N}_])(?:'+term+')\\s*(?:[:=]\\s*)?([+-]?\\d+(?:[.,]\\d+)?)(?!\\d|[.,]\\d)','giu')
    const matches=[...question.matchAll(pattern)]
    if(matches.length!==1 || indexes.has(matches[0].index)) return NaN
    indexes.add(matches[0].index)
    return Number(matches[0][1].replace(',','.'))
  })
  return values
}

// Only use inputs from the original user request, never examples in the file
// or a model's guesses. Report the exact positional substitution to the user.
export function arithmeticCheck(question,file,contents) {
  if (typeof contents!=='string' || contents.length>2048 || question.length>4096) return
  const source=contents.trim()
  const fn=/\.py$/i.test(file)
    ? /^def[ \t]+([a-z_]\w*)\(([^()\r\n]+)\):[ \t]*\r?\n[ \t]+return[ \t]+([^\r\n]+)(?:\r?\n(?:[ \t]*\r?\n)*print\(\1\([\d.,+\- \t]+\)\))?$/.exec(source)
    : /\.[cm]?js$/i.test(file) && /^(?:export\s+)?function\s+([a-z_]\w*)\(([^()\r\n]+)\)\s*\{\s*return[ \t]+([^;\r\n{}]+);?\s*\}$/.exec(source)
  if (!fn) return
  const [,name,params,formula]=fn
  const args=params.split(',').map(p=>p.trim())
  if (args.length>5 || args.some(p=>!/^[a-z_]\w*$/i.test(p)) || new Set(args).size!==args.length) return
  const query=question.split('\nTarget file: ')[0]
  if (!new RegExp('\\b'+name+'\\b').test(query)) return
  const call=new RegExp('\\b'+name+'\\s*\\(([\\d, +\\-.]+)\\)').exec(query)
  if (!call && !/сколько|проверь|поясни|посчитай|результат|calculate|compute|how much|verify|check|result/iu.test(query)) return
  const values=call?call[1].split(',').map(s=>s.trim()?Number(s):NaN):namedValues(query,args)
  if (values.length!==args.length || !values.every(Number.isFinite)) return
  const value=calculate(formula,new Map(args.map((a,i)=>[a,values[i]])))
  if (value===undefined) return
  return {value,example:name+'('+values.join(', ')+') = '+value}
}

export function includesResult(text,check) {
  if (!check) return true
  if (typeof text!=='string') return false
  const rhs=[...text.matchAll(/(?:=|→|=>|результат|ответ|итого|result|answer)\s*[:=]?\s*([+-]?\d+(?:[.,]\d+)?)(?!\d|[.,]\d)/giu)]
  return rhs.some(match=>Number(match[1].replace(',','.'))===check.value &&
    !/^\s*[+*/-]\s*\d/.test(text.slice(match.index+match[0].length)))
}
