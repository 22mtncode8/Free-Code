import { languages } from '../public/languages.mjs'

const byId = new Map(languages.map(row => [row[0], row]))

// A one-word answer can discard the visual context that disambiguates a
// subject's name. Collect a short description in the requested language first.
const captions = [
  ['ru',/одним словом|одно слово/iu,'Опиши в одном коротком предложении, что изображено на снимке.'],
  ['en',/\b(?:one|single)[ -]word\b/iu,'Describe the photo in one short sentence.'],
  ['uk',/одним словом|одне слово/iu,'Опиши одним коротким реченням, що зображено на фото.'],
  ['be',/адным словам|адно слова/iu,'Апішы адным кароткім сказам, што на здымку.'],
  ['kk',/бір сөз/iu,'Суретті бір қысқа сөйлеммен сипатта.'],
  ['de',/\bein(?:em)? (?:einzige[snm] )?wort\b/iu,'Beschreibe das Foto in einem kurzen Satz.'],
  ['es',/una (?:sola )?palabra/iu,'Describe la foto en una frase corta.'],
  ['fr',/un (?:seul )?mot\b/iu,'Décris la photo en une phrase courte.'],
  ['it',/una (?:sola )?parola/iu,'Descrivi la foto in una breve frase.'],
  ['pl',/jednym słowem|jedno słowo/iu,'Opisz zdjęcie jednym krótkim zdaniem.'],
  ['pt',/uma (?:só )?palavra/iu,'Descreva a foto em uma frase curta.'],
  ['tr',/(?:tek|bir) kelime/iu,'Fotoğrafı tek bir kısa cümleyle açıkla.'],
  ['ar',/كلمة واحدة/u,'صِف الصورة في جملة قصيرة واحدة.'],
  ['hi',/एक शब्द/u,'चित्र का वर्णन एक छोटे वाक्य में करें।'],
  ['zh',/一个词|一個詞/u,'用一句简短的话描述这张照片。'],
  ['ja',/一言で|一語で/u,'写真の内容を短い一文で説明してください。'],
  ['ko',/한\s*단어/u,'사진을 짧은 한 문장으로 설명하세요.']
]

export function photoCaption(config,text) {
  // Reading text or counting needs the actual pixels in the final request.
  if (text.length>320 || /прочита|надпис|текст|букв|цифр|сколько|не (?:отвечай )?одним|\b(?:ocr|read|text|written|letter|number|count|how many|not (?:in )?one)\b|文字|何個|글자/iu.test(text)) return ''
  // Only an explicit answer format following a question qualifies. A task
  // such as "add one word to the page" still needs its usual tools.
  const parts=/^([^?？؟]{1,250}[?？؟])\s*([^?？؟]{1,80})$/u.exec(text.trim())
  if (!parts) return ''
  const found=captions.find(([,pattern])=>pattern.test(parts[2]))
  if (!found) return ''
  return (captions.find(([id])=>id===config.responseLanguage) || found)[2]+'\n'+parts[1]
}

export function languageRule(config, file=false) {
  const { responseLanguage: code, customLanguage } = config
  const name = code === 'custom' ? customLanguage : byId.get(code)?.[2]
  if (!name) return file ? '' : 'Reply in the user’s language.'
  if (file) return 'Write comments and user-facing text in ' + name + '. Keep code syntax, identifiers and exact literals unchanged.'
  return 'Always answer in ' + name + ', even when the question is in another language. Preserve code, file names and tool JSON.'
}

// Only reinforce the copy going to the model. The saved conversation stays unchanged.
export function emphasizeLanguage(config, request) {
  if (config.responseLanguage === 'auto') return
  const [, , , instruction, cue] = byId.get(config.responseLanguage)
  const last = request.at(-1)
  last.content = (instruction || languageRule(config)) + '\n\n' + last.content + '\n\n'
    + (cue || 'Answer in ' + config.customLanguage + ':')
}

const scripts = [
  [['ru','uk','be','kk'], /\p{Script=Cyrillic}/u],
  [['en','de','es','fr','it','pl','pt','tr'], /\p{Script=Latin}/u],
  [['ar'], /\p{Script=Arabic}/u],
  [['hi'], /\p{Script=Devanagari}/u],
  [['zh'], /\p{Script=Han}/u],
  [['ja'], /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u],
  [['ko'], /\p{Script=Hangul}/u]
]

// A script mismatch is useful for prose, but ambiguous for code, paths, literal
// output, names, quotations and languages sharing an alphabet. Leave these alone.
const prose = s => /^[\p{L}\p{N}\p{M}\s,.!?:'’—–\-。，、！？،؟…]+$/u.test(s) && /[.!?。！？؟…]$/u.test(s.trim())
const literal = /перев[ео]|дословно|цитат|транслит|translat|verbatim|literal|exactly|tradu|übersetz|翻译|翻訳/iu
const numbers = s => (s.match(/\p{N}+/gu)||[]).join(' ')

export function translationRequest(config, question, reply) {
  const id = config.responseLanguage
  const alphabet = scripts.find(([codes])=>codes.includes(id))?.[1]
  if (!alphabet || reply.length>Math.min(2400,config.model.context*.7) || alphabet.test(reply)
      || !prose(reply) || literal.test(question) || (reply.match(/\p{L}/gu)||[]).length < 16) return null
  const [,,name,instruction,cue] = byId.get(id)
  return {
    messages: [
      {role:'system',content:'Translate the supplied text into '+name+'. Return only the translation. Preserve names and numbers. '+instruction},
      {role:'user',content:reply+'\n\n'+cue}
    ],
    accept(value) {
      if (!value || value.length>4*reply.length || !prose(value) || numbers(value)!==numbers(reply)) return false
      const letters = value.match(/\p{L}/gu) || []
      const matching = letters.filter(letter=>alphabet.test(letter)).length
      return matching>=3 && matching>letters.length*.6
    }
  }
}
