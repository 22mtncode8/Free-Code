// Original editable SVG illustrations. Each document includes only its motif.
const repeat=(n,draw)=>Array.from({length:n},(_,i)=>draw(i)).join('')
const spin=(n,shape)=>repeat(n,i=>'<g transform="rotate('+(i*360/n)+')">'+shape+'</g>')
const use=(id,x,y,rotation=0,scale=1)=>'<use href="#'+id+'" transform="translate('+x+' '+y+') rotate('+rotation+') scale('+scale+')"/>'

const flower='<g id="bloom">'+spin(8,'<ellipse cy="-15" rx="8" ry="15" fill="var(--sun)"/>')+
  '<circle r="8" fill="var(--ink)"/></g>'
const leaf='<path id="leaf" d="M0 0Q-39-29-12-72Q24-37 0 0" fill="var(--leaf)" stroke="var(--ink)" stroke-width="2"/>'+
  '<g id="herb" stroke="var(--ink)" stroke-linejoin="round"><path fill="var(--leaf)" d="M-1 0Q-28-3-18-14Q-14-17-8-12C-18-37 14-35 7-11C22-20 27-1-1 0Z"/><path d="M0 6L0-17M-9-9L0-3 9-9" fill="none"/></g>'
const lime='<g id="lime" stroke="var(--ink)" stroke-width="2"><circle r="41" fill="var(--leaf)"/><circle r="35" fill="var(--paper)"/>'+
  spin(8,'<path fill="var(--citrus)" stroke-width="1.25" d="M0 -4L-10-28Q0-33 10-28Z"/><path d="M-3-14L-5-23" stroke="var(--paper)"/>')+'</g>'

function taco() {
  const shape=`<g id="tortilla" stroke="var(--ink)" stroke-linejoin="round" stroke-width="3">
    <path d="M-124 15C-121-73-53-88 15-75S126-39 120 31Q-6 79-124 15Z" fill="var(--sun)"/>
    <path d="M-123-4Q-128-22-112-24Q-118-43-91-37Q-89-62-61-46Q-30-63-14-47Q-1-65 21-45Q46-59 56-41Q88-53 93-31Q117-35 121-12L113 18H-116Z" fill="var(--leaf)"/>
    <path d="M-112-1Q-93-38-73-27Q-49-62-20-32Q8-60 26-31Q57-41 72-21Q107-35 112 6Q-3 49-112-1" fill="var(--rust)"/>
    <g fill="var(--red)" stroke-width="2">${repeat(7,i=>'<rect x="'+(i*32-101)+'" y="'+(-33-(i%3)*5)+'" width="22" height="17" rx="5" transform="rotate('+(i%2?7:-6)+')"/>')}</g>
    <path d="M-117-13C-91 15-80-60-52-23S-23-64 4-23S42-57 71-18Q90 2 103-15" stroke-width="7" stroke="var(--paper)" fill="none"/>
    ${use('herb',-76,-32,-36,.92)}${use('herb',-20,-41,18,1.05)}${use('herb',50,-29,42,1.12)}${use('herb',97,-20,-14,.85)}
    <path d="M-126-7Q-115-16-95-7Q-46-17 1-10Q57-21 101-3Q118-11 125 4C119 60 49 83-16 72Q-115 67-126-7Z" fill="var(--sun)"/>
    <path d="M-117 4Q-86 2-55 0T10 1T94 4L114 7M-99 31Q-48 83 63 55" stroke-width="2" fill="none"/>
    <g fill="var(--rust)" stroke="none">${repeat(27,i=>'<ellipse cx="'+((i*37)%175-88)+'" cy="'+(10+(i*19)%35)+'" rx="'+(i%3+1.5)+'" ry="1.7"/>')}</g>
  </g>`
  return {defs:lime+shape,body:use('tortilla',-68,-60,-34,.97)+use('tortilla',75,41,-38,1.03)+
    use('lime',-101,108,10,.88)+use('lime',-36,150,4,.72)+use('lime',82,-123,-22,.91)+
    use('herb',-138,71,97,1.2)+use('herb',135,-67,22,1.25)}
}

function coffee() {
  return {defs:'',body:`<g transform="rotate(-22)" stroke="var(--ink)" stroke-width="5">
    <path fill="var(--paper)" fill-rule="evenodd" d="M105-29H160Q213 0 160 31H105V-29ZM120-14V14H154Q174 0 154-14Z"/>
    <circle r="133" cx="-7" cy="12" fill="var(--ink)"/><circle r="132" fill="var(--paper)"/>
    <circle r="115" fill="var(--rust)"/><circle r="104" fill="#723920" stroke="var(--sun)"/>
    <g fill="var(--paper)" stroke="none" transform="rotate(58)">
    ${repeat(6,i=>'<g transform="translate(0 '+(i*21-44)+') scale('+(1-i*.1)+')"><path d="M0 15C-107 11-95-50-64-21Q-38 0 0 9Q38 0 64-21C95-50 107 11 0 15"/></g>')}
    <path d="M0-41C-72-75 0-98 0-65C0-98 72-75 0-41L4 94H-4Z"/></g></g>`}
}

