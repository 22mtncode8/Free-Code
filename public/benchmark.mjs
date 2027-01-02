import { panel, post } from './ui.mjs'
import { locale, t } from './i18n.mjs'

const labels={
  ru:['Измерить скорость','Проверить модель кода','4 пробных задания на английском без данных проекта. До 4 минут.','Инструмент','Правка','Логика'],
  en:['Measure speed','Test coding model','Sample of 4 English tasks without project data. Up to 4 minutes.','Tool','Edit','Logic'],
  uk:['Виміряти швидкість','Перевірити модель коду','4 пробні завдання англійською без даних проєкту. До 4 хвилин.','Інструмент','Правка','Логіка'],
  be:['Вымераць хуткасць','Праверыць мадэль кода','4 пробныя заданні па-англійску без даных праекта. Да 4 хвілін.','Інструмент','Праўка','Логіка'],
  kk:['Жылдамдықты өлшеу','Код моделін тексеру','Жоба деректерінсіз ағылшын тіліндегі 4 сынақ тапсырмасы. 4 минутқа дейін.','Құрал','Өңдеу','Логика'],
  de:['Tempo messen','Codemodell testen','4 englische Beispielaufgaben ohne Projektdaten. Bis zu 4 Minuten.','Werkzeug','Änderung','Logik'],
  es:['Medir velocidad','Probar modelo de código','4 tareas de ejemplo en inglés sin datos del proyecto. Hasta 4 minutos.','Herramienta','Edición','Lógica'],
  fr:['Mesurer la vitesse','Tester le modèle de code','4 exercices en anglais sans données du projet. Jusqu’à 4 minutes.','Outil','Modification','Logique'],
  it:['Misura velocità','Prova modello di codice','4 esercizi in inglese senza dati del progetto. Fino a 4 minuti.','Strumento','Modifica','Logica'],
  pl:['Zmierz szybkość','Sprawdź model kodu','4 próbne zadania po angielsku bez danych projektu. Do 4 minut.','Narzędzie','Edycja','Logika'],
  pt:['Medir velocidade','Testar modelo de código','4 exercícios em inglês sem dados do projeto. Até 4 minutos.','Ferramenta','Edição','Lógica'],
  tr:['Hızı ölç','Kod modelini sına','Proje verisi olmadan 4 İngilizce örnek görev. En fazla 4 dakika.','Araç','Düzenleme','Mantık'],
  ar:['قياس السرعة','اختبار نموذج البرمجة','٤ مهام تجريبية بالإنجليزية دون بيانات المشروع. حتى ٤ دقائق.','الأداة','التعديل','المنطق'],
  hi:['गति मापें','कोड मॉडल जाँचें','प्रोजेक्ट डेटा के बिना अंग्रेज़ी में 4 नमूना कार्य। 4 मिनट तक।','टूल','संपादन','तर्क'],
  zh:['测速','测试编程模型','4 道英文样题，不使用项目数据。最多 4 分钟。','工具','编辑','推理'],
  ja:['速度を測定','コードモデルをテスト','英語の例題 4 問。プロジェクトデータは使用しません。最長 4 分。','ツール','編集','論理'],
  ko:['속도 측정','코딩 모델 테스트','프로젝트 데이터 없이 영어 예제 4개를 테스트합니다. 최대 4분 소요됩니다.','도구','편집','논리']
}

function localName(model) {
  if (model.provider==='remote') return ''
  return model.model || (model.provider==='llama' && model.gguf?.split(/[\\/]/).pop())
}

const testPrimary={
  ru:'Проверить основную модель',en:'Test primary model',uk:'Перевірити основну модель',
  be:'Праверыць асноўную мадэль',kk:'Негізгі модельді тексеру',de:'Hauptmodell testen',
  es:'Probar el modelo principal',fr:'Tester le modèle principal',it:'Prova il modello principale',
  pl:'Sprawdź główny model',pt:'Testar o modelo principal',tr:'Ana modeli test et',
  ar:'اختبار النموذج الأساسي',hi:'मुख्य मॉडल जाँचें',zh:'测试主模型',ja:'メインモデルをテスト',ko:'기본 모델 테스트'
}

