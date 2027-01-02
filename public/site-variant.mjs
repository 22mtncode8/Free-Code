// The UI and the local agent must agree on exactly which request repeats
// a brief. Preserve its language independently of the app's display language.
const variantRu='Другой дизайн с нуля, с новой композицией и типографикой. Все требования остаются в силе.'
const variantEn='A different design from scratch, with new composition and typography. Keep all original requirements.'

export function variantBrief(content) {
  const text=content.trimEnd()
  const suffix=/^\P{L}*\p{Script=Cyrillic}/u.test(text)?variantRu:variantEn
  return text.endsWith('\n'+suffix)?text:text+'\n'+suffix
}

export function variantSource(messages) {
  const index=messages.findLastIndex(m=>m.role==='tool' && m.detail?.tool==='files.create')
  const file=messages[index]
  if (!file || file.detail.failed || file.detail.skipped || file.detail.verification?.designVariant!==true ||
      !/\.html?$/i.test(file.detail.path)) return
  const request=messages.findLastIndex(m=>m.role==='user')
  if (request<0 || request>=index) return
  const {content,detail={}}=messages[request]
  if (detail.manual || detail.create || detail.skill || detail.attachments?.length ||
      typeof content!=='string' || !content.trim() || content.trimStart().startsWith('/')) return
  return {file,brief:variantBrief(content)}
}
