// Coordonnées de composition en points Full HD, origine au centre du symbole.
export function animation(canvas, ressources, objets, feuillage) {
  const { coupes, trace } = ressources
  const g = canvas.getContext('2d', {alpha:false})
  const echelle = canvas.width / 1920
  const PI = Math.PI, tour = 2*PI
  const noir = '#131416', lait = '#f9f7ef', blanc = '#ffffff'
  const tons = ['#25af76','#ffbe1b','#ff7928','#fa364b','#aa48a8','#129ed9']
  const cle = new Path2D(trace)
  const borne = x => Math.max(0,Math.min(x,1))
  const doux = x => borne(x)**2 * (3 - 2*borne(x))
  const fond = couleur => {
    g.fillStyle = couleur
    g.fillRect(-960,-540,1920,1080)
  }
  function degrade(y1,y2,a,b) {
    const grad = g.createLinearGradient(0,y1,0,y2)
    grad.addColorStop(0,a)
    grad.addColorStop(1,b)
    return grad
  }
  function enPlace(x,y,angle,dessin) {
    g.save()
    g.translate(x,y)
    g.rotate(angle)
    dessin()
    g.restore()
  }
  function cercle(x,y,r,couleur) {
    g.fillStyle = couleur
    g.beginPath()
    g.arc(x,y,r,0,tour)
    g.fill()
  }
  function ligne(d,largeur,couleur,bout='round') {
    g.strokeStyle = couleur
    g.lineCap = bout
    g.lineWidth = largeur
    g.stroke(typeof d === 'string' ? new Path2D(d) : d)
  }
  function marque(couleur=noir, taille=122, x=0, y=0) {
    g.save()
    g.translate(x,y)
    g.scale(taille/348,taille/348)
    g.translate(-254,-256)
    if (couleur === tons) {
      // Un fond plein empêche tout liseré entre les aplats de couleur.
      const rayures = g.createLinearGradient(0,82,0,430)
      tons.forEach((c,i) => {
        rayures.addColorStop(i/6,c)
        rayures.addColorStop((i+1)/6,c)
      })
      g.fillStyle = rayures
    } else g.fillStyle = couleur
    g.fill(cle)
    g.restore()
  }
  function texte(mot,x,y,taille,couleur,graisse=600,align='center',approche=-.052) {
    g.font = graisse + ' ' + taille+'px Geist'
    g.letterSpacing = (taille * approche) + 'px'
    g.textAlign = align
    g.textBaseline = 'alphabetic'
    g.fillStyle = couleur
    g.fillText(mot,x,y + .358*taille)
  }
  function vague(u) {
    fond(lait)
    for (const sens of [-1,1]) enPlace(0,0,0,() => {
      g.scale(sens,sens)
      for (let i=0;i<6;i++) {
        const d = new Path2D()
        const h = (i-2.5)*20.3
        const pic = 134 + i*38 - u*68
        d.moveTo(94,h)
        d.bezierCurveTo(365,h,375,pic,648,pic)
        d.bezierCurveTo(823,pic,912,pic-100,1050,pic-246)
        ligne(d,20.8,tons[sens>0?i:5-i],'butt')
      }
    })
    marque(tons)
  }

  function cadran(u,sombre) {
    fond(sombre ? '#06070b':'#eaf4fe')
    const r = sombre ? 360 : 314
    const n = sombre ? 120 : 180
    for (let i=0;i<n;i++) enPlace(0,0,(i/n)*tour + (1-u)*.13,() => {
      const h = i%10 === 0 ? 34 : i%5 === 0 ? 19 : 10
      g.fillStyle = sombre ? '#8a8e97':'#6393c3'
      g.fillRect(-.85,-r-h,1.7,h)
    })
    if (sombre) {
      const accents = ['#ff2856','#a5fa2f','#14ebc5']
      accents.forEach((c,i)=>{
        const arc = new Path2D()
        const rayon = 306-i*70
        const a = -PI/2 + i*.13
        arc.arc(0,0,rayon,a,a+tour)
        ligne(arc,58,c+'35')
        const etat = new Path2D()
        etat.arc(0,0,rayon,a,a+tour*(.91-.125*i-.19*(1-u)))
        ligne(etat,58,c)
      })
      marque(blanc)
    } else {
      for (const rayon of [244,253,316,356]) {
        const d = new Path2D()
        d.arc(0,0,rayon,0,tour)
        ligne(d,1.4,'#6497c0')
      }
      for (let i=0;i<12;i++) enPlace(0,0,i*PI/6+.13*(1-u),()=>{
        texte(String(i*5).padStart(2,'0'),0,-284,30,'#2074b8',400)
      })
      marque('#1077c6')
    }
  }

  function colonne(mots,u) {
    fond('#f5f5f6')
    const n = mots.length/2
    const inter = n===3 ? 124 : 100
    mots.forEach((mot,i)=>{
      const rang = i < n ? i-n : i-n+1
      const y = inter*rang + Math.sign(rang)*((n===3?0:12)+12*(1-u))
      const opacite = .55+.45*(Math.abs(rang)-1)/(n-1)
      g.globalAlpha = opacite
      texte(mot,-60,y,n===3 ? 72 : 62,noir,600,'left')
    })
    g.globalAlpha = 1
    marque()
  }
  function double(mot,taille,u) {
    const grand = mot === 'Clave'
    fond(grand ? '#f5f2ee' : '#d8eaf6')
    const ecart = (grand?356:318) + 52*(1-u)
    for (const sens of [-1,1]) {
      texte(mot,0,sens*ecart,taille,grand?'#b9b8b8':'#131e29',700)
      if (grand) {
        g.fillStyle = '#d6d4d1'
        g.fillRect(-960,80*sens,1920,2)
      }
    }
    marque()
  }

  function petales(u) {
    fond(blanc)
    const fleur = ['#4faff9','#2dd999','#93dd39','#ffdc28','#ff8327','#ff4844','#ec429e','#9f5edf']
    for (let i=0;i<8;i++) enPlace(0,0,i*PI/4 + .20*u,()=>{
      g.globalAlpha = .78
      g.fillStyle = fleur[i]
      g.beginPath()
      g.ellipse(0,-242+20*(1-u),87,151,.23,0,tour)
      g.fill()
    })
    marque()
  }

  function filigrane(u) {
    fond('#eff7fc')
    for (let i=0;i<66;i++) {
      const d = new Path2D()
      for (let j=0;j<=360;j++) {
        const a = j * PI/180
        const r = (105+i*17+18*u) * (1+.075*Math.sin(3*a+.038*i)+.045*Math.cos(5*a))
        const x = r*Math.cos(a) + 30*Math.sin(a*2)
        const y = r*Math.sin(a)
        if (!j) d.moveTo(x,y)
        else d.lineTo(x,y)
      }
      d.closePath()
      ligne(d,1.32,'#80aacc')
    }
    marque('#1c3e54')
  }

  function clavier(u) {
    fond('#f1efeb')
    const espace = 268+12*(1-u)
    for (const [i,icone] of ['user','fingerprint','cle','lock-keyhole','copy'].entries()) {
      if (icone === 'cle') continue
      enPlace((i-2)*espace,0,0,()=>{
        g.scale(5.6,5.6)
        g.translate(-12,-12)
        g.fillStyle = i===0 || i===4 ? '#cfcdc8' : '#93938f'
        for (const path of ressources.icones[icone]) g.fill(new Path2D(path),'evenodd')
        if (icone==='user') cercle(12,6,4,g.fillStyle)
      })
    }
    marque()
  }
  function onde(t) {
    fond('#11060d')
    const grad = degrade(-362,335,'#ff93b9','#fa1037')
    for (let i=-53;i<=53;i++) {
      if (Math.abs(i)<5) continue
      const x = i*18.6
      const a = i - 6*t
      const son = .34 + .66*Math.cos(.18*a+.5)**2
      const gain = Math.abs(Math.sin(.083*a+.8))**3
      const h = 12 + 370 * son * gain + 48*Math.sin(1.05*a)**2
      const d = new Path2D()
      d.moveTo(x,-h)
      d.lineTo(x,h)
      ligne(d,11,grad)
    }
    marque(blanc)
  }
  function tunnel(t) {
    fond('#f2fbd2')
    for (let i=0;i<46;i++) {
      const x = i+1.35*t
      const r = 99 + x*21.4
      enPlace(0,0,.00115*x*(1-t),()=>{
        const d = new Path2D()
        d.roundRect(-r,-r,r*2,r*2,r*.27)
        ligne(d,1.65,'#8ba049')
      })
    }
    marque('#293707')
  }
  function branches(t) {
    fond('#fbf8ee')
    for (let i=0;i<6;i++) enPlace(0,0,(i+.50)*PI/3-.16*(1-t),()=>{
      const d = new Path2D()
      d.moveTo(109,0)
      d.bezierCurveTo(360,0,359,-288,670,-288)
      d.bezierCurveTo(829,-288,997,-238,1160,-236)
      ligne(d,26,tons[(i+5)%6])
    })
    marque()
  }
  function convergence(t,u) {
    fond('#fbf7f2')
    const retrait = borne((t-.674)/.298)
    const longueur = 1-retrait**2
    const couleurs = [[0,2,4],[1,3,5]]
    if (longueur>0) for (const j of [0,1]) enPlace(0,0,0,()=>{
      g.scale(j ? 1 : -1,1)
      for (let i=0;i<3;i++) {
        const d = new Path2D()
        const y = (i-1)*408
        const h = (i-1) * (54+24*(1-u))
        const detente = (j===0?1:-1)*10*(1-u)
        d.moveTo(110,h+detente)
        d.bezierCurveTo(433,h+detente,487,y,828,y)
        d.lineTo(996,y)
        g.setLineDash([1025*longueur,2100])
        ligne(d,20,tons[couleurs[j][i]])
        g.setLineDash([])
      }
    })
    marque(tons)
  }

  // La découpe de la clé tient lieu d’initiale dans la signature typographique.
  function nom(couleur,x=0,y=0,u=1) {
    marque(couleur,122,x,y)
    g.save()
    g.globalAlpha = u
    texte('lave',x+61+(1-u)*21,y-2,168,couleur,700,'left',-.036)
    g.restore()
  }
  function fin(f,avecNom) {
    fond('#000000')
    if (!avecNom) return marque(blanc)
    const p = doux((f-382)/21)
    nom(blanc,-166*p,-39*p,doux((f-386)/17))
    if (p>0) {
      g.globalAlpha = doux((f-393)/21)
      texte('Vos mots de passe restent chez vous.',0,90+16*(1-g.globalAlpha),
        48,'#a2efd2',400,'center',-.035)
    }
  }
  const produit = objets(canvas.width)
  let jardin
  return function dessiner(f,avecNom=false) {
    const i = coupes.findLastIndex(x => x<=f)
    const plan = coupes[i]
    const t = (f-plan)/((coupes[i+1] ?? 422)-plan-1)
    const u = 1-(1-t)**3
    g.save()
    g.setTransform(echelle,0,0,echelle,canvas.width/2,canvas.height/2)
    switch (plan) {
      case 0: vague(t); break
      case 4:
        fond('#f9faf9')
        for (let j=0;j<4;j++) enPlace(0,0,j*PI/2,()=>{
          const y = -82 - (1-u)*12
          g.fillStyle = degrade(y-43,y,'#fafafa00','#e6e8e9')
          g.fillRect(-960,y-43,1920,43)
          g.fillStyle = blanc
          g.fillRect(-960,y,1920,4)
        })
        marque()
        break
      case 8:
        fond(lait)
        g.font = 'italic 155px "Edwardian Script ITC", "Times New Roman", serif'
        g.textAlign = 'right'
        g.fillStyle = noir
        g.fillText('bonjour',-95,39)
        marque(tons)
        break
      case 12:
        fond('#fbfbfb')
        nom(noir)
        break
      case 16:
        fond('#fff7ef')
        for (let j=0;j<24;j++) {
          const d = new Path2D()
          d.arc(0,0,105+j*22,.24+u*.36,tour-.24-u*.36)
          ligne(d,2.4,tons[j%6])
        }
        marque()
        break
      case 20: cadran(u,false); break
      case 24:
        fond('#eeede4')
        for (let y=-19;y<=19;y++) for (let x=-34;x<=34;x++) {
          const px = 31*x + (y%2)*15.5, py = 31*y
          if (px*px+py*py>102**2) cercle(px,py,4.2+1.6*Math.sin(x+y*.4+u),'#a8a99d')
        }
        marque()
        break
      case 28:
        fond('#f6f5f0')
        for (let i=-5;i<=5;i++) for (let j=-3;j<=3;j++) {
          if (i || j) marque(tons[(i+2*j+12)%6],34,190*i,190*j)
        }
        marque()
        break
      case 32:
        fond('#f7f7f7')
        texte('Perso',-99,0,101,'#646567',600,'right')
        texte('Pro',99,0,101,noir,600,'left')
        marque()
        break
      case 38:
        fond('#f9fcff')
        for (let j=0;j<61;j++) {
          const d = new Path2D()
          const y = (j-30)*4.6
          d.moveTo(-977,y-251)
          d.bezierCurveTo(-563,y+280,-385+u*100,y-343,-123+u*100,y-343)
          d.bezierCurveTo(171,y-343,351,y+527,990,y+197)
          ligne(d,1.65,'#7f92ee')
        }
        marque()
        break
      case 44: double('Clé',451,u); break
      case 50: petales(u); break
      case 58: clavier(u); break
      case 66: filigrane(u); break
      case 74: case 116: case 130: case 196:
        g.drawImage(produit(plan,t),-960,-540,1920,1080)
        if (plan===74) marque('#456373')
        else if (plan===196) marque('#48521b')
        else marque(blanc)
        break
      case 84: colonne(['Coffre','Favoris','Dossiers','Notes','Codes','Partage'],u); break
      case 94: fond('#101013'); nom(blanc); break
      case 104: cadran(u,true); break
      case 144: fond(degrade(-540,540,'#fa5c62','#f00037')); nom(blanc); break
      case 160: onde(t); break
      case 178: double('Clave',626,u); break
      case 218: tunnel(u); break
      case 240:
        jardin ??= feuillage(canvas.width)
        g.drawImage(jardin(t),-960,-540,1920,1080)
        marque(blanc)
        break
      case 266: branches(u); break
      case 292:
        colonne(['Générer','Enregistrer','Classer','Retrouver','Copier','Remplir','Partager','Verrouiller'],u)
        break
      case 322: convergence(t,u); break
      case 354: fin(f,avecNom); break
    }
    g.restore()
  }
}
