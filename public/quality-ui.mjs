import { button, esc, hint } from './ui.mjs'
import { catalogText, locale, t } from './i18n.mjs'
import { pluginAllowed } from './capabilities.mjs'
import { variantSource } from './site-variant.mjs'

const labels={
  ru:['Быстрая сборка простых сайтов','По умолчанию модель придумывает дизайн и пишет код сайта. Включите, чтобы использовать готовые макеты меню, портфолио и услуг на русском или английском.','Проверка без запуска','Готовый макет','Дизайн модели','Ошибки','Предупреждения','Проверить вёрстку','Проверка неполная','Объявления','Упоминания','Выход за край','Не загружено изображений','Без подписи','Заблокировано','Результаты ограничены'],
  en:['Quick build for simple sites','By default, the model designs and codes the site. Turn this on to use templates for menus, portfolios and services in Russian or English.','Static check only','Template','Model-designed','Errors','Warnings','Check layout','Incomplete check','Definitions','References','Overflow','Broken images','Unlabelled','Blocked','Limited results'],
  uk:['Швидке створення простих сайтів','За замовчуванням модель створює дизайн і пише код сайту. Увімкніть, щоб використовувати шаблони меню, портфоліо й послуг російською або англійською.','Перевірка без запуску','Готовий макет','Дизайн моделі','Помилки','Попередження','Перевірити верстку','Перевірка неповна','Оголошення','Згадки','Вихід за межі','Не завантажено зображень','Без підпису','Заблоковано','Обмежені результати'],
  be:['Хуткае стварэнне простых сайтаў','Звычайна мадэль стварае дызайн і піша код сайта. Уключыце, каб выкарыстоўваць шаблоны меню, партфоліа і паслуг на рускай ці англійскай мове.','Праверка без запуску','Гатовы макет','Дызайн мадэлі','Памылкі','Папярэджанні','Праверыць вёрстку','Няпоўная праверка','Аб’явы','Згадкі','Выхад за край','Не загружана выяў','Без подпісу','Заблакавана','Абмежаваныя вынікі'],
  kk:['Қарапайым сайттарды жылдам жасау','Әдепкіде модель сайттың дизайнын жасап, кодын жазады. Орысша не ағылшынша мәзір, портфолио және қызметтерге дайын үлгілерді қолдану үшін қосыңыз.','Іске қоспай тексеру','Дайын үлгі','Модель жасаған дизайн','Қателер','Ескертулер','Беттелімді тексеру','Толық емес тексеру','Анықтамалар','Сілтемелер','Шектен шығу','Жүктелмеген суреттер','Белгісіз элементтер','Бұғатталған','Нәтижелер шектеулі'],
  de:['Einfache Websites schnell erstellen','Standardmäßig entwirft und programmiert das Modell die Website. Aktiviere diese Option für Vorlagen für Menüs, Portfolios und Dienstleistungen auf Russisch oder Englisch.','Statische Prüfung','Vorlage','Design vom Modell','Fehler','Warnungen','Layout prüfen','Prüfung unvollständig','Definitionen','Verweise','Überlauf','Fehlende Bilder','Ohne Beschriftung','Blockiert','Begrenzte Ergebnisse'],
  es:['Creación rápida de sitios sencillos','Por defecto, el modelo diseña y programa el sitio. Activa esta opción para usar plantillas de menús, portafolios y servicios en ruso o inglés.','Comprobación sin ejecución','Plantilla','Diseño del modelo','Errores','Advertencias','Comprobar diseño','Comprobación incompleta','Definiciones','Referencias','Desbordamiento','Imágenes sin cargar','Sin etiqueta','Bloqueado','Resultados limitados'],
  fr:['Création rapide de sites simples','Par défaut, le modèle conçoit et code le site. Activez cette option pour utiliser des gabarits de menus, portfolios et services en russe ou en anglais.','Analyse sans exécution','Gabarit','Création du modèle','Erreurs','Avertissements','Vérifier la mise en page','Vérification incomplète','Définitions','Références','Débordement','Images non chargées','Sans libellé','Bloqué','Résultats limités'],
  it:['Creazione rapida di siti semplici','Di norma il modello progetta il sito e ne scrive il codice. Attiva questa opzione per usare layout predefiniti per menu, portfolio e servizi in russo o inglese.','Controllo statico','Layout predefinito','Design del modello','Errori','Avvisi','Verifica layout','Verifica incompleta','Definizioni','Riferimenti','Sporgenza','Immagini non caricate','Senza etichetta','Bloccato','Risultati limitati'],
  pl:['Szybkie tworzenie prostych stron','Domyślnie model projektuje stronę i pisze jej kod. Włącz, aby używać szablonów menu, portfolio i usług w języku rosyjskim lub angielskim.','Kontrola bez uruchamiania','Gotowy szablon','Projekt modelu','Błędy','Ostrzeżenia','Sprawdź układ','Niepełna kontrola','Definicje','Odwołania','Poza obszarem','Brakujące obrazy','Bez etykiety','Zablokowano','Ograniczone wyniki'],
  pt:['Criação rápida de sites simples','Por padrão, o modelo cria o design e o código do site. Ative para usar layouts prontos de menus, portfólios e serviços em russo ou inglês.','Verificação estática','Layout pronto','Design do modelo','Erros','Avisos','Verificar layout','Verificação incompleta','Definições','Referências','Excesso de largura','Imagens não carregadas','Sem rótulo','Bloqueado','Resultados limitados'],
  tr:['Basit siteleri hızlı oluştur','Varsayılan olarak model siteyi tasarlar ve kodlar. Rusça veya İngilizce menü, portföy ve hizmet şablonlarını kullanmak için açın.','Çalıştırmadan denetim','Hazır şablon','Model tasarımı','Hatalar','Uyarılar','Düzeni denetle','Eksik denetim','Tanımlar','Başvurular','Taşma','Yüklenmeyen resimler','Etiketsiz','Engellendi','Sınırlı sonuçlar'],
  ar:['إنشاء سريع للمواقع البسيطة','يُصمّم النموذج الموقع ويكتب شيفرته تلقائيًا. فعّل هذا الخيار لاستخدام قوالب جاهزة للقوائم ومعارض الأعمال والخدمات بالروسية أو الإنجليزية.','فحص دون تشغيل','قالب جاهز','تصميم النموذج','الأخطاء','التحذيرات','فحص التخطيط','فحص غير مكتمل','التعريفات','المراجع','تجاوز العرض','صور لم تُحمّل','بلا تسمية','محظور','نتائج محدودة'],
  hi:['सरल साइटें तेज़ी से बनाएँ','डिफ़ॉल्ट रूप से मॉडल साइट का डिज़ाइन और कोड खुद बनाता है। रूसी या अंग्रेज़ी में मेन्यू, पोर्टफ़ोलियो और सेवाओं के लिए बने टेम्पलेट इस्तेमाल करने के लिए इसे चालू करें।','बिना चलाए जाँच','तैयार टेम्पलेट','मॉडल का डिज़ाइन','त्रुटियाँ','चेतावनियाँ','लेआउट जाँचें','अधूरी जाँच','परिभाषाएँ','संदर्भ','सीमा से बाहर','चित्र लोड नहीं हुए','बिना लेबल','अवरुद्ध','सीमित परिणाम'],
  zh:['快速构建简单网站','默认由模型设计网站并编写代码。开启后，俄语或英语菜单、作品集和服务页可使用现成模板。','仅静态检查','现成模板','模型设计','错误','警告','检查布局','检查未完成','定义','引用','溢出','加载失败的图片','无标签','已阻止','结果有限'],
  ja:['シンプルなサイトをすばやく作成','通常はモデルがサイトをデザインし、コードを書きます。オンにすると、ロシア語または英語のメニュー、ポートフォリオ、サービス紹介に既製テンプレートを使えます。','実行なしの静的チェック','既製テンプレート','モデルのデザイン','エラー','警告','レイアウトを確認','確認未完了','定義','参照','はみ出し','読み込めない画像','ラベルなし','ブロック済み','一部の結果のみ'],
  ko:['간단한 사이트 빠르게 만들기','기본적으로 모델이 사이트를 직접 디자인하고 코드를 작성합니다. 러시아어 또는 영어로 된 메뉴, 포트폴리오, 서비스 페이지에 기존 템플릿을 사용하려면 이 옵션을 켜세요.','실행 없이 검사','기존 템플릿','모델 디자인','오류','경고','레이아웃 검사','검사 미완료','정의','참조','너비 초과','로드되지 않은 이미지','레이블 없음','차단됨','결과 제한됨']
}