function pizza() {
  return {defs:'<g id="pepperoni"><circle r="27" fill="var(--red)" stroke="var(--ink)" stroke-width="2"/>'+
    spin(6,'<ellipse cy="-15" rx="1.5" ry="3" fill="var(--sun)"/>')+'</g>',body:
    '<circle r="172" fill="var(--sun)" stroke="var(--ink)" stroke-width="4"/><circle r="154" fill="var(--red)" stroke="var(--ink)" stroke-width="2"/>'+
    spin(9,'<ellipse cy="-94" rx="50" ry="52" fill="#ffe4a0"/>')+'<circle r="75" fill="#ffe4a0"/>'+
    spin(6,use('pepperoni',20,-112)+use('herb',-22,-81,-44,1.4)+'<path d="M0 0L-82-150" stroke="var(--ink)" stroke-width="2"/>')+
    use('pepperoni',-12,-39)+use('pepperoni',19,35)}
}

function table() {
  return {defs:'',body:`<g transform="translate(0 10)" stroke="var(--ink)" stroke-width="5" stroke-linecap="round">
    <path d="M-139 48C-139-100 139-100 139 48Z" fill="var(--sun)"/>
    <path d="M-104 23Q-86-27-36-35" stroke="var(--paper)" stroke-width="13" fill="none"/>
    <path d="M-159 48H159L126 79H-126Z" fill="var(--red)"/><circle cy="-79" r="13" fill="var(--red)"/>
    <path d="M-105-98L-77-77M-67-104L-61-118M83-118L65-88M105-77L125-92"/></g>`}
}

function poster(kind) {
  const arches=repeat(8,i=>'<path transform="translate('+(i*20)+' '+(i*14)+')" d="M55 445V260a168 168 0 0 1 336 0v185" fill="none" stroke="var(--ink)" stroke-width="11"/>')
  const orbit=repeat(16,i=>'<ellipse rx="213" ry="80" transform="rotate('+(i*11.25)+')" fill="none" stroke="var(--ink)" stroke-width="4"/>')
  return `<rect x="34" y="24" width="572" height="472" rx="4" fill="var(--sun)"/><circle cx="458" cy="146" r="91" fill="var(--red)"/>
    ${kind==='portfolio'?'<g transform="translate(320 260)">'+orbit+'<circle r="53" fill="var(--red)"/></g>':
    '<clipPath id="frame"><rect x="34" y="24" width="572" height="472"/></clipPath><g clip-path="url(#frame)">'+arches+'</g>'}
    <path d="M447 385H584L521 279Z" fill="var(--paper)" stroke="var(--ink)" stroke-width="4"/>`
}

export function illustration(motif) {
  const dish={taco,coffee,pizza,table}[motif]?.()
  const rim=spin(24,'<path d="M-16-193L0-204 16-193 0-182Z" fill="var(--red)"/><circle cy="-193" r="4" fill="var(--paper)"/>')
  const print=dish?`<defs>${leaf}${flower}${dish.defs}</defs>
    <g transform="translate(321 254)">
    ${spin(12,'<path d="M-3-229L-7-249 0-256 7-249 3-229Z" fill="var(--red)"/>')}
    ${use('leaf',-184,94,-57,1.56)}${use('leaf',-185,134,-87,1.25)}
    ${use('leaf',171,-133,41,1.25)}${use('leaf',182,-114,79,1.6)}
    <circle cx="10" cy="12" r="219" fill="var(--ink)"/>
    <circle r="218" fill="var(--paper)" stroke="var(--ink)" stroke-width="5"/>
    <circle r="209" fill="none" stroke="var(--ink)" stroke-width="2"/>${rim}
    <circle r="177" fill="none" stroke="var(--ink)" stroke-width="2"/>${dish.body}
    ${use('bloom',-216,-152,10,1.1)}${use('bloom',229,135,10,1.1)}
    ${use('bloom',-236,-90,10,.52)}${use('bloom',207,188,10,.56)}
    </g>`:poster(motif)
  return '<svg viewBox="0 0 640 520" aria-hidden="true" focusable="false">'+print+'</svg>'
}
