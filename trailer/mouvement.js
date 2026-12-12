// Une seule horloge pour le rendu, la lecture et la navigation dans Hyperframes.
function animerClavier(canvas, reduit) {
  const { axes, dessine } = clavier(canvas)
  const limite = v => Math.min(1, Math.max(0, v))
  const interp = (a,b,t) => a+(b-a)*t
  const courbe = t => t*t*t*(10+t*(6*t-15))
  const rythme = (t,a,b) => courbe(limite((t-a)/(b-a)))
  const amorti = t => 1-(1-limite(t))**4
  const repere = axes(0,0,0)
  const hasard = i => (Math.sin(i*53.18+13.19)*1111)%1
  function rangees(t, touches) {
    const retrait = rythme(t, .51, 1.96)
    const avance = amorti(t/1.82)
    const s = 450-88*avance-70*retrait-9*t
    const inclinaison=-.76+.42*avance
    const rotation=-.41+.24*avance+.035*t
    const base=axes(inclinaison,-.205+.14*avance,rotation)
    for (let i=-5; i<=5; i++) for(let j=-4;j<=5;j++) {
      const index=i+j*13
      const h=hasard(index), g=hasard(index+61)
      const r=Math.hypot(i,j)
      const x=i+(j%2)*.24
      const passage=.79+Math.min(.5,r*.113)
      const envol=rythme(t,passage-.15,passage+.79)
      const sortie=rythme(t,2.78+.08*g,3.54+.12*h)
      const distance=1+envol*.08+sortie*.6
      const aile=Math.sign(x || 1)
      const a=s*(distance*x+1.32*(1-avance)) + envol*aile*(615+40*h+235*sortie)
      const b=s*(distance*j-.38*(1-avance)) + envol*Math.sign(j||1)*(181+32*g+190*sortie)
      const appui=Math.exp(-((t-.43-.125*i-.084*j)**2)/.003)*s*.20
      const z=envol*(75+188*g+24*t)-appui
      const key={
        x:base[0]*a+base[3]*b+base[6]*z,
        y:base[1]*a+base[4]*b+base[7]*z,
        z:base[2]*a+base[5]*b+base[8]*z,
        s, couleur: (i-j*2)%5===0?1:((i+j*3)%4===0?2:0), signe:0,
        axes:axes(inclinaison+envol*.7*g,-.205+.14*avance+envol*.77*h,rotation+envol*(h*.79+t*.07)+sortie*.45),
        sol:base, ombre:.86-.57*envol,ombreY:.12+.20*envol
      }
      if(!index){
        key.x+=envol*230
        key.y-=envol*130
      }
      if(Math.abs(key.x)<(1160-key.z*.4+s*.8)&&Math.abs(key.y)<(730-key.z*.225+s*.8)) touches.push(key)
    }
  }
  function cle(t, touches) {
    const entre=amorti((t-3.04)/.91)
    const bascule=rythme(t,3.07,4.14)
    const appui=rythme(t,5.34,5.55)-rythme(t,5.55,5.79)
    const signature=rythme(t,5.46,6.17)
    const u=t-3.9
    touches.push({
      x: (1-entre)*-188-318*signature,
      y:(interp(-890,145,entre)+Math.sin(u*1.85)*12-36*appui)*(1-signature),
      z:0, s:interp(425-15*u-34*appui,270,signature), couleur:1, signe:1,
      axes: axes((-.30-(1-bascule)*1.95+.095*u)*(1-signature),
        (-.25-.75*(1-entre)+.13*u)*(1-signature),(-.105-.7*(1-entre)+.062*u)*(1-signature)),
      sol:repere,ombreY:.25-.11*appui,ombre:.39+.24*appui, flou:1.04
    })
  }
  // Les astérisques de l’ouverture traversent le cadre autour du prix.
  function couronne(t, touches) {
    const u=t-35.36
    for(let i=0;i<12;i++){
      const arrivee=amorti((u-.04*i)/.78)
      const fin=rythme(u,1.81+.022*i,2.52+.022*i)
      const angle=Math.PI*i/6+u*.16
      const d=(1-arrivee)*900+fin*1100
      const taille=177+97*hasard(i+7)
      touches.push({
        x:(855+d)*Math.cos(angle),y:(558+d)*Math.sin(angle),z:95*Math.sin(2*angle),
        s:taille, signe:0, couleur:[2,1,0][i%3],
        axes:axes(-.48+.47*Math.sin(i+u),.83*Math.sin(i*2+u*.88)+1.2*fin,angle*.76+u*.45),
        sol:repere,ombreY:.21,ombre:.27
      })
    }
  }
  function fin(t,touches) {
    const arrivee=amorti((t-21.87)/.97)
    const change=rythme(t,23.49,24.21)
    const tourne=rythme(t,25.39,26.39)
    const groupe=rythme(t,26.2,27.14)
    const u=t-22
    const x=-510+510*tourne-316*groupe
    const y=interp(-940,0,arrivee)+20*Math.sin(u*1.55)*(1-tourne)+166*groupe
    const s=490-20*change-204*tourne+40*Math.sin(tourne*Math.PI)
    const angle=change<.5?change:change-1
    const pivot=tourne<.5?tourne:tourne-1
    // Au passage sur la tranche, les deux faces ont la même silhouette.
    const inclinaison=(-.32+.048*Math.sin(u*1.5))*(1-tourne)*Math.cos(Math.PI*(change+tourne))**2
    touches.push({
      x,y,z:0,s, signe:tourne>=.5?1:(change>=.5?3:2),couleur:tourne>=.5?1:(change>=.5?2:0),
      axes:axes(inclinaison-1.2*(1-arrivee),(.31-.13*change)*(1-tourne)+Math.PI*(angle+pivot),(.14-.29*change)*(1-tourne)),
      sol:repere,ombreY:.21-.15*tourne,ombre:.42-.21*tourne,flou:1.11
    })
  }
  let vide=false
  return function dessiner(instant) {
    let t=instant
    if(reduit) t=t<3.12?2.45:t<5.77?4.6:t<35.6?10:t<37.95?36.8:t<39.85?39:t<41.92?41:44
    const touches=[]
    if(t<3.62) rangees(t,touches)
    if(t>=3.04 && t<=6.48) cle(t,touches)
    if(t>=35.36 && t<38.3) couronne(t,touches)
    if(t>=37.87) fin(t-16,touches)
    if(!vide || touches.length) dessine(touches)
    vide=!touches.length
  }
}