function words() {
  const [quick,help,staticCheck,assembled,original,errors,warnings,layout,incomplete,definitions,references,overflow,broken,unnamed,blocked,limited]=labels[locale()]||labels.en
  return {quick,help,staticCheck,assembled,original,errors,warnings,layout,incomplete,definitions,references,overflow,broken,unnamed,blocked,limited}
}

export function quickSitesControl(enabled) {
  const w=words()
  return '<label class="line preference"><input type="checkbox" name="quickSites" aria-describedby="quick-sites-help" '+(enabled?'checked':'')+'>'+esc(w.quick)+'</label>'+
    '<p class="hint" id="quick-sites-help">'+esc(w.help)+'</p>'
}

const permitted=value=>value==='allow' || value==='ask'
function browserAccess(config) {
  return config.mode==='agent' && pluginAllowed(config.model,'layout') &&
    ['read','browser','web','launch'].every(key=>permitted(config.permissions[key]))
}
const canCheckLayout=state=>state.installed.includes('layout') && browserAccess(state.config)
export function canVisit(state,path) {
  return canCheckLayout(state) && typeof path==='string' && /(?:\.html|(?:^|[\\/])src[\\/](?:main|index)\.[jt]sx?)$/i.test(path)
}
export function visitorButton(state,path) {
  return canVisit(state,path)?button('visit-file','monitor','Как посетитель',path,'secondary'):''
}
const lastCreation=messages=>messages.findLastIndex(m=>m.role==='tool' && m.detail?.tool==='files.create')

