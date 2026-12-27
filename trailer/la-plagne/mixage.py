"""Calage et export de la maquette Clave à partir d’un enregistrement local autorisé."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

import numpy as np

DOSSIER=Path(__file__).resolve().parent
SORTIES=DOSSIER.parent/'renders'/'La-Plagne'
FILM=SORTIES/'Clave-La-Plagne.mp4'
DUREE=48.8
FORMATS={'.mp3','.wav','.aiff','.aif','.flac','.m4a','.aac','.ogg'}
PAS=0.005

def ffmpeg():
    exe=os.environ.get('FFMPEG') or shutil.which('ffmpeg')
    if exe:return exe
    try:
        from imageio_ffmpeg import get_ffmpeg_exe
        return get_ffmpeg_exe()
    except ImportError:
        pass
    # Utiliser l’exécutable déjà employé pour le rendu si son contenu est inchangé.
    cache=Path.home()/'AppData/Local/Temp/clave-film-01a269ca/pytools/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v9.0.2.exe'
    if cache.is_file():
        with cache.open('rb') as f:
            if hashlib.file_digest(f,'sha256').hexdigest()=='3256173f3f8bffd7df12227c68adf68025edb1832273a9530688a7bb1ed8edec':
                return str(cache)
    raise RuntimeError('FFmpeg est nécessaire. Installez FFmpeg ou le paquet Python imageio-ffmpeg.')

def choisir():
    import tkinter as tk
    from tkinter.filedialog import askopenfilename
    fenetre=tk.Tk()
    fenetre.withdraw()
    try:
        nom=askopenfilename(title='High Hopes — choisir un enregistrement autorisé pour le montage',
                          filetypes=[('Audio',' '.join('*'+x for x in sorted(FORMATS)))])
    finally:fenetre.destroy()
    return Path(nom) if nom else None

def niveaux(exe,audio):
    # Même fenêtre spectrale que pour les relevés. Un point toutes les 5 ms.
    p=subprocess.run([exe,'-nostdin','-v','error','-protocol_whitelist','file,pipe','-i',str(audio),
        '-map','0:a:0','-vn','-t','240','-ar','48000','-ac','1','-f','f32le','-'],
        check=True,stdout=subprocess.PIPE)
    x=np.frombuffer(p.stdout,dtype='<f4')
    if len(x)<47*48000:raise ValueError('Fichier trop court pour cet extrait.')
    fenetres=np.lib.stride_tricks.sliding_window_view(np.pad(x,(1024,0)),1024)[::240]
    enveloppe=np.blackman(1025)[:-1].astype(np.float32)
    y=np.empty((len(fenetres),3))
    for k in range(0,len(fenetres),512):
        puissance=abs(np.fft.rfft(fenetres[k:k+512]*enveloppe))**2
        for c,(g,d) in enumerate([(1,4),(4,52),(52,330)]):
            y[k:k+512,c]=10*np.log10(1e-9+puissance[:,g:d].sum(axis=1)/1024**2)
    return y

def aligner(energie,reperes):
    """Chercher le décalage commun à cinq passages, sans modifier le tempo."""
    temps=np.rint(reperes[:,0]/(1000*PAS)).astype(int)
    limite=len(energie)-round(47/PAS)
    if limite<1:raise ValueError('Extrait incomplet.')
    indices=np.arange(limite)
    resultats=[]
    for groupe in np.split(np.arange(len(temps)),np.where(np.diff(temps)>6)[0]+1):
        ref=reperes[groupe,1:]
        ref=(ref-ref.mean(axis=0))/np.maximum(.5,ref.std(axis=0))
        retards=temps[groupe]
        mesure=np.empty(limite)
        for k in range(0,limite,768):
            m=energie[indices[k:k+768,None]+retards]
            m-=m.mean(axis=1,keepdims=True)
            rms=np.sqrt(np.mean(m*m,axis=1))
            mesure[k:k+768]=np.mean(np.mean(m*ref,axis=1)/np.maximum(.5,rms),axis=1)
        resultats.append(mesure)
    courbes=np.asarray(resultats)
    total=courbes.mean(axis=0)
    pic=int(np.argmax(total))
    proches=np.sum(courbes[:,pic]>.38)
    concurrents=total[np.abs(indices-pic)>20]
    if total[pic]<.48 or proches<4 or (len(concurrents) and total[pic]-concurrents.max()<.07):
        raise ValueError('Les accents ne correspondent pas assez au clip. Vérifiez la version du titre. Aucun export créé.')
    return pic*PAS,float(total[pic])

def exporter(exe,film,audio,debut,sortie):
    mp4=sortie.with_suffix('.mp4')
    mp3=sortie.with_suffix('.mp3')
    if mp4.exists() or mp3.exists():raise FileExistsError('Ce montage existe déjà. Choisissez un autre nom de sortie.')
    entree=[exe,'-nostdin','-hide_banner','-nostats','-n','-i',str(film),'-protocol_whitelist','file,pipe','-i',str(audio)]
    filtre=(f'[1:a:0]aresample=48000,atrim=start={debut:.4f}:duration={DUREE},asetpts=PTS-STARTPTS,'
        'aformat=channel_layouts=stereo,afade=t=in:st=0:d=0.075,afade=t=out:st=47.1:d=1.7,'
        'apad=whole_dur=48.8')
    analyse=subprocess.run(entree+['-filter_complex',filtre+',ebur128=peak=true[m]','-map','[m]','-f','null','-'],
                           check=True,stderr=subprocess.PIPE)
    valeurs=re.findall(rb'I:\s*(-?\d+(?:\.\d+)?) LUFS',analyse.stderr)
    if not valeurs:raise ValueError('Impossible de mesurer le niveau sonore de l’extrait.')
    gain=-14.4-float(valeurs[-1])
    if not -30<=gain<=24:raise ValueError('Niveau sonore de l’extrait hors plage.')
    mix=(filtre+f',volume={gain:.2f}dB[m];[0:a:0][m]amix=inputs=2:duration=first:normalize=0,'
         'alimiter=limit=0.82:attack=5:release=90:level=0:latency=1,atrim=duration=48.8,asplit=2[vson][son]')
    credit=('Maquette privée. High Hopes — Panic! At The Disco. Belle Plagne view, Weldon Kennedy, '
            'CC BY 2.0, recadrage et étalonnage. https://commons.wikimedia.org/wiki/File:Belle_Plagne_view_(8326372788).jpg '
            '| https://creativecommons.org/licenses/by/2.0/')
    with tempfile.TemporaryDirectory(prefix='Mixage-La-Plagne-') as tmp:
        video=Path(tmp)/mp4.name
        son=Path(tmp)/mp3.name
        subprocess.run(entree+['-v','error','-filter_complex',mix,'-map','0:v:0','-map','[vson]',
            '-c:v','copy','-c:a','aac','-b:a','320k','-movflags','+faststart',
            '-metadata','comment='+credit,'-metadata','title=Retenez ce virage — La Plagne × Clave',str(video),
            '-map','[son]','-map_metadata','-1','-c:a','libmp3lame','-b:a','320k',
            '-metadata','title=Retenez ce virage — mixage de la maquette',str(son)],check=True)
        for src,dst in [(video,mp4),(son,mp3)]:
            with src.open('rb') as f,dst.open('xb') as g:shutil.copyfileobj(f,g)
    return mp4,mp3

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fichier',nargs='?',type=Path)
    parser.add_argument('--sortie',type=Path,default=SORTIES/'Clave-La-Plagne-High-Hopes')
    args=parser.parse_args()
    source=args.fichier or choisir()
    if not source:return
    if not source.is_file() or source.suffix.lower() not in FORMATS:raise ValueError('Sélectionnez un fichier audio local.')
    exe=ffmpeg()
    print('Recherche du refrain et des accents…',flush=True)
    grille=np.loadtxt(DOSSIER/'reperes.csv',skiprows=1,delimiter=';')
    debut,score=aligner(niveaux(exe,source.resolve()),grille)
    print(f'Point d’entrée à {debut:.3f} s. Corrélation mesurée {score:.2f}. Mixage en cours…',flush=True)
    for fichier in exporter(exe,FILM,source.resolve(),debut,args.sortie):print(fichier)

if __name__=='__main__':
    try:main()
    except (ValueError,RuntimeError,OSError,subprocess.CalledProcessError) as e:
        print('Export interrompu.',e,file=sys.stderr)
        sys.exit(1)
