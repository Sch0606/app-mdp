(() => {
  const reduit = matchMedia('(prefers-reduced-motion: reduce)').matches
  const el = s => document.querySelector(s)
  const dessiner = animerClavier(el('#touches'), reduit)
  const tl = gsap.timeline({ paused: true, defaults: { ease: 'power3.out' } })
  const lumiere = animerVerre(el('#ondes'), reduit)

  // Les caractères apparaissent au rythme des trois préréglages de Clave.
  // Les chaînes illustratives sont écrites pour le film et ne servent à aucun compte.
  const alphabet = 'H4!pZ92kN+Bw%qR6Xa37@vyMSK$J8?fT'
  const lettres = Array.from({length:32}, () => el('#chaine').appendChild(document.createElement('span')))
  function caracteres(t) {
    if(t<19.25 || t>24.35) return
    const n=t<20.98?12:t<22.02?20:32
    const depart=n===12?19.87:n===20?20.98:22.02
    const facteur=n===12?1:n===20?.84:.64
    const precedent=n===12?1:n===20?1:.84
    const delta=Math.min(1,Math.max(0,(t-depart)/.32))
    const ancienNombre=n===32?20:12
    const visible=reduit?n:ancienNombre+(n-ancienNombre)*(1-(1-delta)**2)
    const echelle= reduit?facteur:facteur+(precedent-facteur)*(1-delta)**3
    el('#chaine').style.transform='scale('+(echelle*.95)+')'
    lettres.forEach((lettre,i) => {
      lettre.style.display=i<n?'inline-block':'none'
      if (i>=n) return
      const u=t-depart-i*.42/n
      const actif=reduit || u>.165
      const masque=t-23.29-i*.012
      const offset=actif?0:Math.floor(u*23)
      const index=(i+n*7+offset*11+512)%alphabet.length
      const caractere=masque>0?'•':alphabet[index]
      lettre.style.fontSize= /[@WM%]/.test(caractere)?'.79em':'1em'
      const x=(i-(visible-1)/2)*82
      const y=actif?0:Math.max(0,.165-u)*75
      lettre.textContent=caractere
      lettre.className=/[a-zA-Z]/.test(caractere)?'':'signe'
      lettre.style.opacity=(reduit||n>12||u>0)?Math.max(0,Math.min(1,visible-i)):0
      lettre.style.transform='translate('+x+'px,'+y+'px)'
    })
  }
  const transfert = animationLien(el('#transfert'), reduit)
  const time = {
    get seconde() { return 0 },
    set seconde(t) { dessiner(t); lumiere(t); caracteres(t); transfert(t) }
  }
  tl.to(time,{ seconde:46, duration:46, ease:'none' },0)
  function entre(cible, debut, duree, props={}, decalage=0) {
    tl.fromTo(cible, reduit?{opacity:0}:{opacity:0,...props},
      {opacity:1, ...(!reduit && Object.fromEntries(Object.keys(props).map(k=>[k,k==='scale'?1:0]))),
        ease:'power4.out', duration:reduit?.14:duree, stagger:reduit?0:decalage},debut)
  }
  function titre(s,debut,decalage=.075) {
    entre(s+' .ligne > *',debut,.81,{yPercent:107,rotationX:-19},decalage)
  }
  function sortie(s,debut,duree=.29) {
    tl.to(s,{opacity:0, y:reduit?0:-26, ease:'power2.in',duration:duree},debut)
  }
  function montre(s,debut,fin) {
    tl.set(s,{visibility:'visible'},debut)
    if(fin<46) tl.set(s,{visibility:'hidden'},fin)
  }

  // De la multitude à une seule touche.
  montre('#question',0,3.37)
  titre('#question',1.22)
  sortie('#question',2.92,.31)
  montre('#solution',3.09,6.12)
  titre('#solution',3.56)
  sortie('#solution',5.38)
  if(!reduit) {
    tl.fromTo('#nuit',{clipPath:'circle(0px at 50% 40%)'},{clipPath:'circle(1320px at 50% 40%)',duration:.77,ease:'power3.inOut'},5.4)
    tl.to('#studio',{scale:1.13,duration:5.7,ease:'sine.inOut'},0)
    tl.to('#nuit',{clipPath:'circle(0px at 24% 50%)',ease:'power3.inOut',duration:.78},23.61)
  } else {
    tl.set('#nuit',{opacity:0},0).set('#nuit',{opacity:1},5.86).set('#nuit',{opacity:0},23.94)
  }

  // La caméra s’approche de la ligne du mot de passe sans changer de capture.
  montre('#produit',7.67,15.69)
  titre('#local',7.94)
  const pleineVue='inset(0px 0px 0px 0px round 28px)'
  const ligne='inset(267px 63px 471px 854px round 14px)'
  tl.fromTo('#fenetre',reduit?{opacity:0}:{y:594,scale:.82,rotationX:17,rotationZ:-3,opacity:0},
    {y:0,scale:.977,rotationX:0,rotationZ:0,opacity:1,clipPath:pleineVue,duration:reduit?.16:1.03,ease:'power4.out'},7.99)
  if(!reduit) tl.to('#fenetre',{scale:1.018,duration:2.51,ease:'sine.inOut'},9.02)
  sortie('#local',11.36)
  tl.to('#fenetre',{scale:2.48,x:-981,y:181,clipPath:ligne,duration:reduit?.001:1.12,ease:'power3.inOut'},reduit?12:11.43)
  titre('#copier',12.27)
  tl.fromTo('#souris',{x:reduit?1623:1172,y:reduit?553:751,opacity:0},{x:1623,y:553,opacity:1,duration:reduit?.15:.85,ease:'power2.inOut'},12.65)
  tl.fromTo('#survol',{opacity:0},{opacity:1,duration:.12},13.32)
  tl.to('#souris',{scale:.8,duration:.1,ease:'power2.in'},13.41)
    .to('#souris',{scale:1,duration:.16},13.51)
    .to('#souris',{x:reduit?1623:1718,y:reduit?553:703,opacity:0,duration:.39,ease:'power2.inOut'},13.7)
  tl.fromTo('#validation',{opacity:0},{opacity:1,duration:.08},13.51)
  tl.fromTo('#onde-clic',{opacity:0,scale:.5},{opacity:reduit?0:1,scale:.7,duration:.07},13.47)
    .to('#onde-clic',{opacity:0,scale:1.54,duration:.46},13.54)
  entre('#confirmation',13.58,.44,{y:28})
  sortie('#produit',15.05,.34)

  // Deux problèmes différents restent alignés sur la même ligne de lecture.
  montre('#sante',15.03,19.84)
  tl.fromTo('#sante',reduit?{opacity:0}:{clipPath:'inset(100% 0% 0% 0%)'},
    {opacity:1,clipPath:'inset(0% 0% 0% 0%)',duration:reduit?.1:.64,ease:'power3.inOut'},15.04)
  // Le tracé du cœur et son battement sont synchronisés dans signes.js.
  entre('#analyse h2 > .ligne:nth-child(-n+2) > span',15.48,.66,{yPercent:104},.074)
  entre('#faible em',15.78,.53,{yPercent:103})
  tl.to('#faible em',{opacity:0,yPercent:reduit?0:-105,duration:.33,ease:'power2.in'},17.15)
  entre('#reutilise em',17.41,.57,{yPercent:104})
  tl.fromTo('#carte-b',{opacity:0,y:reduit?0:157,scale:.91},{y:-3,scale:.95,opacity:1,rotation:reduit?0:-3.5,duration:reduit?.1:.7},15.43)
  entre('#carte-a',15.58,.79,{x:135,y:105,rotation:6,rotationX:-12,scale:.94})
  tl.to('#carte-a',reduit?{opacity:0,duration:.14}:{y:-645,x:80,rotation:-10,duration:.56,ease:'power2.in'},17.04)
  if(!reduit) tl.to('#carte-a',{opacity:0,duration:.21,ease:'sine.inOut'},17.36)
  tl.to('#carte-b',{y:0,scale:1,rotation:0,duration:reduit?.01:.74,ease:'power3.inOut'},17.18)
  tl.to('#sante',reduit?{opacity:0,duration:.12}:{clipPath:'inset(0% 0% 100% 0%)',duration:.63,ease:'power3.inOut'},19.21)

  // Le générateur, ponctué de deux changements de longueur.
  montre('#creation',19.28,24.26)
  titre('#creation',19.58)
  entre('#options',19.75,.65,{y:136,scale:.955})
  for(const [id,x,at,n] of [['#moyen',552,20.98,20],['#long',827,22.02,32]]) {
    tl.fromTo(id,{opacity:0},{opacity:1,duration:.025},at)
    tl.to('#jauge div',{scaleX:(n-8)/56,duration:reduit?.01:.38,ease:'power3.inOut'},at-.06)
    tl.to('#index',{x,duration:reduit?.01:.39,ease:'power3.inOut'},at-.075)
  }
  sortie('#creation',23.62,.31)

  // La dernière touche tourne sur son axe et rejoint la signature.
  montre('#promesse',37.91,42.35)
  titre('#compte',38.16)
  sortie('#compte',39.53,.27)
  titre('#reseau',39.89)
  sortie('#reseau',41.51,.32)
  montre('#signature',41.8,46)
  tl.fromTo('#marque img',{opacity:0},{opacity:1,duration:.14},43.15)
  tl.to('#touches',{opacity:0,duration:.16},43.18)
  entre('#marque strong',42.76,.68,{x:85})
  entre('#signature h2',42.97,.64,{y:44})
  entre('#signature p',43.39,.59,{y:29})
  campagne({tl, entre, sortie, montre, titre, el, reduit})
  animerSignes({tl, entre, el, reduit})
  window.__timelines = window.__timelines || {}
  window.__timelines.clave = tl
  tl.seek(0)
  dessiner(0)
})()
