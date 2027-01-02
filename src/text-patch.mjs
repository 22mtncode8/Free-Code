// Normalize only the proposed text, and only for a file with uniform
// line endings. Bytes surrounding the exact match remain untouched.
export function withLineEndings(source,text) {
  if (!text.includes('\n') || !source.includes('\n')) return text
  if (!source.includes('\r')) return text.replaceAll('\r\n','\n')
  if (!/(?<!\r)\n|\r(?!\n)/.test(source)) return text.replace(/\r?\n/g,'\r\n')
  return text
}

export function replaceUnique(source,before,after,model=true) {
  if (model) before=withLineEndings(source,before)
  const start=source.indexOf(before)
  if (start<0 || start!==source.lastIndexOf(before)) return
  if (model) after=withLineEndings(source,after)
  return source.slice(0,start)+after+source.slice(start+before.length)
}

// A correction can only replace unique text in this draft. No paths or tools.
export function applyPatch(source,reply) {
  let patch
  try { patch=JSON.parse(reply) } catch { return }
  if (!patch || Object.keys(patch).length!==1) return
  return applyExactEdits(source,patch.edits)
}

export function applyExactEdits(source,edits) {
  if(!Array.isArray(edits) || edits.length<1 || edits.length>8) return
  let next=source
  for (const edit of edits) {
    if(typeof edit?.before!=='string' || !edit.before.trim() || typeof edit.after!=='string' ||
      edit.after.includes('\0') || Object.keys(edit).length!==2) return
    next=replaceUnique(next,edit.before,edit.after)
    if (next===undefined) return
  }
  return next
}
