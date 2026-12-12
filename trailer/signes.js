// Dessins originaux des verbes du film. Leurs articulations suivent les actions
// du produit, y compris lors de la lecture image par image dans Hyperframes.
function animerSignes({tl, entre, el, reduit}) {
  const motifs = [
    ['#local','serrure',7.9,`
      <path class="anse" d="M31 49V32a19 19 0 0 1 38 0v17"/>
      <rect x="17" y="41" width="66" height="48" rx="14" fill="url(#serrure-plein)" stroke="none"/>
      <path d="M50 61v9" stroke="#092921" stroke-width="8"/>`],
    ['#copier','double',12.23,`
      <rect class="feuillet" x="11" y="10" width="53" height="62" rx="12" opacity=".66"/>
      <rect x="34" y="31" width="55" height="60" rx="13" fill="url(#double-plein)" stroke="none"/>
      <path class="valide" pathLength="1" d="m47 61 10 10 20-23" stroke="#0a372f" stroke-width="6.8"/>`],
    ['#bilan','coeur',15.4,`
      <path stroke="none" fill="url(#coeur-plein)" d="M50 90C43 90 6 59 6 36 6 10 35 3 50 22 65 3 94 10 94 36 94 59 57 90 50 90Z"/>
      <path id="pouls" pathLength="1" d="M18 45h16l8-15 12 33 8-18h20" stroke="#ebfff7" stroke-width="5"/>`],
    ['#creation h2','secret-fort',19.54,`
      <g class="rayons" stroke-width="14"><path d="M50 13V87M18 31.5l64 37M18 68.5l64-37"/></g>`],
    ['#accroche','saisie',24.02,`
      <rect x="6" y="30" width="88" height="49" rx="13" stroke-width="5.6" fill="url(#saisie-plein)" stroke="none"/>
      <g stroke="none" fill="#edfff8"><circle cx="23" cy="55" r="5"/><circle cx="40" cy="55" r="5"/><circle cx="57" cy="55" r="5"/></g>
      <path class="curseur" d="M76 43V66" stroke="#eafff6" stroke-width="4"/>`],
    ['#envoi','maillons',29.92,`
      <path class="bas" d="M57 63 42 78A17 17 0 0 1 18 54L33 39"/>
      <path class="haut" d="M43 37 58 22A17 17 0 0 1 82 46L67 61"/>
      <path class="joint" d="M35 65 65 35"/>`],
    ['#lecture','minuteur',32.61,`
      <path d="M31 15H69M31 85H69M35 15V28C35 39 46 41 50 50 54 59 65 61 65 72V85 M65 15V28C65 39 54 41 50 50 46 59 35 61 35 72V85" stroke-width="8"/>
      <path class="sable" d="M41 78 50 65 59 78Z" fill="#9df7d4" stroke-width="2"/>`],
  ]
  for (const [select,id,t,art] of motifs) {
    const jour=['coeur','saisie'].includes(id)
    const couleur=jour?['#46c894','#148168','#033529']:['#f1fff8','#93f7d1','#35c3a6']
    const nuances=couleur.map((c,j)=>'<stop offset="'+[0,.49,1][j]+'" stop-color="'+c+'"/>').join('')
    const code=`<svg class="signe-anime" id="${id}" aria-hidden="true" viewBox="0 0 100 100" width="100" height="100">
      <defs><linearGradient id="${id}-plein" x1=".12" x2=".58" y1="0" y2="1">${nuances}</linearGradient>
      <linearGradient id="${id}-ligne" x1="13" x2="53" y1="8" y2="91" gradientUnits="userSpaceOnUse">${nuances}</linearGradient></defs>
      <g fill="none" stroke="url(#${id}-ligne)" stroke-width="10" stroke-linecap="round" stroke-linejoin="round">${art}</g>
    </svg>`
    el(select).insertAdjacentHTML('afterbegin',code)
    entre('#'+id,t,.73,{scale:.53,rotationY:64,y:32})
  }
  function tracer(cible,t,duree) {
    tl.fromTo(cible,{strokeDasharray:1,strokeDashoffset:1},{strokeDashoffset:0,duration:reduit?.01:duree,ease:'power2.inOut'},t)
  }
  tracer('.valide',13.49,.33)
  tracer('#pouls',15.65,.63)
  if (reduit) return
  const glissement=(cible,x,y,t)=>tl.fromTo(cible,{x,y},{x:0,y:0,duration:.53,ease:'power3.inOut'},t)
  glissement('.anse',0,-11,8.11)
  glissement('.feuillet',24,21,12.41)
  glissement('.bas',-16,16,30.05)
  glissement('.haut',16,-16,30.05)
  entre('.joint',30.35,.35,{scale:.3})
  tl.to('.bas',{x:-25,y:25,opacity:0,duration:.29,ease:'power2.in'},32.32)
  tl.to('.haut',{x:25,y:-25,opacity:0,duration:.29,ease:'power2.in'},32.32)
  for(const [select,t] of [['#serrure',8.49],['#double',13.47],['#coeur',15.99],['#coeur',17.42],['#saisie',26.67]]) {
    tl.to(select,{scale:.9,duration:.105,ease:'power2.in',transformOrigin:'50% 50%'},t-.1)
      .to(select,{scale:1.04,duration:.14,ease:'power2.out'},t)
      .to(select,{scale:1,duration:.22,ease:'sine.inOut'},t+.14)
  }
  tl.to('#minuteur',{rotation:180,duration:.72,ease:'power3.inOut'},33.09)
  tl.to('.sable',{y:-43,rotation:180,transformOrigin:'50% 50%',duration:.62,ease:'power3.inOut'},33.64)
  for(const t of [19.64,20.86,21.92,23.21]) tl.to('.rayons',{rotation:'+=120',transformOrigin:'50% 50%',duration:.69,ease:'power3.inOut'},t)
  entre('#saisie circle',24.36,.27,{scale:.16},.085)
  tl.to('.curseur',{opacity:.05,duration:.38,ease:'sine.inOut',yoyo:true,repeat:11},24.59)
  // Les reflets traversent les mots importants une fois par plan.
  for(const [cible,t] of [['#solution',3.65],['#local',8.36],['#copier',12.63],['#faible',15.87],['#reutilise',17.56],['#creation',20.14],['#accroche',24.76],['#envoi',30.21],['#lecture',32.99],['#compte',38.36],['#reseau',40.02],['#signature',43.66]]) {
    tl.fromTo(cible+' em',{backgroundPosition:'100% 50%'},{backgroundPosition:'0% 50%',duration:1.41,ease:'sine.inOut'},t)
  }
  tl.fromTo('#liseret',{y:594,scale:.82,rotationX:17,rotationZ:-3,opacity:0},
    {y:0,scale:.977,rotationX:0,rotationZ:0,opacity:1,duration:1.03,ease:'power4.out'},7.99)
    .to('#liseret',{scale:1.018,duration:2.51,ease:'sine.inOut'},9.02)
    .to('#liseret',{opacity:0,duration:.2,ease:'sine.out'},11.31)
  tl.fromTo('#scanner',{xPercent:-110,opacity:0},{xPercent:110,opacity:.85,duration:1.34,ease:'power2.inOut'},12.01)
  tl.to('#scanner',{opacity:0,duration:.2},13.17)
  tl.fromTo('#studio',{x:0},{x:-42,duration:4.15,ease:'sine.inOut'},.23)
  tl.to('#studio',{x:0,duration:1.3},8.2)
  tl.fromTo('#marque img',{filter:'drop-shadow(0 26px 26px #073a2944)'},{filter:'drop-shadow(0 16px 14px #073a2926)',duration:1.35},43.15)
}
