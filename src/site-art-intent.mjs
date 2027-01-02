// A limit on checks or retries still permits the first requested render.
// Remove only the specific control phrase when reading image negations.
const reviewLimit=/(?:не (?:проверяй|оценивай|анализируй)|(?:без|пропусти) проверк[уи]) (?:сам[оу]\p{L}* )?(?:сюжет|картинк|рисун|фото|иллюстрац|изображени)\p{L}*|\b(?:do not|don['’]t|never|skip) (?:check|review|verify|inspect)(?:ing)? (?:the |this |my )?(?:artwork|images?|photos?|illustrations?|pictures?)\b/giu
const retryLimit=/(?:не (?:делай|запускай) повторн\p{L}* (?:попыт\p{L}*|генераци\p{L}*)|не (?:перерисовывай|перегенерируй|повторяй)|не (?:генерируй|рисуй|создавай) (?:\p{L}+ )?(?:заново|повторно))|\b(?:no retries|no retry|do not retry|don['’]t retry|never retry|do not redraw|do not regenerate)\b/giu

export function inspectArtAllowed(text) {
  const task=text.replace(/\s+/g,' ')
  return task.replace(reviewLimit,'')===task && !/не проверяй(?:[.!?,]|$)|без проверок|\b(?:no checks?|without checks?)\b/iu.test(task)
}

export function redrawAllowed(text) {
  const task=text.replace(/\s+/g,' ')
  return task.replace(retryLimit,'')===task &&
    !/(?:только|ровно|всего) (?:один|1) раз|(?:одн[ау]|1) попытк[ау]|без повтор\p{L}*|\b(?:only once|once only|(?:just |only |exactly )?(?:one|1) (?:attempt|try|render)|(?:generate|draw|render) (?:\w+ ){0,3}once)\b/iu.test(task)
}

// A negative list ("no templates or photos") shares its negation. A new
// positive request ("without templates with a photo") starts a new clause.
function clauses(text='') {
  return text.replace(/\s+/g,' ').replace(reviewLimit,', ').replace(retryLimit,', ')
    .replace(/((?<!\p{L})без (?:готов\p{L}* )?(?:шаблон\p{L}*|макет\p{L}*|фото\p{L}*|svg)) (?=(?:(?:и|но) )?(?:с|добавь|нужн\p{L}*|сгенерируй|создай|помести|покажи|вставь|нарисуй) )/giu,'$1, ')
    .replace(/(\b(?:without|no) (?:(?:a|any|prebuilt|ready-made) ){0,2}(?:templates?|photos?|photographs?|svg)) (?=(?:(?:and|but) )?(?:with|add|generate|include|create|draw) )/gi,'$1, ')
}

function declined(ru,en) {
  const action='(?:добавляй|нужн\\p{L}*|используй|генерируй|создавай|делай|рисуй|вставляй)'
  const nouns='(?:'+ru+')(?!\\p{L})'
  return new RegExp([
    '(?<!\\p{L})(?:без|никаких|не '+action+') (?:[\\p{L}-]+ ){0,3}'+nouns,
    '(?<!\\p{L})'+nouns+' (?:[\\p{L}-]+ ){0,2}не '+action,
    "\\b(?:no|without|avoid|do not|don['’]t|never) (?:[\\w-]+ ){0,4}(?:"+en+")\\b"
  ].join('|'),'iu')
}

const noVisuals=declined('(?:изображени|картинк|иллюстраци|график|рисунк)\\p{L}*|картинок|рисунок|картин','images?|pictures?|illustrations?|graphics?|drawings?|artwork|imagery')
const noPhotos=declined('фото\\p{L}*','photos?|photographs?|photography')
const noVectors=declined('svg','svg')

export function noPageArtwork(text) {
  const request=clauses(text)
  return /только текст(?!\p{L})|\b(?:text[- ]only|only text)\b/iu.test(request) || noVisuals.test(request)
}

// Supplied assets can be displayed. They are not a request to render new ones.
function supplied(text) {
  return /\.(?:jpe?g|png|webp|avif|gif|svg|bmp)(?![\p{L}\d])|https?:\/\/|data:image\/|(?:из папки|приложенн|прикрепл[её]нн|загруженн|мои |мое |мо[её] |мою |готовы[ех] )[^.!?\n]{0,28}(?:фото|картин|изображ)|(?:фото|картин|изображ)[^.!?\n]{0,26}(?:из (?:папки|файла|проекта)|из вложения)|\b(?:attached|provided|supplied|uploaded|existing|my) (?:\w+ ){0,2}(?:images?|photographs?|photos?|pictures?)\b/iu.test(text)
}

export function skipPhoto(text) {
  return supplied(text) || noPageArtwork(text) || noPhotos.test(clauses(text)) ||
    /без генерации|только svg|\b(?:svg only|only svg)\b/iu.test(text)
}

export function skipVector(text) {
  return supplied(text) || noPageArtwork(text) || noVectors.test(clauses(text)) ||
    /без генерации|только фото|\b(?:photos? only|only photos?)\b/iu.test(text)
}
