export const designExamples={
  lucide:'Найди в Lucide иконку для мастерской и добавь SVG с подписью «Ремонт».',
  reactbits:'Найди в React Bits GradientText и собери пример в проекте.',
  awesome:'Сравни принципы оформления Apple и Tesla. Предложи свою композицию для мастерской.',
  motion:'Собери пример кнопки Motion с реакцией на наведение и нажатие.',
  shadcn:'Добавь редактируемую карточку shadcn/ui с примером.',
  radix:'Добавь доступные вкладки Radix и проверь переключение клавишами.'
}
const names=['Lucide','React Bits','Awesome Design MD','Motion','shadcn/ui','Radix Primitives']
const queries=['coffee','GradientText','Apple','gesture','card','tabs']
const labels={
  ru:'Найти|Добавить в проект|Откатить|Библиотека|Иконки SVG с подписями|Эффекты React для сайтов|Принципы оформления и палитры|Жесты и переходы|Редактируемые компоненты|Доступные элементы управления',
  en:'Search|Add to project|Roll back|Library|Accessible SVG icons|React effects for websites|Design principles and palettes|Gestures and transitions|Editable UI components|Accessible controls',
  uk:'Знайти|Додати до проєкту|Відкотити|Бібліотека|Піктограми SVG з підписами|Ефекти React для сайтів|Принципи дизайну й палітри|Жести та переходи|Редаговані компоненти|Доступні елементи керування',
  be:'Знайсці|Дадаць у праект|Адкаціць|Бібліятэка|Значкі SVG з подпісамі|Эфекты React для сайтаў|Прынцыпы дызайну і палітры|Жэсты і пераходы|Рэдагуемыя кампаненты|Даступныя элементы кіравання',
  kk:'Іздеу|Жобаға қосу|Кері қайтару|Кітапхана|Жазуы бар SVG белгішелері|Сайтқа арналған React әсерлері|Дизайн қағидалары мен түстер|Қимылдар мен ауысулар|Өңделетін компоненттер|Қолжетімді басқару элементтері',
  de:'Suchen|Zum Projekt hinzufügen|Rückgängig|Bibliothek|Beschriftete SVG-Symbole|React-Effekte für Websites|Designprinzipien und Farbpaletten|Gesten und Übergänge|Editierbare UI-Komponenten|Barrierefreie Steuerelemente',
  es:'Buscar|Añadir al proyecto|Deshacer|Biblioteca|Iconos SVG accesibles|Efectos de React para sitios web|Principios de diseño y paletas|Gestos y transiciones|Componentes editables|Controles accesibles',
  fr:'Rechercher|Ajouter au projet|Annuler l’ajout|Bibliothèque|Icônes SVG accessibles|Effets React pour les sites|Principes graphiques et palettes|Gestes et transitions|Composants modifiables|Commandes accessibles',
  it:'Cerca|Aggiungi al progetto|Annulla aggiunta|Raccolta|Icone SVG accessibili|Effetti React per siti|Principi di design e palette|Gesti e transizioni|Componenti modificabili|Controlli accessibili',
  pl:'Szukaj|Dodaj do projektu|Cofnij|Biblioteka|Dostępne ikony SVG|Efekty React dla witryn|Zasady projektowania i palety|Gesty i przejścia|Edytowalne komponenty|Dostępne kontrolki',
  pt:'Pesquisar|Adicionar ao projeto|Desfazer|Biblioteca|Ícones SVG acessíveis|Efeitos React para sites|Princípios de design e paletas|Gestos e transições|Componentes editáveis|Controles acessíveis',
  tr:'Ara|Projeye ekle|Geri al|Kitaplık|Erişilebilir SVG simgeleri|Siteler için React efektleri|Tasarım ilkeleri ve paletler|Hareketler ve geçişler|Düzenlenebilir bileşenler|Erişilebilir kontroller',
  ar:'بحث|إضافة إلى المشروع|تراجع|المكتبة|أيقونات SVG مع تسميات|تأثيرات React للمواقع|مبادئ التصميم والألوان|الإيماءات والانتقالات|مكونات قابلة للتعديل|عناصر تحكم ميسّرة',
  hi:'खोजें|प्रोजेक्ट में जोड़ें|वापस लें|लाइब्रेरी|लेबल वाले SVG आइकन|वेबसाइट के लिए React प्रभाव|डिज़ाइन सिद्धांत और रंग|जेस्चर और ट्रांज़िशन|संपादन योग्य घटक|सुलभ नियंत्रण',
  zh:'搜索|添加到项目|撤销|资源库|带标签的 SVG 图标|网站 React 特效|设计原则和配色|手势和过渡|可编辑的组件|无障碍控件',
  ja:'検索|プロジェクトに追加|元に戻す|ライブラリ|説明付き SVG アイコン|サイト向け React エフェクト|デザイン原則と配色|ジェスチャーと遷移|編集可能なコンポーネント|アクセシブルな操作部品',
  ko:'검색|프로젝트에 추가|실행 취소|라이브러리|레이블이 있는 SVG 아이콘|웹용 React 효과|디자인 원칙과 색상|제스처와 전환|편집 가능한 구성 요소|접근 가능한 컨트롤'
}
export const designLabels=lang=>(labels[lang]||labels.en).split('|')
export function addDesignLanguages(locales) {
  for (const [lang,rows] of Object.entries(locales)) {
    const [search,add,undo,,...about]=designLabels(lang)
    Object.keys(designExamples).forEach((id,index)=>{
      rows[id]=names[index]
      rows[id+'.about']=about[index]
      rows[id+'.example']=[search,names[index],queries[index]].join(' ')
      rows[id+'.search']=search+' · '+names[index]
      rows[id+'.add']=add+' · '+names[index]
      rows[id+'.undo']=undo+' · '+names[index]
      rows[id+'.search.query']=search
      rows[id+'.add.item']=rows[id+'.undo.item']=queries[index]
    })
  }
}
