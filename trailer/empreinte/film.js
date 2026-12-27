(() => {
  const cible = s=>document.querySelector(s)
  const reduit=matchMedia('(prefers-reduced-motion: reduce)').matches
  const borne=x=>Math.max(0, Math.min(1,x))
  const lisse=(t,a,b)=>{
    const x=borne((t-a)/(b-a))
    return x*x*x*(10+x*(6*x-15))
  }
  // Réponse d’un ressort à l’amortissement critique, normalisée sur l’intervalle.
  function inertie(x) {
    return (1-(1+8*x)*Math.exp(-8*x))/(1-9*Math.exp(-8))
  }
  const courbes={borne,lisse,avance:(t,a,b)=>inertie(borne((t-a)/(b-a))),melange:(a,b,x)=>a+(b-a)*x}
  const dessin=studioJade(cible('#studio'),courbes)
  const details=gestes(cible('#gestes'),cible('#iris'),courbes,cible('#symbole'))
  const film=gsap.timeline({paused:true,defaults:{ease:inertie}})
  // Toutes les poses sont reproductibles à l’aller, au retour et sur les rendus répartis.
  const poses=[[0,1.08],[1.5,2.52],[3.62,4.68],[5.91,7.53],[8.05,9.52],
    [10.33,11.31],[11.52,11.97],[12.65,13.47],[14.12,14.4],[15.1,15.31],
    [16.4,17.92],[18.3,18.86],[19.61,19.99],[20.56,22.58],[24,24.5],[26.17,28.28]]
  const instant=t=>reduit?poses.findLast(p=>p[0]<=t)[1]:t
  const horloge={get temps(){return 0},set temps(t){
    const s=instant(t)
    dessin(s)
    details(s)
  }}
  film.to(horloge,{temps:30,duration:30,ease:'none'},0)
  function apparait(sel,t,duree=.7,position={},decalage=0) {
    film.fromTo(sel,reduit?{opacity:0}:{opacity:0,filter:'blur(8px)',...position},
      {opacity:1,filter:'blur(0px)',...Object.fromEntries(Object.keys(position).map(k=>[k,k==='scale'?1:0])),
        duration:reduit?.12:duree,stagger:reduit?0:decalage,immediateRender:true},t)
  }
  function titre(s,t) {
    if(reduit) return apparait(s,t)
    // Les mots d’une ligne arrivent ensemble. Le dernier ralentit juste avant sa mise au point.
    document.querySelectorAll(s+' span').forEach((ligne,k)=>{
      const mots=ligne.textContent.split(' ')
      ligne.replaceChildren()
      for (const [j,mot] of mots.entries()){
        if(j) ligne.append(' ')
        const b=document.createElement('b')
        b.textContent=mot
        ligne.append(b)
      }
      apparait(ligne.querySelectorAll('b'),t+k*.114,.72,
        {y:k===0?78:106,scale:.925,rotationX:-23},.044)
    })
  }
  function sort(s,t,d=.34) {
    film.to(s,{opacity:0,y:reduit?0:-34,filter:reduit?'none':'blur(5px)',ease:'power2.in',duration:reduit?.12:d},t)
  }
  document.querySelectorAll('section.clip').forEach(section=>{
    const t=Number(section.dataset.start),d=Number(section.dataset.duration)
    film.set(section,{visibility:'visible'},t)
    if(t+d<30) film.set(section,{visibility:'hidden'},t+d)
  })
  for(const [nom,t] of Object.entries({multitude:0,unique:3.58,jade:5.96,coffre:8,copie:10,tirage:12.62,extension:16,local:20.5,signature:26})){
    film.addLabel(nom,t)
  }
  titre('#tous',1.45)
  sort('#tous',3.09,.43)
  titre('#seul',3.67)
  sort('#seul',5.06,.36)
  apparait('#nom',6.73,.80,{x:85})
  sort('#nom',7.77,.41)

  apparait('#titre-app',8.10,.81,{y:62})
  const plein='inset(0px 0px 0px 0px round 27px)'
  const extrait='inset(263px 60px 440px 784px round 16px)'
  film.fromTo('#app',reduit?{opacity:0}:{y:731,scale:.74,rotationX:30,rotationZ:-4,opacity:.08},
    {y:0,scale:1,rotationX:0,rotationZ:0,opacity:1,clipPath:plein,duration:reduit?.15:1.04},8.04)
  if(!reduit) {
    film.fromTo('#reflet',{x:-1260},{x:1150,duration:1.44,ease:'power1.inOut'},8.12)
    film.to('#app',{scale:1.028,duration:.91,ease:'sine.inOut'},9.04)
  } else film.set('#reflet',{opacity:0},0)
  sort('#titre-app',9.76)
  // Le centre du champ est à (1042, 294.5) dans la fenêtre de 1360 x 766.
  film.to('#app',{x:-977.4,y:128.95,scale:2.7,clipPath:extrait,duration:reduit?.01:1.03,ease:'power3.inOut'},reduit?10.33:9.94)
  function pointeur(t,x,y,finX,finY,duree) {
    const cible='#curseur'
    film.fromTo(cible,{opacity:0,x:reduit?finX:x,y:reduit?finY:y,scale:1},
      {x:finX,y:finY,opacity:1,duration:reduit?.12:duree,ease:'power2.inOut',immediateRender:false},t)
    film.to(cible,{scale:reduit?1:.79,duration:.083,ease:'power2.in'},t+duree)
      .to(cible,{scale:1,duration:.17},t+duree+.083)
      .to(cible,{x:reduit?finX:finX+80,y:reduit?finY:finY+106,opacity:0,duration:.32,ease:'sine.inOut'},t+duree+.18)
  }
  pointeur(10.65,972,790,1578,484,.76)
  apparait('#copie',11.49,.18,{scale:.90})
  film.fromTo('#copie path',{strokeDasharray:1,strokeDashoffset:1},{strokeDashoffset:0,duration:.28},11.51)
  apparait('#verdict',11.49,.45,{y:29,scale:.96})
  sort('#produit',12.46,.3)
  titre('#unique',12.66)
  sort('#unique',15.62,.45)
  titre('#accroche h2',16.32)
  apparait('#accroche p',16.92,.67,{y:42})
  pointeur(17.31,1725,843,1479,658,.65)
  pointeur(18.86,1541,865,1459,720,.60)
  sort('#accroche',20.01)
  titre('#local',20.92)
  sort('#local',23.44)
  titre('#offline',23.77)
  sort('#offline',25.19,.43)
  apparait('#signature h2',26.98,.93,{x:88})
  apparait('#signature p',27.44,.85,{y:40})

  window.__timelines=window.__timelines||{}
  window.__timelines.empreinte=film
  film.seek(0)
  horloge.temps=0
})()
