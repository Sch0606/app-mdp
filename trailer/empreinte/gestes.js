// Une seule ligne de composition relie le tirage des caractères et le formulaire.
function gestes(canvas, masque, courbes, icone) {
  const { lisse, avance, melange, borne } = courbes
  const g=canvas.getContext('2d')
  const iris=masque.getContext('2d')
  const ratio=canvas.width/1920
  g.scale(ratio,ratio)
  iris.scale(ratio,ratio)
  const tour=Math.PI*2
  const encre='#0a1c17', vert='#087956', menthe='#86efc3'
  function boite(x,y,w,h,r,c) {
    g.beginPath()
    g.roundRect(x-w/2,y-h/2,w,h,r)
    g.fillStyle=c
    g.fill()
  }
  function ombre(opacite,y,flou) {
    g.shadowColor='rgba(8,48,36,'+opacite+')'
    g.shadowOffsetY=y*ratio
    g.shadowBlur=flou*ratio
  }
  function texte(m,x,y,taille,graisse,c,align='center') {
    g.font=graisse+' '+taille+'px Nunito'
    g.letterSpacing=-taille*.043+'px'
    g.fillStyle=c
    g.textAlign=align
    g.textBaseline='alphabetic'
    g.fillText(m,x,y+taille*.346)
  }
  function degrader(y1,y2,couleurs) {
    const grad=g.createLinearGradient(0,y1,0,y2)
    couleurs.forEach(([stop,c])=>grad.addColorStop(stop,c))
    return grad
  }
  function rond(ctx,x,y,r,c) {
    if(r<=0) return
    ctx.beginPath()
    ctx.arc(x,y,r,0,tour)
    ctx.fillStyle=c
    ctx.fill()
  }
  function point(x,y,w,c,angle) {
    g.save()
    g.translate(x,y)
    g.rotate(angle)
    for(let i=0;i<3;i++) {
      boite(0,0,w*.215,w,w*.105,c)
      g.rotate(tour/6)
    }
    g.restore()
  }
  function validation(x,y,p,c) {
    if(!p) return
    g.save()
    g.lineWidth=12
    g.lineCap=g.lineJoin='round'
    g.strokeStyle=c
    g.setLineDash([96*p,125])
    g.beginPath()
    g.moveTo(x-31,y)
    g.lineTo(x-9,y+20)
    g.lineTo(x+31,y-24)
    g.stroke()
    g.restore()
  }
  const valeurs=['Tb7Qd2+Fm9K!','6Mp@9shD4Ada','cZ3Rn5?xJ9u2']
  const alphabet='3q9&j7aRh+kV42*zUf5Px@T'
  function rouleaux(t) {
    const deplace=lisse(t,15.87,16.98)
    const reduit=lisse(t,15.44,16.14)
    const transfert=lisse(t,18.05,18.56)
    const hauteur=melange(656,671,deplace)-140*transfert
    const cx=melange(960,1377,deplace)-17*transfert
    const pas=melange(125,24,reduit)+7.5*transfert
    const taille=melange(96,18,reduit)+8*transfert
    const d=1-lisse(t,20.05,20.45)
    g.save()
    g.globalAlpha=d
    for(let i=0;i<12;i++){
      const index=i-5.5
      const x=cx+index*pas
      const retard=Math.abs(index)*.019
      const monte=avance(t,12.43+retard,13.3+retard)
      if(!monte) continue
      const y=hauteur+405*(1-monte)+Math.cos(index*.36)*46*Math.sin(deplace*Math.PI)
      const num=t<13.75 ? 0:t<14.63?1:2
      const depart=[12.48,13.75,14.63][num]
      const progres=lisse(t,depart+retard,depart+.54+retard)
      const fermeture=lisse(t,15.43+retard,15.85+retard)
      const largeur=115*(1-reduit)+29*reduit
      const h=244*(1-reduit)+52*reduit
      const teinte=(i===2 || i===5 || i===8 || i===11) ? vert:encre
      g.save()
      g.globalAlpha*=monte
      g.translate(x,y)
      if(reduit<1) {
        g.save()
        g.globalAlpha*=1-reduit
        ombre(.14,19,21)
        boite(0,0,largeur,h,24,'#fefffe')
        ombre(0,0,0)
        boite(0,0,largeur,h,24,degrader(-h/2,h/2,[
          [0,'#c7d7cf'],[.025,'#e1e9e4'],[.21,'#f4f8f6'],[.39,'#ffffff'],[.73,'#f9fcfb'],[.97,'#d4dfd9'],[1,'#bccfc7']]))
        g.restore()
      }
      if(fermeture<1) {
        g.save()
        g.globalAlpha*=1-fermeture
        g.beginPath()
        g.roundRect(-largeur/2,-h/2,largeur,h,23)
        g.clip()
        const position=6*progres
        for(let j=-1;j<8;j++){
          const r=j-position
          if(Math.abs(r)>1.49) continue
          const lettre=j===6?valeurs[num][i]:j===0 && num>0?valeurs[num-1][i]:alphabet[(i*9+j*7+num*4+23)%alphabet.length]
          g.save()
          g.globalAlpha*=Math.max(0,1-Math.abs(r)*.89)
          g.translate(0,r*109)
          g.scale(1,1-.28*Math.abs(r))
          texte(lettre,0,-1,taille,920,teinte)
          g.restore()
        }
        g.restore()
      }
      if(fermeture>0) {
        g.globalAlpha*=fermeture
        point(0,0,taille,t>16.68 && t<18.25?menthe:vert,.51*(1-fermeture))
      }
      g.restore()
    }
    g.restore()
  }

  function formulaire(t) {
    const p=avance(t,16.14,16.97)
    const entre=avance(t,16.34,16.97)*(1-lisse(t,18.05,18.37))
    const valide=lisse(t,19.58,20.01)
    const sortie=lisse(t,20.05,20.5)
    if(!p || sortie===1) return
    g.save()
    g.globalAlpha=p*(1-sortie)
    g.translate(1410,540+206*(1-p))
    g.scale(.94+.06*p,.94+.06*p)
    ombre(.17,45,95)
    boite(0,0,746,712,62,'#fff')
    ombre(0,0,0)
    boite(0,-289,610,68,34,'#f4f6f5')
    texte('studio.example',5,-290,28,750,'#44564e')
    texte('Connexion',-286,-186,65,950,encre,'left')
    for(let i=0;i<2;i++){
      const y=i? -9 : -100
      boite(0,y,578,77,22,i?'#6fc2a1':'#dce4e0')
      boite(0,y,573,72,20,i?'#f7fdfa':'#fff')
    }
    texte(t<18.26?'Adresse e-mail':'camille@example.com',-255,-100,33,740,t<18.26?'#839089':encre,'left')
    if(t<18.24) texte('Mot de passe',-255,-9,32,710,'#839089','left')
    if(icone.complete && icone.naturalWidth) g.drawImage(icone,220,-32,46,46)
    const pression=1-.034*Math.sin(lisse(t,19.45,19.82)*Math.PI)
    const bouton=185+56*entre
    boite(0,bouton,578*pression,94*pression,47,vert)
    if(valide<1) {
      g.save()
      g.globalAlpha*=1-valide
      texte('Se connecter',0,bouton,41,860,'#fff')
      g.restore()
    }
    validation(0,bouton,valide,'#fff')
    if(entre>0) {
      g.save()
      g.globalAlpha*=entre
      g.translate(0,39+(1-entre)*28)
      ombre(.21,12,30)
      boite(0,71,580,133,26,'#0d251f')
      ombre(0,0,0)
      if(icone.complete && icone.naturalWidth) g.drawImage(icone,-258,36,68,68)
      texte('Studio',-166,50,37,870,'#fff','left')
      texte('›',236,70,50,760,menthe)
      g.restore()
    }
    g.restore()
  }

  // Empreinte ouverte, formée de sillons qui se dessinent depuis la validation.
  function empreinte(t) {
    const arrivee=lisse(t,20.15,21.39)
    const centre=lisse(t,25.15,26.34)
    const fin=lisse(t,25.88,26.66)
    if(t<20.19 || fin>=1) return
    g.save()
    g.translate(melange(1410,488,arrivee)+472*centre,melange(725,534,arrivee))
    g.rotate(-.25*(1-centre)+.04*Math.sin(t*1.41))
    const z=(.14+.86*arrivee)*(1-.19*centre+.82*fin)
    g.scale(z,z)
    const grad=g.createLinearGradient(-230,-305,240,318)
    grad.addColorStop(0,'#157354')
    grad.addColorStop(.33,'#73edbe')
    grad.addColorStop(.63,'#c1ffdd')
    grad.addColorStop(1,'#248c71')
    g.lineCap='round'
    const d=t-20.36
    const ruptures=[.8,.34,.18,.57,.67,.26,.88,.53,.78,.62,.34,.57,.22]
    for(let i=0;i<=12;i++) {
      const r=28+i*26
      const ouverture=lisse(d,.026*i,.91+.033*i)
      if(!ouverture) continue
      const extend=1-centre
      const n=336
      const chemin=new Path2D()
      for(let j=0;j<=n;j++){
        const f=j/n, a=tour*(f-.75)+centre*.24
        const base=f<.25 ? -Math.PI:f>.75?0:(f-.75)*tour
        const bas=f<.25 ? (.25-f)*4 : (f-.75)*4
        const b=Math.max(0,bas)
        const rayon=r+5*Math.sin(i*.22+t*2.7)*extend
        const hauteur=(449-i*i*1.35+26*Math.sin(i*.65))*b
        const x=rayon*Math.cos(base)-b*b*(122-2*i)+8*Math.sin(b*5.7)
        const y=rayon*Math.sin(base)-62+hauteur+.12*x
        const px=melange(x,rayon*Math.cos(a),centre)
        const py=melange(y,rayon*Math.sin(a),centre)
        if(!j || (i%3!==1 && Math.abs(f-ruptures[i])<.026*extend)) chemin.moveTo(px,py)
        else chemin.lineTo(px,py)
      }
      const longueur=melange(Math.PI*r+2*(512-i*i*1.2),tour*r,centre)
      g.save()
      g.globalAlpha=(1-fin)*(.91+.085*Math.cos(i*.47-t*3.2))
      g.lineWidth=14.1-8*centre
      g.setLineDash([longueur*ouverture,3500])
      g.strokeStyle=grad
      g.stroke(chemin)
      // Une onde de lumière suit le doigt de l’intérieur vers l’extérieur.
      const flash=Math.exp(-(((t-23.47)*11-i)**2)/9)
      g.globalAlpha*=flash
      g.strokeStyle='#e7fff5'
      g.lineWidth=16
      g.stroke(chemin)
      g.restore()
    }
    g.restore()
  }
  function transitions(t) {
    // La coche de la copie devient l’ouverture circulaire du tirage.
    for(const [a,b,c,x,y,teinte] of [
      [12.13,12.64,13.18,1576,484,'#88efc4'],[19.99,20.52,21.31,1410,725,'#06785a']
    ]){
      if(t<a || t>c) continue
      const p=lisse(t,a,b)
      const inv=lisse(t,b-.09,c)
      const rayon=18+1870*p
      iris.save()
      iris.fillStyle=teinte
      iris.beginPath()
      iris.arc(x,y,rayon,0,tour)
      if(inv) iris.arc(x,y,inv*1900,0,tour,true)
      iris.fill('evenodd')
      iris.lineWidth=3.5
      iris.strokeStyle='#e2fff0'
      for (let i=0;i<7;i++){
        const r=(.11+.129*i)*rayon
        if(r<=inv*1900) continue
        iris.globalAlpha=.48*Math.sin(Math.PI*(t-a)/(c-a))
        iris.beginPath()
        iris.arc(x,y,r,0,tour)
        iris.stroke()
      }
      iris.translate(x,y)
      const z=1+3*p
      iris.scale(z,z)
      iris.globalAlpha=p*(1-lisse(t,b-.18,b+.055))
      iris.lineCap=iris.lineJoin='round'
      iris.strokeStyle=a>15?'#eefff9':'#074f3c'
      iris.lineWidth=10
      iris.stroke(new Path2D('M-29 1L-9 20L30 -21'))
      iris.restore()
    }
    if(t>=5.6 && t<6.23){
      iris.save()
      iris.globalAlpha=lisse(t,5.63,5.96)*(1-lisse(t,5.96,6.23))
      iris.fillStyle='#041511'
      iris.fillRect(0,0,1920,1080)
      iris.restore()
    }
  }
  return function dessiner(t){
    g.clearRect(0,0,1920,1080)
    iris.clearRect(0,0,1920,1080)
    if(t>=12.4 && t<20.55){
      formulaire(t)
      rouleaux(t)
    }
    empreinte(t)
    transitions(t)
  }
}
