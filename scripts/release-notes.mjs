import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { releases } from '../src/release-notes.mjs'
import { validateReleaseNotes } from '../src/updates.mjs'

export function releaseMarkdown(version, history=releases) {
  validateReleaseNotes(version,history)
  const entry=history.find(item=>item.version===version)
  const migration=history===releases
    ? '## Как обновиться\n\n'+
      '**Если у вас 0.7.0 или нет кнопки «Обновления»**, закройте Free Code, сохраните копию профиля и проектов и один раз запустите [Free-Code-Setup-x64.exe](https://github.com/22mtncode8/Free-Code/releases/download/v'+version+'/Free-Code-Setup-x64.exe). Сверьте SHA-256 по файлу `SHA256SUMS.txt`. Удалять прежнюю установку не нужно.\n\n'+
      'Если кнопка уже есть, откройте **Обновления → Проверить обновления → Обновить и перезапустить**. В переносной версии распакуйте новый ZIP в отдельную папку.\n\n'+
      '## Что изменилось\n\n'
    : ''
  return '# Free Code '+version+' — '+entry.title+'\n\n'
    +migration+entry.changes.map(change=>'- '+change).join('\n')+'\n'
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {version}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'))
  const dist=new URL('../dist/',import.meta.url)
  await mkdir(dist,{recursive:true})
  await writeFile(new URL('RELEASE-NOTES.md',dist),releaseMarkdown(version))
  console.log('Release notes ready · '+version)
}
