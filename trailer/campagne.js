// Le paquet parcourt une courbe et entraîne un sillage de points.
// La dissolution est déterministe, y compris si on revient en arrière.
function animationLien(canvas, reduit) {
  const ctx=canvas.getContext('2d')
  ctx.scale(canvas.width/1920,canvas.height/620)
  const borne=u=>Math.max(0,Math.min(1,u))
  const lisse=u=>u*u*(3-2*u)
  function bruit(i) {
    const n=Math.sin(49.736*i+1.26)*35421
    return n-Math.floor(n)
  }
  const onde=(x,t)=>Math.sin(Math.PI*x)*Math.sin(2*Math.PI*x-t*2)*64
  const halo=ctx.createLinearGradient(392,0,1528,0)
  halo.addColorStop(0,'#468f7c')
  halo.addColorStop(.5,'#cffff0')
  halo.addColorStop(1,'#58d8ae')
  const cle=new Path2D('M0 0H25M11 -12L27 0L11 12')
  function etoile(x,y,taille) {
    ctx.save()
    ctx.translate(x,y)
    ctx.scale(taille,taille)
    ctx.fillStyle='#0c4638'
    for(let n=0;n<3;n++) {
      ctx.fillRect(-3,-16,6,32)
      ctx.rotate(Math.PI/3)
    }
    ctx.restore()
  }
  return function dessiner(instant) {
    if(instant<29.5 || instant>35.95) return
    const t=reduit?(instant<32.8?31.85:34.73):instant
    const avance=lisse(borne((t-31.07)/1.83))
    const ouverture=lisse(borne((t-30.31)/.93))
    const fin=(t-33.12)/.77
    ctx.clearRect(0,0,1920,620)
    ctx.save()
    ctx.translate(0,310)
    ctx.strokeStyle=halo
    ctx.lineJoin=ctx.lineCap='round'
    const arc=(x,i)=>onde(x,t)*(1+i*.086)+i*Math.sin(Math.PI*x)*3.2
    for(let i=-9;i<=9;i++){
      ctx.beginPath()
      ctx.globalAlpha=i===0?.85:.22
      ctx.lineWidth=i===0?4:1.55
      const debut=borne(fin+.011*i)
      for(let x=debut;x<=ouverture;x+=.005) ctx.lineTo(392+1136*x,arc(x,i))
      ctx.stroke()
    }
    for(let i=0;i<122;i++) {
      const dx=(bruit(i)+t*.16)%1
      if(dx>ouverture||dx<fin) continue
      ctx.globalAlpha=.50*bruit(i*16)
      ctx.beginPath()
      ctx.arc(392+dx*1136,arc(dx,bruit(i+6)*28-14),1+2*bruit(i+13),0,2*Math.PI)
      ctx.fillStyle='#b1f8d7'
      ctx.fill()
    }
    if(t<31.45 && ouverture>.01) {
      ctx.save()
      ctx.translate(384+1136*ouverture,arc(ouverture,0))
      ctx.globalAlpha=borne((31.45-t)/.19)
      ctx.lineWidth=4.5
      ctx.stroke(cle)
      ctx.restore()
    }
    const echelle=lisse(borne((t-30.61)/.54))*(1-lisse(borne((t-32.51)/.48)))
    if(echelle>0) {
      const x=avance*1136+392
      const y=arc(avance,0)
      ctx.save()
      ctx.translate(x,y)
      ctx.rotate(Math.atan((arc(avance+.002,0)-arc(avance-.002,0))/4.544)*.81)
      ctx.scale(echelle,echelle)
      ctx.globalAlpha=1
      ctx.shadowColor='#69ffbd8c'
      ctx.shadowBlur=85
      const verre=ctx.createLinearGradient(0,-52,0,52)
      verre.addColorStop(0,'#e1fff6')
      verre.addColorStop(.52,'#a5f8d6')
      verre.addColorStop(1,'#61d6b3')
      ctx.fillStyle=verre
      ctx.beginPath()
      ctx.roundRect(-172,-52,344,104,52)
      ctx.fill()
      ctx.shadowBlur=0
      for(let i=0;i<6;i++) etoile((i-2.5)*48,0,1.05)
      ctx.restore()
    }
    // Le lien se défait de gauche à droite une fois la réception confirmée.
    if(fin>0 && fin<3.6) for(let i=0;i<740;i++){
      const u=bruit(i+12)
      const age=fin-u
      if(age<=0||age>1.57) continue
      const dx=(bruit(i+78)-.3)*122
      const dy=(bruit(i+351)-.5)*520
      ctx.save()
      ctx.translate(392+1136*u+dx*age,arc(u,bruit(i)*18-9)+dy*age-62*age*age)
      ctx.rotate(age*dx*.1)
      ctx.fillStyle=i%4?'#a1f7d8':'#fff'
      ctx.globalAlpha=(1-age/1.57)**2
      const r=1+3.1*bruit(7*i)
      ctx.fillRect(-r,-r,r*2,r*2)
      ctx.restore()
    }
    ctx.restore()
  }
}