function speedText(result) {
  const speed=result.tokensPerSecond===null
    ? result.charsPerSecond.toFixed(1)+' '+t('симв./с с учётом загрузки')
    : result.tokensPerSecond.toFixed(1)+' '+t('токенов/с')
  return [result.model,t('До первого текста')+' '+(result.firstMs/1000).toFixed(2)+' '+t('с'),
    speed,t('Прирост занятой RAM системы')+' '+Math.round(result.peakBytes/1048576)+' MiB'].join(' · ')
}

function qualityText(result) {
  const [,,,tool,patch,logic]=labels[locale()]
  const names={tool,patch,logic,json:'JSON'}
  const seconds=new Intl.NumberFormat(locale(),{style:'unit',unit:'second',maximumFractionDigits:2})
  const title=t(result.role==='code'?'Программирование':'Основная модель')+' · '+result.model
  const score=result.stopped?t('Выполнено')+' '+result.checks.length+'/'+result.total:result.passed+'/'+result.total
  return [[title,score,seconds.format(result.elapsedMs/1000)].join(' · '),
    ...result.checks.map(item=>(item.ok?'✓ ':'✗ ')+names[item.id]+' · '+seconds.format(item.elapsedMs/1000)),
    result.stopped && t(result.stopped==='timeout'?'Время истекло':'Автоматическая проверка прервана')
  ].filter(Boolean).join('\n')
}

export function addBenchmark(body,model,routing) {
  body.querySelector('[data-benchmarks]')?.remove()
  const [speed,quality,hint]=labels[locale()]
  const primary=localName(model)
  const coder=localName((routing?.enabled && routing.code) || model)
  if (!primary && !coder) return
  const section=document.createElement('section')
  section.dataset.benchmarks=''
  const row=document.createElement('div')
  row.className='line wrap'
  section.append(row)
  body.append(section)
  function add(label,description,payload,format) {
    const button=document.createElement('button')
    button.type='button'
    button.className='secondary'
    button.textContent=label
    row.append(button)
    const output=document.createElement('p')
    output.className='hint'
    output.setAttribute('role','status')
    output.textContent=description
    section.append(output)
    let active
    button.onclick=async()=>{
      if (active) return active.abort()
      const controller=active=new AbortController()
      const cancel=()=>controller.abort()
      panel.addEventListener('close',cancel,{once:true})
      const observer=new MutationObserver(()=>{if (!section.isConnected) cancel()})
      observer.observe(panel,{childList:true,subtree:true})
      for (const other of row.children) other.disabled=other!==button
      button.textContent=t('Отмена')
      output.textContent=t('Идёт проверка…')
      try {
        const result=await (await post('/benchmark',payload,controller.signal)).json()
        controller.signal.throwIfAborted()
        output.textContent=format(result)
      } catch (error) {
        output.textContent=controller.signal.aborted?t('Остановлено'):t(error.message)
      } finally {
        observer.disconnect()
        panel.removeEventListener('close',cancel)
        active=null
        button.textContent=label
        for (const other of row.children) other.disabled=false
      }
    }
  }
  if (primary) add(speed,t('Основная модель')+' · '+primary,{},speedText)
  if (coder) add(quality,t('Программирование')+' · '+coder+'\n'+hint,{kind:'quality'},qualityText)
  if (primary && routing?.enabled && routing.code &&
      (primary!==coder || model.provider!==routing.code.provider || model.gguf!==routing.code.gguf || model.url!==routing.code.url)) {
    add(testPrimary[locale()]||testPrimary.en,t('Основная модель')+' · '+primary+(!coder?'\n'+hint:''),{kind:'quality-primary'},qualityText)
  }
}
