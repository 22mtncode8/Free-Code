import path from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { check } from '../validate.mjs'
import { readSmall } from '../paths.mjs'
import { activeMedia, runMedia } from '../models/media-inference.mjs'

function pngProvider(store,role) {
  const id=store.get('mediaModels')?.[role]
  if (!id) return
  return async (buffer,signal)=>{
    const item=await activeMedia(store,role,signal)
    check(item?.id===id,'Модель редактора изменилась. Откройте изображение повторно.')
    const dir=await mkdtemp(path.join(store.home,'studio-'))
    try {
      const input=path.join(dir,'source.png'),output=path.join(dir,'copy.png')
      await writeFile(input,buffer,{flag:'wx',signal})
      await runMedia(store,item,role,{input,output},signal)
      signal?.throwIfAborted()
      return await readSmall(output,24_000_000)
    } finally { await rm(dir,{recursive:true,force:true,maxRetries:3}) }
  }
}

export const backgroundProvider=store=>pngProvider(store,'background')
export const enhanceProvider=store=>pngProvider(store,'editImage')