// The button holds a message number, never a path from tool output or the DOM.
export function layoutAction(state,seq,busy) {
  if (busy || !Number.isSafeInteger(seq) || !canCheckLayout(state)) return
  const key=name=>(state.windows?name.toLowerCase():name).replaceAll('\\','/')
  const recent=state.messages.slice(-24)
  const eligible=m=>m.role==='tool' && !m.detail?.failed && !m.detail?.skipped &&
    ['files.create','code.edit','site.open','site.screenshot','quality.check'].includes(m.detail?.tool) &&
    (m.detail.tool!=='quality.check' || state.installed.includes('quality')) &&
    (!m.detail.verification || state.installed.includes('files')) &&
    typeof m.detail.path==='string' && /\.html$/i.test(m.detail.path) &&
    m.detail.path.split(/[\\/]/).every(part=>part && !part.startsWith('.') && !/[:*?"<>|\x00-\x1f]/.test(part))
  const current=recent.find(m=>m.seq===seq)
  if (!current || !eligible(current)) return
  const path=current.detail.path
  if (recent.findLast(m=>eligible(m) && key(m.detail.path)===key(path))!==current) return
  return {tool:'layout.check',args:{path}}
}

export function layoutButton(state,message,busy) {
  if (busy || !message.detail?.path) return ''
  if (layoutAction(state,message.seq,busy)) return button('check-layout','monitor',words().layout,message.seq)+
    button('visit-site','monitor','Как посетитель',message.seq)
  // Open the plugin description only. Installing and running it are separate actions.
  const {config,installed,messages}=state
  const {verification,failed,skipped}=message.detail
  if (!installed.includes('layout') && verification?.originalDesign && verification.kind==='html' &&
      !failed && !skipped && browserAccess(config) && installed.includes('files') &&
      messages[lastCreation(messages)]===message)
    return button('plugin','blocks',catalogText('layout','Проверка вёрстки'),'layout')
  return ''
}

export function designVariant(state,seq,busy,maxLength=2000) {
  const {config,installed,messages}=state
  if (busy || state.active?.includes(state.id) || !Number.isSafeInteger(seq) ||
      config.mode!=='agent' || config.permissions.read!=='allow' || !permitted(config.permissions.write) ||
      !installed.includes('files') || !pluginAllowed(config.model,'files')) return
  const source=variantSource(messages)
  if (source?.file.seq===seq && source.brief.length<=Math.min(2000,maxLength)) return source.brief
}

export function designVariantButton(state,message,busy,maxLength) {
  return message.detail?.verification?.designVariant && designVariant(state,message.seq,busy,maxLength)
    ? button('design-variant','repeat','Другой дизайн',message.seq) : ''
}

const line=value=>'<bdi dir="ltr">#'+esc(value)+'</bdi>'
const details=(label,items)=>items.length?'<details><summary>'+esc(label)+'</summary><ul>'+items.join('')+'</ul></details>':esc(label)
const item=value=>'<li dir="auto">'+value+'</li>'
const count=(label,n)=>label+' '+n
const parts=values=>values.filter(Boolean).join(' · ')

function swatchRow(values) {
  if (!Array.isArray(values)) return ''
  const colors=values.slice(0,6).filter(c=>typeof c==='string' && /^#[0-9a-f]{6}$/i.test(c))
  if (colors.length<2) return ''
  const dots=colors.map((color,i)=>`<circle cx="${8+i*20}" cy="8" r="7" fill="${color}"><title>${color}</title></circle>`)
  return `<div><svg aria-hidden="true" width="${colors.length*20}" height="16" stroke="currentColor" stroke-opacity=".3">${dots.join('')}</svg></div>`
}

function staticReport(report,w,generated,read,withLayout) {
  const {kind,errors,warnings,assembled,repairs}=report
  if (!Array.isArray(errors) || !Array.isArray(warnings)) return
  const name=kind==='html'?'HTML':kind==='javascript'?'JavaScript':kind==='json'?'JSON':''
  const page=generated && kind==='html'
  const original=page && !assembled && report.originalDesign===true
  const origin=original?w.original:page && assembled && w.assembled
  const note=original && read==='allow' && typeof report.designNote==='string' && report.designNote.trim().slice(0,240)
  const palette=original && read==='allow'?swatchRow(report.swatches):''
  const art=original && read==='allow' && report.illustrated===true &&
    (typeof report.photo?.model==='string'?report.photo.model.trim().slice(0,80):'SVG')
  const visual=original && read==='allow' && report.visualReview===true && t('Оценка по снимкам')
  const author=art && report.photo && report.authorView===true && t('Автор видел изображение')
  const checked=art && report.photo && report.artChecked===true && t('Сюжет проверен')
  const redrawn=art && report.photo && report.artRetried===true && t('Изображение создано повторно')
  const design=parts([origin,art,redrawn,checked,author,visual])
  const header=parts([withLayout?t('Код'):w.staticCheck,name,repairs>0 && count(t('Исправлений'),repairs)])
  const summary=parts([count(w.errors,errors.length),count(w.warnings,warnings.length)])
  const issues=(list,label)=>list.map(issue=>item(esc(label)+' '+line(issue?.line)+' · '+esc(issue?.message)))
  return (design?'<div class="inspection-design"><strong>'+esc(design)+'</strong>'+palette+'</div>':'')+
    (note?'<div class="inspection-note" dir="auto">'+esc(note)+'</div>':'')+
    '<div class="inspection-line"><b>'+esc(header)+'</b><div>'+
    details(summary,[...issues(errors,w.errors),...issues(warnings,w.warnings)])+'</div></div>'
}

function layoutReport(report,w) {
  if (!Array.isArray(report.widths) || !Array.isArray(report.errors)) return
  const passed=report.ok===true
  const widths=report.widths.map(row=>{
    const problems=parts([row?.overflow && count(w.overflow,row.overflow+' px'),
      row?.topClip && count(t('Обрезано сверху'),row.topClip+' px'),
      row?.textOverlap && count(t('Наложение текста'),row.textOverlap+' px'),
      row?.coveredControls && count(t('Перекрытые элементы управления'),row.coveredControls),
      row?.smallArt && count(t('Мелкое главное изображение'),row.smallArt+' px'),
      row?.blankSvg && t('Крупная SVG-иллюстрация почти не видна'),
      row?.lowContrast && count(t('Слабый контраст'),row.lowContrast),
      row?.placeholderLinks && count(t('Возможные пустые ссылки'),row.placeholderLinks),
      row?.mouseOnly && count(t('Без фокуса клавиатуры'),row.mouseOnly),
      row?.brokenImages && count(w.broken,row.brokenImages),row?.unnamed && count(w.unnamed,row.unnamed),row?.limited && w.limited])
    const info=problems || !passed && t('Пройдено')
    return '<li><bdi dir="ltr">'+esc(row?.width)+' px</bdi>'+(info?'<span>'+esc(info)+'</span>':'')+'</li>'
  })
  const status=report.ok===true?t('Пройдено'):report.ok===false?w.errors:w.incomplete
  const examples=report.widths.flatMap(row=>Array.isArray(row?.examples) && row.examples.length?
    [item(esc(row.width)+' px · '+esc(row.examples.join(', ')))]:[])
  const notes=[...report.errors.map(text=>item(esc(text))),...examples]
  const {tested,distinct}=report.switches || {}
  const switched=Number.isInteger(tested) && tested>=2 && tested<=6 &&
    Number.isInteger(distinct) && distinct>0 && distinct<=tested &&
    count(t('Вариантов текста после переключения'),distinct+'/'+tested)
  const light=typeof report.lightResponse==='boolean' && t(report.lightResponse?'Рисунок стал ярче':'Рост яркости не обнаружен')
  const interaction=parts([switched,light])
  if (report.ok===null && report.summary) notes.push(item(esc(report.summary)))
  const result=parts([t('Вёрстка'),status,report.blocked && count(w.blocked,report.blocked)])
  return '<div class="inspection-line"><b>'+esc(result)+'</b>'+(interaction?'<span>'+esc(interaction)+'</span>':'')+'</div>'+
    '<ul class="inspection-widths'+(passed?' passed':'')+'">'+widths.join('')+'</ul>'+
    (notes.length?details(t('Подробности'),notes):'')
}

function navigation(report,w,search,preview) {
  const hits=search?report.matches:report.symbols
  if (!Array.isArray(hits)) return
  const n=search?hits.filter(hit=>hit?.kind==='definition').length:hits.length
  const label=parts([count(w.definitions,n),search && count(w.references,hits.length-n),
    search && count(t('Файлы'),report.scanned),report.limited && w.limited])
  const rows=hits.map(hit=>{
    if (!search) return item(line(hit?.line)+' <code>'+esc(hit?.kind)+' '+esc(hit?.name)+'</code>')
    const file=preview && typeof hit?.path==='string'?button('preview','file',hit.path,hit.path):'<bdi>'+esc(hit?.path)+'</bdi>'
    const position=hit?.kind==='definition'?'<strong>'+line(hit?.line)+'</strong>':line(hit?.line)
    return item(file+' '+position+' <code>'+esc(hit?.text)+'</code>')
  })
  return '<div>'+esc(label)+'</div>'+(rows.length?'<ul>'+rows.slice(0,4).join('')+'</ul>':hint('Ничего не найдено'))+
    (rows.length>4?details(t('Показать все')+' · '+hits.length,rows.slice(4)):'')
}

const tools=new Set(['quality.check','layout.check','navigator.find','navigator.outline'])
export function qualityReport(state,message) {
  const {tool,verification,failed}=message.detail
  const manual=tools.has(tool)
  if (!manual && !verification) return
  const {config,installed}=state
  const plugin=manual?tool.split('.')[0]:'files'
  if (config.mode==='chat' || !permitted(config.permissions.read) || !installed.includes(plugin) ||
      !pluginAllowed(config.model,plugin) || tool==='layout.check' && !canCheckLayout(state)) return {hidden:true}
  if (failed || tool==='site.react') return
  const w=words()
  let data=verification, body
  if (manual) {
    try { data=JSON.parse(message.content) } catch { /* Older or truncated tool output. */ }
  }
  if (data) {
    if (tool==='layout.check') body=layoutReport(data,w)
    else if (tool.startsWith('navigator.')) body=navigation(data,w,tool==='navigator.find',
      installed.includes('files') && config.permissions.read==='allow')
    else {
      const layout=data.layout && config.permissions.read==='allow' && canCheckLayout(state) && layoutReport(data.layout,w)
      body=staticReport(data,w,tool==='files.create',config.permissions.read,!!layout)
      if (body && layout) body+=layout
    }
  }
  const icon=manual?(tool==='layout.check'?'monitor':tool==='quality.check'?'shield':'search'):null
  return {icon,body:'<div class="inspection">'+(body || hint('Проверьте параметры и результат.'))+'</div>'}
}
