import {api,esc,failure,icon,modal,notify} from './ui.mjs'
import {locale,t} from './i18n.mjs'

const labels={
  ru:["Локальный сайт","Открыть","Копировать ссылку","Ссылка скопирована","Опубликовать","Разрешить чтение файлов сайта","Разрешить браузер и сделать снимок","Free Code прочитает файлы сайта и откроет его в отдельном браузере без внешних ресурсов.","Снимок недоступен с текущими разрешениями.","Снимок страницы","Не удалось открыть предпросмотр.","Не удалось сделать снимок."],
  en:["Local site","Open","Copy link","Link copied","Publish","Allow reading site files","Allow browser and take screenshot","Free Code will read site files and open the site in an isolated browser with external resources blocked.","Screenshots are unavailable with the current permissions.","Page screenshot","Could not open preview.","Could not capture screenshot."],
  uk:["Локальний сайт","Відкрити","Копіювати посилання","Посилання скопійовано","Опублікувати","Дозволити читання файлів сайту","Дозволити браузер і зробити знімок","Free Code прочитає файли сайту й відкриє його в окремому браузері без зовнішніх ресурсів.","Поточні дозволи не дають зробити знімок.","Знімок сторінки","Не вдалося відкрити перегляд.","Не вдалося зробити знімок."],
  be:["Лакальны сайт","Адкрыць","Скапіяваць спасылку","Спасылка скапіявана","Апублікаваць","Дазволіць чытанне файлаў сайта","Дазволіць браўзер і зрабіць здымак","Free Code прачытае файлы сайта і адкрые яго ў асобным браўзеры без знешніх рэсурсаў.","Бягучыя дазволы не даюць зрабіць здымак.","Здымак старонкі","Не ўдалося адкрыць перадпрагляд.","Не ўдалося зрабіць здымак."],
  kk:["Жергілікті сайт","Ашу","Сілтемені көшіру","Сілтеме көшірілді","Жариялау","Сайт файлдарын оқуға рұқсат беру","Браузерге рұқсат беріп, скриншот жасау","Free Code сайт файлдарын оқып, оны сыртқы ресурстарсыз бөлек браузерде ашады.","Қазіргі рұқсаттар скриншот жасауға мүмкіндік бермейді.","Бет скриншоты","Алдын ала қарау ашылмады.","Скриншот жасалмады."],
  de:["Lokale Website","Öffnen","Link kopieren","Link kopiert","Veröffentlichen","Lesen der Websitedateien erlauben","Browser erlauben und Screenshot erstellen","Free Code liest die Websitedateien und öffnet die Seite in einem isolierten Browser ohne externe Ressourcen.","Die aktuellen Berechtigungen erlauben keine Screenshots.","Screenshot der Seite","Vorschau konnte nicht geöffnet werden.","Screenshot konnte nicht erstellt werden."],
  es:["Sitio local","Abrir","Copiar enlace","Enlace copiado","Publicar","Permitir leer los archivos del sitio","Permitir el navegador y hacer una captura","Free Code leerá los archivos del sitio y lo abrirá en un navegador aislado sin recursos externos.","Los permisos actuales no permiten hacer capturas.","Captura de la página","No se pudo abrir la vista previa.","No se pudo hacer la captura."],
  fr:["Site local","Ouvrir","Copier le lien","Lien copié","Publier","Autoriser la lecture des fichiers du site","Autoriser le navigateur et faire une capture","Free Code lira les fichiers du site et l’ouvrira dans un navigateur isolé sans ressources externes.","Les autorisations actuelles ne permettent pas les captures.","Capture de la page","Impossible d’ouvrir l’aperçu.","Impossible de faire la capture."],
  it:["Sito locale","Apri","Copia link","Link copiato","Pubblica","Consenti la lettura dei file del sito","Consenti il browser e acquisisci uno screenshot","Free Code leggerà i file del sito e lo aprirà in un browser isolato senza risorse esterne.","Le autorizzazioni attuali non consentono screenshot.","Screenshot della pagina","Impossibile aprire l’anteprima.","Impossibile acquisire lo screenshot."],
  pl:["Witryna lokalna","Otwórz","Kopiuj link","Skopiowano link","Opublikuj","Zezwól na odczyt plików witryny","Zezwól na przeglądarkę i zrób zrzut","Free Code odczyta pliki witryny i otworzy ją w osobnej przeglądarce bez zasobów zewnętrznych.","Obecne uprawnienia nie pozwalają na zrzuty ekranu.","Zrzut strony","Nie udało się otworzyć podglądu.","Nie udało się wykonać zrzutu ekranu."],
  pt:["Site local","Abrir","Copiar link","Link copiado","Publicar","Permitir leitura dos arquivos do site","Permitir o navegador e fazer captura","O Free Code lerá os arquivos do site e o abrirá em um navegador isolado sem recursos externos.","As permissões atuais não permitem capturas de tela.","Captura da página","Não foi possível abrir a prévia.","Não foi possível fazer a captura."],
  tr:["Yerel site","Aç","Bağlantıyı kopyala","Bağlantı kopyalandı","Yayınla","Site dosyalarını okumaya izin ver","Tarayıcıya izin ver ve ekran görüntüsü al","Free Code site dosyalarını okuyup siteyi dış kaynakların engellendiği ayrı bir tarayıcıda açar.","Geçerli izinlerle ekran görüntüsü alınamıyor.","Sayfa görüntüsü","Önizleme açılamadı.","Ekran görüntüsü alınamadı."],
  ar:["موقع محلي","فتح","نسخ الرابط","تم نسخ الرابط","نشر","السماح بقراءة ملفات الموقع","السماح بالمتصفح والتقاط صورة","سيقرأ Free Code ملفات الموقع ويفتحه في متصفح معزول يحظر الموارد الخارجية.","الأذونات الحالية لا تسمح بالتقاط صورة.","لقطة للصفحة","تعذر فتح المعاينة.","تعذر التقاط صورة."],
  hi:["स्थानीय साइट","खोलें","लिंक कॉपी करें","लिंक कॉपी हुआ","प्रकाशित करें","साइट की फ़ाइलें पढ़ने दें","ब्राउज़र की अनुमति दें और स्क्रीनशॉट लें","Free Code साइट की फ़ाइलें पढ़ेगा और उसे बाहरी संसाधनों के बिना एक अलग ब्राउज़र में खोलेगा।","मौजूदा अनुमतियों से स्क्रीनशॉट नहीं लिया जा सकता।","पेज का स्क्रीनशॉट","पूर्वावलोकन नहीं खुल सका।","स्क्रीनशॉट नहीं लिया जा सका।"],
  zh:["本地网站","打开","复制链接","已复制链接","发布","允许读取网站文件","允许使用浏览器并截图","Free Code 将读取网站文件，并在禁止加载外部资源的独立浏览器中打开网站。","当前权限不允许截图。","页面截图","无法打开预览。","无法截图。"],
  ja:["ローカルサイト","開く","リンクをコピー","リンクをコピーしました","公開","サイトのファイルの読み取りを許可","ブラウザーを許可して撮影","Free Code はファイルを読み取り、外部リソースを制限した専用ブラウザーでサイトを開きます。","現在の権限では撮影できません。","ページのスクリーンショット","プレビューを開けませんでした。","スクリーンショットを撮影できませんでした。"],
  ko:["로컬 사이트","열기","링크 복사","링크 복사됨","게시","사이트 파일 읽기 허용","브라우저 허용 후 화면 캡처","Free Code가 사이트 파일을 읽고 외부 리소스를 차단한 별도의 브라우저에서 사이트를 엽니다.","현재 권한으로는 화면을 캡처할 수 없습니다.","페이지 스크린샷","미리 보기를 열 수 없습니다.","화면을 캡처하지 못했습니다."]
}

