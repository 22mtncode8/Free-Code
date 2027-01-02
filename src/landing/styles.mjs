// All colors and fonts are local. Long project and menu names may wrap.
export const styles=`
:root{--ink:#172e24;--paper:#f9f4e3;--red:#ad3118;--rust:#b75127;--sun:#ffbf40;--leaf:#76a74d;--citrus:#c4d743;--line:color-mix(in srgb,var(--ink) 24%,transparent)}
*{box-sizing:border-box}
html{scroll-behavior:smooth;scroll-padding-top:18px}
body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
body.coffee{--ink:#3b201b;--red:#8e3617;--paper:#f9efdf;--sun:#efa764;--leaf:#9faa92}
body.pizza{--ink:#172d20;--red:#ad2c20;--sun:#edaf57;--paper:#fff5da}
body.table{--ink:#172845;--red:#9f3928;--sun:#eec46f;--paper:#faf5eb}
body.studio{--ink:#192733;--red:#9c321d;--paper:#f5f2ec;--sun:#fab08f}
body.portfolio{--ink:#1d2242;--red:#3537bc;--paper:#f4f4f0;--sun:#cdcfed}
a{color:inherit;text-decoration:none}
button{color:inherit;font:inherit;cursor:pointer;background:transparent;border:0;padding:0}
button,a,summary{touch-action:manipulation}
button:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid var(--ink);outline-offset:5px}
.wrap{width:min(90%,1280px);margin-inline:auto}
header,footer,.row,.title,.tools,.pick{display:flex;align-items:center;justify-content:space-between;gap:16px}
header{padding-block:22px;border-bottom:1px solid var(--ink)}
.has-items header{position:sticky;top:0;z-index:2;background:var(--paper)}
html:has(.has-items){scroll-padding-top:110px}
.has-items .logo{max-height:2.1em;overflow:hidden}
.logo{display:flex;align-items:center;gap:10px;font-size:21px;line-height:1.04;font-weight:800;letter-spacing:-.055em;max-width:60%}
.logo svg{flex:none;color:var(--red)}
nav{display:flex;align-items:center;gap:40px;font-size:15px;font-weight:650}
nav a:hover,footer a:hover{text-decoration:underline;text-underline-offset:5px}
.chip,.cta,.pick button,.close{display:inline-flex;align-items:center;justify-content:center;gap:12px;min-height:44px;font-weight:650;border-radius:32px;border:1.5px solid var(--ink);padding:10px 20px;line-height:1.2}
.chip{font-size:15px}
.chip b{padding:3px 7px;min-width:24px;color:var(--paper);background:var(--ink);border-radius:100px;font-variant-numeric:tabular-nums}
.chip:hover,.chip[aria-pressed=true],.close:hover,.pick button:hover{background:var(--ink);color:var(--paper)}
.chip:hover b{background:var(--paper);color:var(--ink)}
.hero{display:grid;grid-template-columns:46% 54%;align-items:center;padding:clamp(35px,4vw,70px) 0}
.hero>*{min-width:0}
.kicker,.num{text-transform:uppercase;letter-spacing:.13em;font-weight:750;font-size:12px;color:var(--red)}
.kicker{display:flex;align-items:center;gap:12px;margin:0}
.kicker:before{content:"";height:2px;flex:none;width:40px;background:currentColor}
h1,h2,h3,p{margin:0}
h1,h2{font-family:Georgia,'Times New Roman',serif;letter-spacing:-.068em;text-wrap:balance;font-weight:700}
h1{font-size:clamp(62px,10.6vw,153px);line-height:.83;margin:.2em 0;max-width:100%}
h1.long{font-size:clamp(44px,6.1vw,88px);line-height:.96}
h1 span{display:block;color:var(--red);font-weight:normal;font-style:italic;letter-spacing:-.055em}
.studio h1,.portfolio h1,.studio h2,.portfolio h2{font-family:Arial,sans-serif;font-weight:800;line-height:.91}
.studio h1 span,.portfolio h1 span{font-weight:inherit;font-style:normal}
.intro{font-size:clamp(17px,1.42vw,21px);line-height:1.5;max-width:39ch;text-wrap:pretty}
.cta{margin-top:30px;background:var(--red);border-color:var(--red);color:var(--paper);gap:30px;padding:17px 26px;transition:transform .18s ease}
.cta:hover{transform:translateY(-3px)}
.art svg{display:block;width:100%;height:auto}
.title{padding-top:38px;flex-wrap:wrap}
h2{font-size:clamp(46px,6vw,88px);line-height:1.05}
#collection{border-top:3px solid var(--ink);padding-bottom:68px}
.tools{flex-wrap:wrap;justify-content:flex-start;gap:8px}
.list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 6%;margin-top:34px}
.entry{border-top:1px solid var(--line);padding:24px 0 30px}
[hidden]{display:none!important}
.entry h3{margin:8px 0;font-size:clamp(24px,2.4vw,33px);letter-spacing:-.035em;line-height:1.16;font-weight:700}
.entry p{max-width:50ch}
.entry .row{align-items:baseline}
.price{font-weight:750;white-space:nowrap;font-variant-numeric:tabular-nums}
.pick{justify-content:flex-start;font-size:14px;gap:12px;margin-top:18px}
.pick button,.close{border-radius:100%;padding:0;width:44px;height:44px;font-size:22px;flex:none}
.pick button:disabled{opacity:.42;cursor:default;background:none;color:var(--ink)}
.pick span{font-weight:700;font-size:18px;min-width:1.3em;text-align:center}
dialog{background:var(--paper);color:var(--ink);width:min(92%,560px);max-height:85dvh;border:1.5px solid var(--ink);border-radius:18px;padding:clamp(18px,4vw,38px)}
dialog::backdrop{background:#0b1412a6}
dialog h2{font-size:clamp(34px,5vw,50px)}
dialog p{margin:18px 0}
dialog .line{padding-block:14px;border-bottom:1px solid var(--line)}
dialog .pick{margin-top:6px}
.total{padding-top:22px;font-size:20px;font-weight:750}
footer{padding:28px 0;border-top:1px solid var(--ink);font-weight:650;font-size:15px}
footer a{flex-shrink:0}
@media (max-width:800px){
 .hero{grid-template-columns:1fr;padding:40px 0 22px}
 h1{font-size:clamp(58px,15vw,108px);line-height:.89}
 h1.long{font-size:clamp(42px,10vw,76px)}
 h1 span{display:inline}
 .intro{max-width:48ch}
 .art{width:min(106%,540px);margin:18px auto 0;justify-self:center}
 .list{grid-template-columns:1fr;margin-top:22px}
 .title{padding-top:28px;gap:22px}
 header{gap:10px;padding-block:16px}
 .logo{font-size:18px;gap:6px}
 nav{gap:14px}.selection-link{display:none}
 .chip{font-size:14px;padding:9px 14px;gap:8px}
 .cta{font-size:16px;margin-top:22px;padding:14px 22px}
 .kicker{font-size:11px}
}
@media (max-width:400px){
 .wrap{width:89%}
 .logo svg{width:25px}
 .chip{font-size:13px;padding:8px 11px;gap:6px}
 .art{width:100%}
 .row{gap:10px}
 .entry h3{font-size:22px}
 .price{font-size:16px}
}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}.cta{transition:none}.cta:hover{transform:none}}
`
