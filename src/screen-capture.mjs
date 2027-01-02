import { createHash } from 'node:crypto'

// The receipt lives only for the in-memory tool result and, for the explicit
// phone button, its originating API request. It cannot be supplied in JSON.
const receipts=new WeakMap()
const digest=(bytes,encoding)=>createHash('sha256').update(bytes,encoding).digest('hex')

export function capturedScreen(result,png,frame) {
  receipts.set(result,{digest:digest(png),frame})
  return result
}

export function screenFrame(result) {
  return receipts.get(result)?.frame
}

export function linkPhoneScreen(request,result) {
  const receipt=receipts.get(result)
  if(receipt)receipts.set(request,receipt)
}

export function checkScreenBytes(key,bytes,encoding) {
  if(!receipts.has(key) || receipts.get(key).digest!==digest(bytes,encoding))
    throw Error('Снимок изменился или его происхождение не подтверждено. Изображение не отправлено. Сделайте новый снимок.')
}
