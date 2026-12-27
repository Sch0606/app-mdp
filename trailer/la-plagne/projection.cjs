// Projection privée sur deux fenêtres. La page YouTube demeure autonome.
// Seule son horloge pilote la lecture du fichier local.
const {chromium}=require('@playwright/test')
const {pathToFileURL}=require('node:url')
const path=require('node:path')
const {setTimeout:attendre}=require('node:timers/promises')
const debut=146.062
const id='IPXIgEAGe4U'
const officiel='https://www.youtube.com/watch?v='+id+'&t=143s'
const controle=process.argv.includes('--controle')
const interactions=controle&&process.argv.includes('--interactions')

async function ouvrirNavigateur(){
  for(const channel of ['chrome','msedge']){
    try{
      return await chromium.launch({channel,headless:controle,args:controle?['--mute-audio']:[]})
    }catch(err){
      if(channel==='msedge')throw new Error('Google Chrome ou Microsoft Edge est nécessaire à la projection.',{cause:err})
    }
  }
}

async function horloge(page){
  const u=new URL(page.url())
  if(u.origin!=='https://www.youtube.com'||u.pathname!=='/watch'||u.searchParams.get('v')!==id)return null
  return page.evaluate(debut=>{
    const v=document.querySelector('video')
    // Exclure les autres lectures, y compris les annonces avant le clip.
    if(!v||!(v.duration>196&&v.duration<197)||v.readyState<1||
      document.querySelector('.ad-showing,.ad-interrupting'))return null
    return {position:v.currentTime-debut,lecture:!v.paused&&!v.seeking&&v.readyState>=3,
      vitesse:v.playbackRate,muet:v.muted||v.volume===0,horloge:performance.timeOrigin+performance.now()}
  },debut)
}

