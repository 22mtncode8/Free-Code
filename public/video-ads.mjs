import { $, esc, field, hint, notify, opt } from './ui.mjs'
import { t } from './i18n.mjs'

const placementOptions=[['end','В конце ролика'],['middle','В середине ролика'],['interval','Через равные интервалы']]

function schedule({placement='end',interval=30}={}) {
  const label=esc(t('Когда вставлять рекламу'))
  return '<label class="field">'+label+'<select name="adPlacement">'+opt(placementOptions,placement)+'</select></label>'+
    '<div data-ad-interval>'+field('adInterval','Интервал в секундах',interval,'','type="number" min="1" max="300" step="1" required')+
    hint('Интервал считается по готовой нарезке без учёта рекламы.')+'</div>'
}

export function videoAdSettings(defaults) {
  return '<form id="video-ads-form" class="info" data-video-ads><strong>'+esc(t('Реклама в видео'))+'</strong>'+
    hint('Укажите рекламный файл из проекта в чате. В сообщении можно выбрать другое время.')+
    schedule(defaults)+'<div class="actions"><button type="submit" class="secondary">'+esc(t('Сохранить'))+'</button></div></form>'
}

export function videoAdFields(example,defaults) {
  const placement=example.adPlacement ?? (example.adInterval!=null?'interval':defaults?.placement)
  const interval=example.adInterval ?? defaults?.interval
  return '<div class="info" data-video-ads>'+field('ad','Файл рекламы в проекте',example.ad,'ad.mp4')+
    '<div data-ad-options>'+schedule({placement,interval})+
    field('adSeconds','Длительность рекламы в секундах',example.adSeconds,'30','type="number" min="0.04" max="300" step="0.001"')+'</div></div>'
}

export function bindVideoAdFields() {
  const box=$('[data-video-ads]')
  if (!box) return
  const ad=$('[name=ad]',box), placement=$('[name=adPlacement]',box)
  const update=()=>{
    const active=!ad || !!ad.value.trim()
    if (ad) {
      $('[data-ad-options]',box).hidden=!active
      $('[name=adSeconds]',box).disabled=!active
      placement.disabled=!active
    }
    const enabled=active && placement.value==='interval'
    $('[data-ad-interval]',box).hidden=!enabled
    $('[name=adInterval]',box).disabled=!enabled
  }
  if (ad) ad.oninput=update
  placement.onchange=update
  update()
}

export async function saveVideoAds(app,data) {
  const videoAds={placement:data.adPlacement}
  if (data.adPlacement==='interval') videoAds.interval=Number(data.adInterval)
  await app.configure({videoAds})
  notify('Настройки сохранены')
}
