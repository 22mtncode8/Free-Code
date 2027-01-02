// Optional, offline one-file handout for the person receiving a Windows build.
// No scripts, live downloads, fonts, tracking or reliance on a local profile.
import { readFile,writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import assert from 'node:assert/strict'
import { makeArchive } from './source.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const dist=path.join(root,'dist')
const {version}=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'))
assert.match(version,/^\d+\.\d+\.\d+$/)
const sums=await readFile(path.join(dist,'SHA256SUMS.txt'),'utf8')
const file='Free-Code-Setup-x64.exe'
const digest=createHash('sha256')
for await (const part of createReadStream(path.join(dist,file)))digest.update(part)
const sha=digest.digest('hex')
assert.ok(sums.split(/\r?\n/).includes(sha+'  '+file),'Build the release and checksums before sharing its guide')
const image=async name=>'data:image/png;base64,'+(await readFile(path.join(root,'docs',name))).toString('base64')
const first=await image('welcome-080.png'),local=await image('setup-080.png')
const setup=await image('cloud-setup-080.png'),result=await image('cloud-result-080.png')
const content=`<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Первый запуск Free Code ${version}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f7f8f6;color:#152a24;font:17px/1.53 "Segoe UI",sans-serif}main{width:min(980px,90%);margin:auto}header,section,footer{padding:36px 0;border-bottom:1px solid #c9d5d0}header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}header b{font-size:23px;letter-spacing:-.7px}small,footer{font-size:14px;color:#415b53}h1,h2,h3{line-height:1.13;letter-spacing:-.035em;margin:0 0 16px}h1{font-size:clamp(38px,6.8vw,68px)}h2{font-size:clamp(26px,4vw,36px)}h3{font-size:22px}p{margin:10px 0;max-width:72ch}.kicker{font:700 13px/1.5 "Segoe UI",sans-serif;color:#09644c;letter-spacing:.09em;text-transform:uppercase;display:block;margin:0 0 12px}.row{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin:20px 0 0}.row>div,blockquote{min-width:0;background:#e1f3eb;border-radius:16px;padding:24px}.row>div+div{background:white;border:1px solid #ccd7d3}a{color:#00634c;text-underline-offset:.2em}summary{cursor:pointer;color:#115842;font-weight:600}summary:focus-visible,a:focus-visible{outline:3px solid #087759;outline-offset:4px}details{margin-top:16px}pre,code{overflow-wrap:anywhere;white-space:pre-wrap;font: .94em/1.5 Consolas,monospace}code{background:#e8ebe8;padding:2px 6px;border-radius:3px}pre{font-size:14px}img{display:block;width:min(100%,766px);margin:24px auto 8px;border-radius:14px}figure{margin:0}figcaption{text-align:center;font-size:14px;color:#445952}blockquote{margin:18px 0 8px;border-left:5px solid #09795b}footer{margin-bottom:40px;border-bottom:0}ol{margin:0;padding-left:22px}li{margin:8px 0}@media(max-width:700px){.row{grid-template-columns:1fr}header,section,footer{padding:24px 0}.row>div{padding:18px}body{font-size:16px}}@media print{body{background:white;font-size:11pt}details,figure,.row{break-inside:avoid}header,section{padding:16px 0}img{width:72%}}
</style></head>
<body><main>
<header><b>Free Code</b><small>Windows x64 · ${version}</small></header>
<section><span class="kicker">01 / Установка</span><h1>Первый запуск</h1>
<p>Если вам прислали <code>Free-Code-Start-${version}.zip</code>, выберите «Извлечь всё». Откройте распакованную папку.</p>
<p>Найдите <code>${file}</code>. Дважды щёлкните по файлу и нажмите <b>Установить</b>. Затем выберите <b>Запустить</b>. Позже программу можно открыть через меню «Пуск».</p>
<p>Для окна понадобится Edge или Chrome. Node.js уже в комплекте. Модели для чата выбираются после запуска.</p>
<details><summary>Как проверить установщик</summary><p>Файл без цифровой подписи. Используйте доверенный источник. В папке с установщиком откройте PowerShell и выполните команду.</p>
<pre>Get-FileHash .\\${file} -Algorithm SHA256</pre>
<p>Значение Hash для этой сборки должно совпасть с указанным ниже без учёта регистра.</p><pre>${sha}</pre>
<p>При несовпадении не запускайте файл. Уточните версию у отправителя. Контрольная сумма из того же источника помогает обнаружить повреждение, но не доказывает подлинность.</p></details>
<details><summary>Мне прислали ZIP</summary><p>Если файл называется <code>Free-Code-win-x64.zip</code>, выберите «Извлечь всё». Откройте распакованную папку <b>Free Code</b> и запустите <b>Free Code.exe</b>. Оставьте остальные файлы рядом. Архив <code>Free-Code-source.zip</code> предназначен для разработки.</p></details>
</section>
<section><span class="kicker">02 / Выбор модели</span><h2>Где будет работать модель?</h2>
<p>Для первого опыта на слабом компьютере проще выбрать облако. Для работы без интернета или с личными данными лучше выбрать локальную модель.</p>
<figure><img alt="Окно выбора между облаком и локальной установкой" src="${first}"><figcaption>Вернуться к выбору можно через «Модели».</figcaption></figure>
<div class="row"><div><h3>Через облако</h3><ol>
<li>Нажмите <b>Настроить облако</b>. Оставьте OpenRouter и выберите <b>Получить ключ</b>.</li>
<li>Войдите в свой аккаунт сервиса. Создайте личный ключ и вставьте его в поле <b>Ключ API</b>. Не передавайте ключ другу и не отправляйте его в чат.</li>
<li>Проверьте порядок моделей и получателей данных. Если согласны, отметьте согласие и нажмите <b>Проверить и подключить</b>.</li></ol>
<p>Нужен интернет. У сервисов есть квоты. Внешним моделям могут передаваться история, файлы и результаты действий. При подключении Groq проверьте бесплатный тариф.</p></div>
<div><h3>На своём ПК</h3><ol>
<li>Нажмите <b>Подобрать для ПК</b>, затем <b>Проверить ПК</b>. Выберите комплект, для которого хватает памяти и места.</li>
<li>В строке <b>Папка загрузки</b> выберите диск и папку. Нажмите <b>Скачать и настроить</b>.</li>
<li>Дождитесь загрузки и проверки. В дальнейшем сами модели смогут работать без интернета.</li></ol>
<p>Скорость зависит от железа. Если ни один комплект не подходит, перейдите на вкладку <b>Облако</b>.</p></div></div>
<details><summary>Где ввести личный ключ</summary><figure><img alt="Окно облака с выбором сервиса, полем ключа и согласием" src="${setup}"><figcaption>Чтобы добавить ещё один ключ, раскройте «Назвать или добавить несколько ключей».</figcaption></figure></details>
<details><summary>Показать пример выбора комплекта</summary><figure><img alt="Пример подбора локальных моделей на демонстрационном ПК" src="${local}"><figcaption>Пример с условным диском D. На вашем ПК числа могут отличаться.</figcaption></figure></details></section>
<section><span class="kicker">03 / Первая задача</span><h2>Попробуйте на пустом проекте</h2>
<p>Откройте «Мой проект», включите режим <b>Агент</b> и напишите в чат.</p>
<blockquote>Создай в папке проекта файл hello.txt с одной строкой «Привет из Free Code». Больше ничего не меняй.</blockquote>
<p>Если появится запрос на запись, сверьте имя и содержимое. Нажмите <b>Разрешить один раз</b>. В разделе <b>Файлы</b> откройте <b>hello.txt</b> и проверьте строку.</p>
<p>Над ответом видно, какая модель его подготовила. Внизу чата можно изменить усилие. Некоторые модели сами определяют глубину рассуждения. Непрерывный режим работает только с локальными моделями.</p>
<details><summary>Как узнать, сработал ли резерв</summary><p>Если одна модель недоступна, Free Code может повторить запрос через следующую из выбранных моделей. Внизу остаётся основной выбор для следующего запроса. При длинной истории в облако попадут только последние полные задания, которые помещаются в доступный контекст.</p>
<figure><img alt="Два демонстрационных ответа Groq с пометкой резервной модели и разным усилием" src="${result}"><figcaption>Пример из тестового профиля с имитацией ответа облака. У каждого сообщения указан фактический исполнитель.</figcaption></figure></details>
</section>
<footer><b>Как обновиться</b><p>Нажмите «Обновления» над «Настройками» в боковой панели. Для установленной копии после выхода новой версии доступна кнопка «Обновить и перезапустить». Для ZIP распакуйте свежий архив в отдельную папку.</p></footer>
</main></body></html>`
const name='Free-Code-Start-'+version+'.html'
await writeFile(path.join(dist,name),content)
console.log(name+' · '+Buffer.byteLength(content)+' bytes')
if(process.argv.includes('--bundle')) {
  const bundle=await makeArchive(dist,dist,'Free-Code-Start-'+version+'.zip',[file,name])
  const hash=createHash('sha256')
  for await (const part of createReadStream(path.join(dist,bundle)))hash.update(part)
  const checksum=hash.digest('hex')
  await writeFile(path.join(dist,bundle+'.sha256'),checksum+'  '+bundle+'\n')
  console.log(bundle+' · SHA-256 '+checksum)
}
