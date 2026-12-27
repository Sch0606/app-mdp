import { chromium } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile, link, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cadence, coupes, composer, court, signe } from './son.js'
import { animation } from './animation.js'
import { objets } from './objets.js'
import { feuillage } from './feuillage.js'

const lire = (nom, encodage) => readFile(new URL(nom,import.meta.url),encodage)
const options = Object.fromEntries(process.argv.slice(2).map(s => s.split('=')))
const largeur = Number(options['--largeur'] || 3840)
const sortie = resolve(options['--sortie'] || fileURLToPath(new URL('../renders/',import.meta.url)))
const poses = options['--poses']?.split(',').map(Number)
if (largeur % 32 || largeur<640 || largeur>3840 || !Number.isInteger(largeur))
  throw Error('Choisissez une largeur multiple de 32, entre 640 et 3840.')
if (poses?.some(f=>!Number.isInteger(f) || f<0 || f>=signe))
  throw Error('Numéro d’image incorrect.')
const nomImage = f => String(f).padStart(4,'0')+'.png'
const ffmpeg = process.env.FFMPEG || 'ffmpeg'
function encoder(...args) {
  const etat = spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-y',...args],{stdio:'inherit'})
  if (etat.error) throw etat.error
  if (etat.status) throw Error('Échec de l’encodage vidéo.')
}

async function sources() {
  const svg = await lire('../assets/clave.svg','utf8')
  const site = await lire('../../website/index.html','utf8')
  const icones = {}
  for (const nom of ['user','fingerprint','lock-keyhole','copy']) {
    const contenu = site.split('id="i-'+nom+'"')[1].split('</symbol>')[0]
    icones[nom] = [...contenu.matchAll(/<path [^>]*?\bd="([^"]+)"/g)].map(m=>m[1])
  }
  const fontes = await Promise.all([400,600,700].map(async poids => {
    const fichier = '../../src/assets/fonts/geist-sans-latin-'+poids+'-normal.woff2'
    return [poids,await lire(fichier,'base64')]
  }))
  return { coupes, trace:svg.match(/<path [^>]*?\bd="([^"]+)"/)[1], icones, fontes, largeur }
}

async function capture(dossier) {
  const navigateur = await chromium.launch({args:['--enable-gpu','--ignore-gpu-blocklist']})
  try {
    const page = await navigateur.newPage()
    page.on('console',m=>{ if (m.type()==='error') console.error(m.text()) })
    await page.addScriptTag({content:[animation,objets,feuillage].map(fn=>fn.toString()).join('\n')})
    await page.evaluate(async ressources => {
      for (const [poids,data] of ressources.fontes) {
        const fonte = new FontFace('Geist','url(data:font/woff2;base64,'+data+')',{weight:String(poids)})
        document.fonts.add(await fonte.load())
      }
      const c = document.createElement('canvas')
      c.width = ressources.largeur
      c.height = c.width * 9/16
      const dessiner = animation(c,ressources,objets,feuillage)
      window.imageClave = n => {
        dessiner(n,true)
        return c.toDataURL('image/png').split(',')[1]
      }
    },await sources())
    const liste = poses ?? Array.from({length:signe},(_,i)=>i)
    for (const n of liste) {
      // Mutualiser les deux poses fixes à la fin de la séquence.
      const fixe = n>=415 ? 415 : n>=354 && n<=382 ? 354 : n
      const fichier = join(dossier,nomImage(n))
      if (fixe!==n && !poses) {
        const modele = join(dossier,nomImage(fixe))
        await link(modele,fichier).catch(()=>copyFile(modele,fichier))
      } else {
        const png = await page.evaluate(i=>window.imageClave(i),n)
        await writeFile(fichier,Buffer.from(png,'base64'))
      }
      if (n%60===0 && !poses) console.log('Image',n,'/',signe)
    }
  } finally {
    await navigateur.close()
  }
}

function exporter(dossier,avecNom,largeurSortie) {
  const resolution = largeurSortie===3840?'4K':(largeurSortie*9/16)+'p'
  const fichier = 'Clave-Declic-'+(avecNom?'signature':'symbole')+'-'+resolution+'.mp4'
  const duree = (avecNom?signe:court)/cadence
  console.log('Encodage de',fichier)
  // Les deux éditions partagent le rendu jusqu’à la butée sonore.
  const fin = avecNom ? '' : 'trim=end_frame=382,tpad=stop_mode=clone:stop='+ (court-382) +','
  encoder('-framerate',String(cadence),'-i',join(dossier,'%04d.png'),
    '-f','s16le','-ar','48000','-ac','2','-i',join(dossier,'son.pcm'),
    '-t',String(duree),'-vf',fin+'scale='+largeurSortie+':-2:flags=lanczos:out_color_matrix=bt709,format=yuv420p',
    '-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709',
    '-c:v','libx264','-threads','10','-preset','fast','-crf','15','-g','120',
    '-c:a','aac','-b:a','320k','-movflags','+faststart',
    '-metadata','title=Clave — Déclic','-metadata:s:a:0','language=fra',join(sortie,fichier))
}

await mkdir(sortie,{recursive:true})
if (poses) {
  await capture(sortie)
} else {
  encoder('-version')
  const dossier = await mkdtemp(join(tmpdir(),'clave-declic-'))
  try {
    await writeFile(join(dossier,'son.pcm'),composer())
    await capture(dossier)
    for (const w of largeur===3840 ? [3840,1920] : [largeur]) {
      for (const avecNom of [false,true]) exporter(dossier,avecNom,w)
    }
  } finally {
    await rm(dossier,{recursive:true,force:true})
  }
}
