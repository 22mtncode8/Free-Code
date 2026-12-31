export function check(value, error) {
  if (!value) throw new Error(error)
}

export function string(value, label, max = 256, allowEmpty = false) {
  check(typeof value === 'string' && !value.includes('\0') && value.length <= max && (allowEmpty || value.trim()),
    'Проверьте поле «' + label + '» (до ' + max + ' символов)')
  return value
}

export function object(value, label = 'параметры') {
  check(value && typeof value === 'object' && !Array.isArray(value), 'Проверьте ' + label)
  return value
}

export function choice(value, options, label) {
  check(options.includes(value), 'Недопустимое значение поля «' + label + '»')
  return value
}

export function number(value, min, max) {
  check(Number.isFinite(value) && value >= min && value <= max, 'Ожидается число от ' + min + ' до ' + max)
  return value
}

export function asText(value, max = 16000) {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? ''
  return text.length > max ? text.slice(0, max) + '\n… [вывод сокращён]' : text
}

export function localUrl(url) {
  const parsed = new URL(string(url, 'Адрес сервера', 500))
  check(['http:', 'https:'].includes(parsed.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
    && !parsed.username && !parsed.password && !parsed.search && !parsed.hash,
    'Укажите локальный адрес сервера, например http://127.0.0.1:11434')
  return parsed.href.replace(/\/+$/, '')
}
