import { inspectionRequest } from './inspection.mjs'

// Matching selects instructions and tool schemas. It never grants access or executes a tool.
const topics = {
  navigator:/найди (?:символ|определение|объявление|использования)|структур[ау] файла|где (?:определен|объявлен)|\b(?:find (?:symbol|references|definition)|outline of)\b/iu,
  quality:/проверь синтаксис|пустые ссылки|статическ\p{L}* проверк|\b(?:check syntax|static check|broken anchors)\b/iu,
  layout:/проверь (?:в[её]рстку|адаптивность)|горизонтальн\p{L}* прокрутк|\b(?:check (?:responsive )?layout|horizontal overflow)\b/iu,
  files: /файл|папк|директор|каталог|файли|тэчк|бум[аә]|қалта|\b(?:files?|folders?|directory|directories|workspace|datei\w*|ordner|archivo\w*|carpeta\w*|fichier\w*|dossier\w*|cartell\w*|plik\w*|folder\w*|arquivo\w*|pasta\w*|dosya\w*|klasör)|ملف|مجلد|फ़ाइल|फाइल|फ़ोल्डर|文件|目录|ファイル|フォルダ|파일|폴더/u,
  code: /код(?:а|ом|е|у|инг)?(?:$|[^\p{L}])|скрипт|программ|розроб|бағдарлама|функци|функці|исправь ошиб|рефактор|\.((?:m|c)?js|jsx|tsx?|py|html|css|cpp|rs|go|java)\b|\b(?:code|coding|function\w*|script\w*|debug\w*|refactor\w*|python|html|css|javascript|typescript|landing page|bugfix|fix bugs?|programm\w*|funktion\w*|código|función|fonction\w*|codice|funzione|kod|funkcj\w*|programa|função|fonksiyon)|برمج|كود|شيفرة|कोड|प्रोग्राम|代码|函数|编程|コード|関数|プログラム|코드|함수|프로그래/u,
  terminal: /командн|терминал|термінал|запусти тест|сборк|собери проект|жинақтау|\b(?:npm|pnpm|yarn|shell|terminal\w*|command\w*|tests?|build|befehl\w*|compil\w*|comando\w*|commande\w*|polecen\w*|komut\w*)\b|طرفية|أوامر|टर्मिनल|कमांड|终端|命令|ターミナル|コマンド|터미널|명령/u,
  review: /\b(?:git|diff|commit\w*|staged|code review|révision|revisão|revisión|revisione|änderungen|zmiany|değişiklik)\b|ревью|коммит|перевір зміни|өзгерістер|مراجعة التغييرات|बदलाव|代码审查|变更|差分|レビュー|변경 사항|코드 리뷰/u,
  animation: /анимаци|анімаці|анімацы|анимируй|мультик|мультфильм|\b(?:animat\w*|animaci[oó]n|animazione|animacja|anima[cç][aã]o|animasyon|apng)\b|متحرك|एनीमेशन|एनिमेशन|动画|アニメ|애니메이션/u,
  sound: /звук|звучан|дыбыс|гукавы|саунд|\b(?:sounds?|sfx|whoosh|ping|laser|geräusch\w*|ton(?:effekt\w*)?|sonido\w*|effet sonore|suono|effetto sonoro|dźwięk\w*|efeito sonoro|ses efekti)\b|مؤثر صوتي|ध्वनि|आवाज़ का प्रभाव|音效|声音效果|効果音|사운드|효과음/u,
  speech: /озвуч|голос|диктор|вслух|агуч|дауыста|\b(?:speech|aloud|tts|voice(?:over)?|narrat\w*|vorlesen|sprachausgabe|voz alta|haut[e]? voix|alta voce|synteza mowy|głos|narra[cç][aã]o|seslendir\w*)|تعليق صوتي|اقرأ|वाचन|पढ़कर|आवाज़ दो|朗读|配音|読み上げ|음성|읽어/u,
  image: /картин|изображ|нарисуй|рисунок|логотип|иллюстрац|малюн|зображен|намалюй|сурет|\b(?:images?|pictures?|draw|illustrat\w*|png|logo\w*|photos?|bild\w*|zeichne|imagen\w*|dibuj\w*|dessin\w*|immagine|disegn\w*|obraz\w*|rysun\w*|imagem|desenh\w*|resim|görsel)|صور[ةه]|ارسم|चित्र|तस्वीर|图像|图片|绘制|画像|イラスト|그림|이미지/u,
  video: /видео|відео|відэа|бейне|клип|монтаж|смонт|нарез|ролик|залипал|реклам|\b(?:videos?|vidéo\w*|vídeos?|clips?|reels?|highlights?|montage|film\w*|mp4|mov|mkv|webm)\b|فيديو|वीडियो|视频|剪辑|動画|映像|비디오|동영상/u,
  desktop: /мыш[ьи]|курсор|экран|скриншот|екран|клави|окн[оа]|рабоч(?:ем|ий|его) стол|жұмыс үстел|\b(?:desktop|mouse|screen(?:shot)?s?|keyboard|windows|cursor|bildschirm\w*|maus|pantalla|ratón|écran|souris|schermo|zrzut ekranu|mysz\w*|tela|teclado|ekran\w*|fare)\b|شاشة|الفأرة|स्क्रीन|माउस|屏幕|截图|鼠标|画面|マウス|스크린샷|마우스/u,
  web: /сайт|страниц|сторінк|браузер|ссылк|https?:\/\/|парақша|\b(?:browser\w*|website\w*|web(?:page)?|chrome|edge|webseite\w*|navegador|navigateur|page web|sito web|przeglądark\w*|tarayıcı\w*)\b|متصفح|موقع|वेबसाइट|ब्राउज़र|网页|网站|浏览器|ブラウザ|サイト|브라우저|웹사이트/u,
  unity: /юнити|юніті|\bunity\b|\.cs\b|유니티|ユニティ/u,
  roblox: /роблокс|робл[оа]кс|\broblox\b|\bluau\b|\.rbxlx?\b|로블록스|ロブロックス|روبلوكس/u
}

