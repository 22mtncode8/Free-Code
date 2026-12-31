import { writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export function validateFunding(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.hostname === 'localhost'
    || url.hostname.startsWith('127.') || url.hostname === '[::1]' || url.href.length > 1500) {
    throw Error('Укажите публичную HTTPS-ссылку на свою страницу для донатов без логина и пароля.')
  }
  return url.href
}

export async function setFunding(root, value) {
  const url = validateFunding(value)
  await mkdir(path.join(root,'.github'),{recursive:true})
  await writeFile(path.join(root,'.github','FUNDING.yml'),'custom: ['+JSON.stringify(url)+']\n')
  await writeFile(path.join(root,'support.json'),JSON.stringify({ url },null,2)+'\n')
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const value = process.argv[2]
  if (!value) throw Error('Передайте ссылку на вашу страницу донатов после npm run funding --')
  await setFunding(fileURLToPath(new URL('../',import.meta.url)), value)
  console.log('Обновлены support.json и .github/FUNDING.yml. Перезапустите приложение и пересоберите ZIP.')
}
