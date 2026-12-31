import { t } from './i18n.mjs'
import { esc } from './ui.mjs'

const actions = [
  ['Написать код','code'], ['Создать сайт','site'],
  ['Создать картинку','image'], ['Смонтировать видео','video']
]

export function ideas(icon,limited=false) {
  return (limited?actions.slice(0,2):actions).map(([title,id]) => `<button data-action="idea" data-id="${id}">
    <img class="art" width="56" height="56" src="/idea-${id}.png" alt="">
    <span>${esc(t(title))}</span>${icon('arrow',15)}
  </button>`).join('')
}