function campagne({tl, entre, sortie, montre, titre, el, reduit}) {
  const svg='http://www.w3.org/2000/svg'
  const mobile=(duree)=>reduit?.01:duree
  montre('#identite',5.49,8.06)
  for(let i=0;i<6;i++) {
    const cercle=document.createElementNS(svg,'circle')
    cercle.setAttribute('r',545+64*i)
    cercle.setAttribute('opacity',.25-.032*i)
    cercle.setAttribute('stroke-dasharray',i===1?'1.3 14':'none')
    cercle.setAttribute('stroke-width',i===1?'13':'1.2')
    el('#traces').append(cercle)
  }
  entre('#cadran',5.73,.69,{scale:1.65})
  if(!reduit) {
    tl.fromTo('#aiguille',{rotation:-84,transformOrigin:'50% 50%'},{rotation:51,duration:1.96,ease:'power2.out'},5.82)
    tl.fromTo('#traces',{rotation:19,transformOrigin:'50% 50%'},{rotation:-12,duration:2.1,ease:'power2.out'},5.72)
  }
  entre('#apparition img',reduit?5.86:6.14,.18)
  if(!reduit) {
    tl.to('#touches',{opacity:0,duration:.19},6.21)
    tl.set('#touches',{opacity:1},7.24)
  }
  entre('#apparition span',6.03,.62,{yPercent:106,rotation:7},.048)
  sortie('#identite',7.4,.4)
  if(!reduit) tl.fromTo('#reflet',{xPercent:-120},{xPercent:120,duration:1.68,ease:'sine.inOut'},8.04)
  else tl.set('#reflet',{opacity:0},0)

  // Démonstration graphique de la suggestion de l’extension. Le premier clic
  // ouvre la liste, le deuxième sélectionne le compte, le troisième valide.
  montre('#extension',23.64,30.23)
  titre('#accroche',24.08)
  entre('#accroche p',24.57,.58,{y:34})
  entre('#navigateur',24.04,.94,{x:352,y:68,rotationY:-24,rotationZ:5,scale:.91})
  if(!reduit) {
    tl.to('#web',{scale:1.07,x:-13,duration:3.49,ease:'sine.inOut'},24.92)
    tl.to('#web',{rotationY:17,rotationZ:-6,x:304,opacity:0,duration:.61,ease:'power3.in'},29.22)
  }
  const pointer='#curseur'
  tl.fromTo(pointer,{x:reduit?337:617,y:reduit?328:681,opacity:0},
    {x:337,y:328,opacity:1,duration:mobile(.62),ease:'power2.inOut'},24.78)
  function clic(x,y,t) {
    tl.to(pointer,{scale:.8,duration:mobile(.083),ease:'power2.in'},t-.083)
      .to(pointer,{scale:1,duration:mobile(.14)},t)
    if(!reduit) tl.fromTo('#clic',{opacity:1,x,y,scale:.49},
      {opacity:0,scale:1.48,duration:.45,immediateRender:false},t)
  }
  tl.set('#clic',{opacity:0},0)
  clic(337,328,25.44)
  entre('#suggestion',25.46,.4,{y:-18,scale:.96})
  tl.to(pointer,{x:514,y:526,duration:mobile(.61),ease:'power2.inOut'},25.98)
  tl.to('.choix',{backgroundColor:'#356252',duration:.14},26.42)
  clic(514,526,26.67)
  tl.to('#suggestion',{scale:reduit?1:.965,opacity:0,duration:.18},26.7)
  tl.to('.champ span',{opacity:0,duration:.12},26.75)
  entre('#adresse b',26.83,.32,{y:14})
  for(let i=0;i<16;i++)el('#secret b').append(document.createElement('i'))
  entre('#secret i',26.89,.23,{y:17,scale:.75},.022)
  tl.to(pointer,{x:393,y:600,duration:mobile(.53),ease:'power2.inOut'},27.45)
  clic(393,600,28)
  tl.to('.soumettre',{scale:reduit?1:.964,duration:.12},27.9)
    .to('.soumettre',{scale:1,duration:.23},28.02)
  tl.to('.soumettre span',{opacity:0,duration:.11},28.04)
  tl.fromTo('.soumettre path',{strokeDasharray:1,strokeDashoffset:1},{strokeDashoffset:0,duration:mobile(.32)},28.18)
  tl.to(pointer,{x:reduit?393:602,y:reduit?600:725,opacity:0,duration:.39},28.06)
  sortie('#extension',29.5)
  if(!reduit) {
    tl.set('#nuit',{clipPath:'circle(0px at 76% 65%)'},29.34)
    tl.to('#nuit',{clipPath:'circle(1860px at 76% 65%)',duration:.79,ease:'power3.inOut'},29.48)
    tl.to('#studio',{scale:1,duration:6.4,ease:'sine.inOut'},23.8)
    tl.to('#nuit',{clipPath:'circle(0px at 50% 50%)',duration:.78,ease:'power3.inOut'},35.27)
  } else {
    tl.set('#nuit',{opacity:1},29.8).set('#nuit',{opacity:0},35.64)
  }
  montre('#partage',29.7,35.9)
  titre('#envoi',29.99)
  entre('.expediteur',30.09,.61,{x:220,rotationY:58})
  entre('.destinataire',30.26,.62,{x:-220,rotationY:-58})
  sortie('#envoi',32.37,.29)
  titre('#lecture',32.64)
  tl.to('.destinataire svg:first-child',{opacity:0,scale:reduit?1:.87,duration:.19},32.77)
  tl.fromTo('.lu path',{strokeDasharray:1,strokeDashoffset:1},{strokeDashoffset:0,duration:mobile(.31)},32.92)
  if(!reduit) {
    tl.to('.destinataire',{scale:1.13,duration:.21},32.81)
      .to('.destinataire',{scale:1,duration:.51},33.02)
  }
  sortie('#partage',35.12,.33)
  montre('#tarif',35.37,38.31)
  entre('#tarif h2 span',35.76,.71,{y:115,rotationX:-91,scale:.88},.1)
  entre('#tarif p',36.12,.52,{y:39})
  sortie('#tarif',37.54,.34)
  entre('#systemes',43.62,.49,{y:26})
  if(!reduit) tl.fromTo('#signature p svg',{y:-6},{y:4,duration:.28,yoyo:true,repeat:1,ease:'power2.inOut'},44.04)
}