function words() {
  const [title,open,copy,copied,publish,read,capture,hint,denied,shot,error,warning]=labels[locale()]||labels.en
  return {title,open,copy,copied,publish,read,capture,hint,denied,shot,error,warning}
}

export function siteResultSlot(message) {
  const {tool,path,failed,skipped}=message.detail||{}
  if (message.role!=='tool' || failed || skipped || !['files.create','code.edit','site.react','site.open','site.screenshot'].includes(tool) ||
      typeof path!=='string' || !(/\.html$/i.test(path) || (tool.startsWith('site.') && /(?:^|\/)src\/(?:main|index)\.[jt]sx?$/i.test(path))) || !Number.isSafeInteger(message.seq)) return ''
  return '<section hidden class="site-result" data-site-seq="'+message.seq+'" data-site-path="'+esc(path)+'"'+
    (tool.startsWith('site.') && tool!=='site.react'?' data-site-command':'')+'></section>'
}

// URLs are issued by the preview server. Never use a URL from chat text,
// a model-provided argument or a tool's textual output as a navigation target.
function validate(result,capture) {
  if(typeof result?.url!=='string' || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{64}\/$/i.test(result.url) ||
     new URL(result.url).origin===location.origin) throw Error(words().error)
  const data=result.screenshot
  const image=capture && typeof data==='string' && data.length<=12000000 &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(data) ? data : ''
  return {url:result.url,image,warning:result.warning || (capture && !image ? words().warning : '')}
}

const previews=new Map()
let captures=Promise.resolve()