// Prefer what the user asks to do over incidental nouns such as "file" in a request for narration.
const actions = {
  speech: /^(?:озвуч|произнеси|прочитай вслух|read aloud|narrate|speak\b|озвучити|агуч|дауыста|прочитай уголос|lies .* vor|lee en voz alta|leggi .*alta voce|اقرأ|朗读|読み上げ)/u,
  desktop: /^(?:сделай (?:снимок экрана|скриншот)|take a screenshot|покажи (?:открытые )?окна|перемести (?:мышь|курсор)|(?:кликни|щелкни|нажми) (?:мышью|в окне|по экрану)|(?:move|drag) (?:the )?(?:mouse|cursor)|(?:list|show) (?:open )?windows|zrób zrzut)/u,
  files: /^(?:создай (?:новую )?папку|создай (?:новый )?файл|(?:покажи|прочитай|открой) (?:содержимое )?файл|найди (?:строку|текст)|list files|(?:create|read|show) (?:a |the )?(?:file|folder)\b)/u,
  review: /^(?:сделай ревью|проверь изменения|review (?:the |my )?(?:code|changes|staged|git|diff))/u,
  terminal: /^(?:запусти (?:тест|сборк|команд)|выполни команд|собери проект|run (?:the )?(?:tests?|command|build|npm)\b)/u,
  code: /^(?:(?:напиши|создай|сделай|сгенерируй|сгенерировать|разработай|сверстай|исправь|добавь) (?:мне )?(?:новый |прост[а-я]+ |одностраничн[а-я]+ |браузерную )?(?:калькулятор|веб[- ]?(?:игр|приложени)|функци|скрипт|код|программ|сайт|веб[- ]?сайт|лендинг|приложени|игру|ошиб|компонент)|(?:create|build|write|develop|make|fix|generate) (?:(?:a|an|the|new|simple|small|single[- ]page|browser|python|javascript|html) )*(?:site|web(?:site|page| app)?|landing page|script|function|program|app|game|bug|code|component)\b|замени в (?:файле )?|replace .+ with )/u,
  web: /^(?:(?:прочитай|открой|проверь|зайди на|посети) (?:сайт|страниц|ссылк|https?:)|(?:visit|browse|open|check) (?:the |a )?(?:website|page|https?:))/u,
  video: /^(?:смонтируй|нарежь|вырежи|склей|собери из |(?:сделай|создай) (?:вертикальн\p{L}* )?(?:ролик|нарезку|видео|клип|монтаж)|(?:edit|trim|cut|remix|clip) (?=.*(?:video|montage|clips?|[.](?:mp4|mov|avi|mkv|webm)))|(?:make|create) (?:a )?(?:video|montage|clip)\b)/u,
  animation: /^(?:анимируй|оживи|(?:сделай|создай|сгенерируй) (?:\S+ )?анимаци|animate\b|(?:make|create|render|generate) (?:an? )?(?:\S+ )?animation\b)/u,
  sound: /^(?:(?:создай|сделай|сгенерируй) (?:звук|звуковой эффект)|(?:generate|create|make) (?:a )?(?:\S+ )?sound\b)/u,
  image: /^(?:нарисуй|нарисовать|(?:создай|создать|сделай|сгенерируй|сгенерировать) (?:(?:реалистич\p{L}*|фотореалистич\p{L}*|красив\p{L}*) )?(?:изображение|картинку|логотип|рисунок|иллюстрацию|фото|фотку|портрет|png)|draw\b|(?:generate|create|make) (?:an? )?(?:image|picture|logo|photo)\b)/u
}