async function projection(){
  const navigateur=await ouvrirNavigateur()
  const contexte=await navigateur.newContext({locale:'fr-FR',viewport:controle?{width:1280,height:800}:null})
  const salle=await contexte.newPage()
  let clip,actif=false,chargement=false,arret=false
  salle.on('close',()=>{arret=true})
  const erreurs=[]
  salle.on('pageerror',err=>{erreurs.push(err.message);console.error(err.message)})
  const fichier=pathToFileURL(path.resolve(__dirname,'projection.html')).href
  await salle.exposeFunction('lancerProjection',async()=>{
    if(chargement||salle.url()!==fichier)return
    chargement=true
    actif=false
    try{
      if(!clip||clip.isClosed()){
        const {w,h}=await salle.evaluate(()=>({w:screen.availWidth,h:screen.availHeight}))
        const gauche=Math.max(500,Math.round(w*.65))
        const droite=Math.max(390,w-gauche)
        if(!controle){
          const session=await contexte.newCDPSession(salle)
          try{
            const {windowId}=await session.send('Browser.getWindowForTarget')
            await session.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'normal'}})
            await session.send('Browser.setWindowBounds',{windowId,bounds:{left:0,top:0,width:gauche,height:h}})
          }finally{await session.detach()}
        }
        const evenement=salle.waitForEvent('popup',{timeout:6000})
        await salle.evaluate(options=>{window.open('about:blank','ClipYouTube',options)},
          'popup=yes,width='+droite+',height='+(h-85)+',left='+gauche+',top=0,resizable=yes')
        clip=await evenement
      }
      await clip.bringToFront()
      try{
        await clip.goto(officiel,{waitUntil:'domcontentloaded',timeout:35000})
      }catch(e){
        if(!e.message.includes('ERR_ABORTED')||clip.url()==='about:blank')throw e
      }
      actif=true
    }finally{chargement=false}
  })
  try{
    await salle.goto(fichier)
    if(controle){
      await salle.waitForFunction(()=>document.querySelector('video').readyState>=2)
      if(process.env.LP_RUSHES)await salle.screenshot({path:path.join(process.env.LP_RUSHES,'projection.jpg')})
      await salle.locator('#ouvrir').click()
      for(let j=0;j<400&&(!actif||chargement);j++)await attendre(100)
      if(!actif)throw Error('Échec de l’ouverture du clip')
      console.log(await clip.title())
    }
    const origine=Date.now(),mesures=[]
    let dernier=-1,derniereMesure=0,reprises=0,prochainEssai=0,fin=false,refus=false
    let phase=0,instant=0
    while(!arret&&navigateur.isConnected()){
      if(controle&&Date.now()-origine>90000)throw Error('La projection de contrôle a dépassé 90 s.')
      if(!actif||chargement){await attendre(100);continue}
      if(clip.isClosed()){
        actif=false
        await salle.evaluate(()=>window.arreterProjection('La fenêtre YouTube a été fermée.'))
        continue
      }
      const ref=await horloge(clip).catch(()=>null)
      if(controle&&Date.now()-origine>1800&&Date.now()>prochainEssai){
        prochainEssai=Date.now()+1500
        // Ce choix n’est appliqué qu’au profil jetable du test automatisé.
        const bouton=clip.locator('[role="dialog"] button:visible').filter({hasText:/tout refuser|refuser tout|reject all/i}).first()
        if(!refus&&await bouton.isVisible()){
          await bouton.click({timeout:4000})
          refus=true
          console.log('Contrôle sans cookies facultatifs')
          continue
        }
        if(ref&&!ref.lecture&&ref.position<0&&Date.now()-origine>4500){
          const lecture=clip.locator('.ytp-play-button').first()
          if(await lecture.isVisible()&&await clip.locator('video').first().evaluate(v=>v.paused))await lecture.click({timeout:4000})
        }
        if(!ref)console.log('Attente',await clip.title(),await clip.locator('video').first().evaluate(v=>[v.duration,v.paused,v.currentTime],null,{timeout:500}).catch(()=>[]))
      }
      const resultat=await salle.evaluate(r=>window.suivre(r),ref)
      if(interactions&&resultat&&!resultat.fin){
        const bouton=clip.locator('.ytp-play-button').first()
        if(phase===0&&resultat.cible>=5){
          await bouton.click({timeout:3000})
          instant=Date.now()
          phase=1
        }else if(phase===1&&Date.now()-instant>1000){
          if(!resultat.pause||Math.abs(resultat.delta)>.03)throw Error('Pause non suivie')
          console.log('Pause suivie',Math.round(resultat.delta*1000),'ms')
          await bouton.click({timeout:3000})
          phase=2
        }else if(phase===2&&resultat.cible>7&&resultat.lecture){
          await clip.locator('#movie_player').press('ArrowLeft')
          instant=Date.now()
          phase=3
        }else if(phase===3&&Date.now()-instant>2100){
          if(resultat.cible>5.8||resultat.pause||Math.abs(resultat.delta)>.04)throw Error('Retour non suivi '+JSON.stringify(resultat))
          console.log('Retour de cinq secondes suivi',Math.round(resultat.delta*1000),'ms')
          phase=4
        }
      }
      if(resultat?.fin){
        fin=true
        actif=false
        if(controle)break
      }else if(controle&&resultat){
        const {cible,delta,pause,recale,lecture,muet}=resultat
        reprises=resultat.reprises
        if(lecture&&!recale&&!pause&&cible>.30)mesures.push(Math.abs(delta)*1000)
        if(cible>=dernier+3||dernier===-1){
          dernier=cible
          console.log({film:+cible.toFixed(3),ecartMs:Math.round(delta*1000),pause,muet,reprises})
        }
        derniereMesure=cible
      }
      await attendre(ref?.lecture?14:95)
    }
    if(controle){
      mesures.sort((a,b)=>a-b)
      const pct=p=>Math.round(mesures[Math.floor((mesures.length-1)*p)])
      const bilan={fin,dernier:derniereMesure,n:mesures.length,mediane:pct(.50),p95:pct(.95),max:pct(1),reprises,erreurs}
      console.log(bilan)
      if(!fin||derniereMesure<48.6||mesures.length<500||pct(.95)>40||erreurs.length||interactions&&phase!==4)throw Error('Synchronisation à revoir.')
    }
  }catch(err){
    if(!salle.isClosed()||controle)throw err
  }finally{await navigateur.close()}
}

projection().catch(err=>{
  console.error('Projection interrompue.',err.message)
  process.exitCode=1
})