function update(view) {
  const {node,entry,readConsent,canCapture,canPublish,busy,preview,error}=view
  if(!node.isConnected || view.controller.signal.aborted) return
  const thread=node.closest('#thread')
  const sticky=thread && thread.scrollHeight-thread.scrollTop-thread.clientHeight<50
  const w=words(),url=preview?.url
  const link=' href="'+esc(url)+'" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"'
  const btn=(action,glyph,label,title=label,cls='')=>'<button type="button" class="'+cls+'" data-site="'+action+
    '" title="'+esc(title)+'" aria-label="'+esc(label)+'"'+(busy?' disabled':'')+'>'+icon(glyph,16)+
    (cls==='icon'?'':'<span>'+esc(label)+'</span>')+'</button>'
  const warning=error||preview?.warning
  const reason=error?w.error:w.warning
  const refresh=!readConsent && (url||error) ? btn('refresh','refresh',t('Обновить'),t('Обновить'),'icon') : ''
  node.hidden=false
  node.setAttribute('aria-busy',String(busy))
  node.innerHTML='<div class="site-head">'+icon('globe',17)+'<strong>'+esc(w.title)+'</strong><bdi class="ellipsis">'+esc(entry)+'</bdi>'+
    '<span class="spacer"></span>'+refresh+'</div>'+
    (preview?.image?'<button type="button" class="site-shot" data-site="zoom"><img alt="'+esc(w.shot)+'"></button>':'')+
    (url?'<div class="site-link"><a dir="ltr" class="ellipsis"'+link+' title="'+esc(url)+'">'+esc(url)+'</a>'+
      btn('copy','copy',w.copy,w.copy,'icon')+'</div>':'')+
    (busy?'<div role="status" class="site-status"><span class="spinner"></span>'+esc(t('Предпросмотр'))+'…</div>':'')+
    (warning?'<p class="site-status" role="status" title="'+esc(warning)+'">'+esc(locale()==='ru'?warning:reason)+'</p>':'')+
    (url&&!canCapture?'<p class="site-status">'+esc(w.denied)+'</p>':'')+
    '<div class="site-actions">'+
      (url?'<a class="primary"'+link+'>'+icon('arrow',16)+esc(w.open)+'</a>':'')+
      (url&&canPublish?'<button type="button" class="secondary" data-action="forge">'+icon('git',16)+esc(w.publish)+'</button>':'')+
      (readConsent&&!busy?btn('read',url?'refresh':'folder',w.read):'')+
      (url&&canCapture&&!preview.image&&!busy?btn('capture','image',w.capture,w.hint):'')+
    '</div>'
  if (preview?.image) node.querySelector('.site-shot img').src=preview.image
  if (sticky) thread.scrollTop=thread.scrollHeight
}

function request(view,capture,confirmed) {
  const {chat,seq,controller}=view
  if (view.busy || controller.signal.aborted) return
  view.busy=true
  view.error=''
  update(view)
  async function load() {
    if (controller.signal.aborted) return
    try {
      const result=await api('sitePreview',{chat,seq,capture,confirmed},controller.signal)
      view.preview=validate(result,capture || !!result.screenshot)
    } catch (error) {
      if (controller.signal.aborted) return
      view.error=error.message||words().error
      view.preview=null
    } finally {
      view.busy=false
      update(view)
    }
  }
  // Loading a chat with several pages must not launch several browsers at once.
  if (capture) captures=captures.then(load,load)
  else load()
}

async function action(view,name) {
  if (view.controller.signal.aborted) return
  const w=words()
  if (name==='refresh') request(view,view.autoCapture,false)
  if (name==='read') request(view,false,true)
  if (name==='capture' && view.preview && view.canCapture) request(view,true,true)
  if (name==='copy' && view.preview) {
    await navigator.clipboard.writeText(view.preview.url)
    notify(w.copied)
  }
  if (name==='zoom' && view.preview?.image) {
    modal(w.shot,'<img class="preview" alt="'+esc(view.entry)+'" src="'+view.preview.image+'">','big')
  }
}

export function renderSiteResults(state,task,thread) {
  const {mode,permissions:p}=state.config
  const allowed=mode!=='chat' && state.installed.includes('files') && ['allow','ask'].includes(p.read)
  const capture=[p.read,p.browser,p.web,p.launch]
  const canCapture=mode==='agent' && capture.every(value=>['allow','ask'].includes(value))
  const autoCapture=canCapture && capture.every(value=>value==='allow')
  const latest=new Map()
  if (allowed) for(const node of thread.querySelectorAll('[data-site-seq]')) {
    const path=node.dataset.sitePath.replaceAll('\\','/')
    latest.set(state.windows?path.toLowerCase():path,node)
  }
  const visible=new Set()
  for (const node of latest.values()) {
    const seq=Number(node.dataset.siteSeq), chat=state.id
    const key=JSON.stringify([chat,seq,mode,...capture])
    visible.add(key)
    let view=previews.get(key)
    if (!view) {
      if (task) continue
      view={node,seq,chat,entry:node.dataset.sitePath,controller:new AbortController(),busy:false,
        readConsent:p.read==='ask',canCapture,autoCapture,canPublish:mode==='agent' && p.web!=='deny'}
      previews.set(key,view)
      if (node.hasAttribute('data-site-command')) request(view,false,false)
      else if (!view.readConsent) request(view,autoCapture,false)
      else update(view)
    } else {
      view.node=node
      update(view)
    }
    node.onclick=e=>{
      const name=e.target.closest('[data-site]')?.dataset.site
      if (name) action(view,name).catch(failure)
    }
  }
  for(const [key,view] of previews) if (!visible.has(key)) {
    view.controller.abort()
    previews.delete(key)
  }
}