export function polite(text) {
  return text.trim().replace(/^(?:(?:пожалуйста|please),?\s+|можешь,?\s+(?:пожалуйста,?\s+)?|(?:can|could|would) you (?:please )?)/iu, '')
}

function normalize(text) {
  return polite(text).normalize('NFC').toLowerCase().replace(/ё/g,'е')
}

function primary(task) {
  const inspection=inspectionRequest(task)
  if (inspection) return inspection.tool.split('.')[0]
  const action = Object.keys(actions).find(id=>actions[id].test(task))
  if (action==='code' || !action) {
    if (topics.unity.test(task)) return 'unity'
    if (topics.roblox.test(task)) return 'roblox'
  }
  return action
}

function customScore(p,task) {
  if ((p.name.length>=3 && task.includes(p.name.toLowerCase())) || task.split(/\s+/).includes(p.id)) return 16
  const words = new Set((p.name+' '+p.description).toLowerCase().match(/[\p{L}\d]{5,}/gu))
  let hits = 0
  for (const word of words) if (task.includes(word.slice(0,5))) hits++
  return Math.min(hits*2,8)
}

export function rank(plugins,text) {
  const task = normalize(text)
  const target = primary(task)
  const matches = []
  for (const p of plugins) {
    let score = 0
    if (p.custom) score=customScore(p,task)
    else if (p.id===target) score=12
    else if (p.tools.some(t=>task.includes(t.name))) score=10
    else if (Object.hasOwn(topics,p.id) && topics[p.id].test(task)) score=p.id==='files'?2:4
    if (score && !(target==='code' && p.id==='web' && !/браузер|https?:|browser/.test(task))) matches.push({p,score})
  }
  return matches.sort((a,b)=>b.score-a.score).slice(0,3).map(item=>item.p)
}

export function requestedPlugin(text) {
  const task = normalize(text)
  if (task.startsWith('/') || /^(?:как |что |в чем |чем |почему |расскажи |объясни |не |how |what |why |explain |do not |don't )/u.test(task)) return null
  const action = primary(task)
  if (!action) return null
  if (['unity','roblox'].includes(action) && !/^(?:создай|напиши|сделай|проверь|открой|запусти|определи|create|write|make|check|open|run|build)\s/u.test(task)) return null
  return action
}
