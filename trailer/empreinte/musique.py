"""Empreinte. Partition à 120 BPM, synthèse des gestes et mixage stéréo.

python musique.py instruments dossier_de_sortie
"""
from functools import lru_cache
from pathlib import Path
import sys
import warnings

import numpy as np
from scipy import signal
from scipy.io import wavfile

banque, sortie = map(Path, sys.argv[1:3])
sortie.mkdir(exist_ok=True, parents=True)
rng = np.random.default_rng(81527)
sr = 48000
longueur = 30 * sr
tau = np.pi * 2
jeu, nappe, rythme, sub, bruitage = [np.zeros((longueur, 2)) for _ in range(5)]


def axe(duree):
    return np.arange(round(sr * duree)) / sr


def fq(note):
    return 440 * 2**((note - 69) / 12)


def enveloppe(t, attaque, chute):
    return (np.sin(np.clip(t/attaque, 0, 1)*np.pi/2)
            * np.sin(np.clip((t[-1]-t)/chute, 0, 1)*np.pi/2))**2


def filtre(x, bas, haut):
    return signal.sosfilt(signal.butter(2, (bas, haut), 'bandpass', fs=sr, output='sos'), x, axis=0)


def souffle(t, bas, haut):
    n = filtre(rng.standard_normal(len(t)), bas, haut)
    return n / np.std(n)


def place(piste, debut, x, gain, panoramique=0):
    i = round(sr * debut)
    if i < 0:
        x, i = x[-i:], 0
    n = min(len(x), longueur-i)
    if n <= 0:
        return
    x = x[:n] if x.ndim == 2 else x[:n, None]
    p = panoramique if np.isscalar(panoramique) else panoramique[:n, None]
    piste[i:i+n] += x * np.sqrt(1 + p*np.array([-1, 1])) * gain


# Échantillons VSCO 2 CE, licence CC0. Les hauteurs des cordes sont
# numérotées une octave plus bas dans les noms de fichier de cette banque.
prises = {
    'piano': ('UR1_{}_pp_RR1', {43:'G2',48:'C3',55:'G3',60:'C4',67:'G4',72:'C5',79:'G5'}),
    'alto': ('Violas_spic_{}_v2_rr1', {52:'E2',55:'G2',59:'B2',62:'D3',65:'F3'}),
    'violon': ('VlnEns_susVib_{}_v1', {59:'B2',62:'D3',66:'F#3',69:'A3',72:'C4',76:'E4'}),
    'cello': ('susvib_{}_v1_1', {43:'G1',47:'B1',50:'D2',53:'F2'})
}


@lru_cache(maxsize=24)
def son(instrument, hauteur):
    patron, gamme = prises[instrument]
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', wavfile.WavFileWarning)
        vitesse, x = wavfile.read(banque / (patron.format(gamme[hauteur]) + '.wav'))
    x = x[:vitesse*5].astype(float)
    if x.ndim == 1:
        x = np.stack((x, x), axis=1)
    x = x / np.abs(x).max()
    attaque = np.argmax(abs(x).max(axis=1) > .052)
    x = x[max(0, attaque-int(.009*vitesse)):]
    x = signal.resample_poly(x, sr, vitesse, axis=0)
    x = filtre(x, 65, 6300 if instrument=='alto' else 4850)
    ref = x[:sr//4]
    return (x*.74+x[:, ::-1]*.26) * .27 / np.sqrt(np.mean(ref**2))


def joue(instrument, debut, note, duree, gain, pan=0, inverse=False):
    base = min(prises[instrument][1], key=lambda k: abs(k-note))
    x = son(instrument, base)
    vitesse = 2**((note-base)/12)
    t = axe(min(duree, (len(x)-2) / vitesse / sr))
    positions = t*sr*vitesse
    i = positions.astype(int)
    a = (positions-i)[:, None]
    lie = instrument in ('violon', 'cello')
    y = (1-a)*x[i] + a*x[i+1]
    y *= enveloppe(t, .228 if lie else .003, min(duree*.59, .54 if lie else .32))[:, None]
    place(nappe if lie else jeu, debut, y[::-1] if inverse else y, gain, pan)


def perle(debut, note, duree, gain, pan=0):
    t = axe(duree)
    p = tau * fq(note)*t
    phase = p + .79*np.exp(-17*t)*np.sin(2.003*p)
    x = np.sin(phase)+.28*np.exp(-7*t)*np.sin(3.008*p)+.075*np.sin(4.01*p)
    x *= enveloppe(t, .0028, .13) * np.exp(-5*t/duree)
    place(jeu, debut, x, gain, pan)


def basse(debut, note, duree, gain):
    t = axe(duree)
    p = tau*fq(note)*t+.57*(1-np.exp(-58*t))
    x = np.sin(p)+.33*np.sin(2*p)+.21*np.sin(3*p)*np.exp(-7*t)+.07*np.sin(4*p)
    place(sub, debut, np.tanh(x*1.1)*enveloppe(t, .021, min(.107, duree*.6)), gain)


def pulsation(debut, gain=1):
    t = axe(.329)
    p = tau*(51*t+1.68*(1-np.exp(-53*t))+.29*(1-np.exp(-315*t)))
    x = np.tanh(1.61*np.sin(p))*np.exp(-12*t)
    place(rythme, debut, x*enveloppe(t,.0013,.062),gain*.57)


def frappe(debut, gain=1):
    t = axe(.19)
    x = souffle(t,810,8700)*.44*np.exp(-29*t)+np.sin(tau*t*208)*np.exp(-35*t)
    for decalage in (0, .009, .017):
        x += .21*souffle(t,1500,5900)*np.exp(-106*abs(t-decalage))
    place(rythme,debut,x*enveloppe(t,.0009,.055),.225*gain,.12)


def air(debut, duree, gain, pan, bas=390, haut=4300):
    t = axe(duree)
    x = souffle(t,bas,haut) + .42*souffle(t,100,710)
    place(bruitage, debut, x*enveloppe(t,duree*.69,duree*.4), gain*.68, (t/duree*2-1)*pan)


def cran(debut, freq, gain, pan):
    t = axe(.096)
    p = tau * freq*t
    x = np.sin(p)*np.exp(-102*t)+.69*np.sin(1.58*p)*np.exp(-157*t)
    x += souffle(t, 1700, 11000)*.42*np.exp(-244*t)
    place(bruitage, debut, x*enveloppe(t,.0005,.02), gain, pan)


# Les quatre premières mesures présentent le thème, puis les contretemps
# passent des cordes à la percussion et reviennent au clavier pour la signature.
harmonie = [
    (29,[53,57,60,64,67]), (36,[52,55,59,62,67]),
    (33,[52,55,60,64,71]), (31,[53,57,60,62,67]),
    (29,[53,57,60,64,67]), (28,[52,55,59,62,67]),
    (33,[52,55,60,64,71]), (31,[50,55,59,62,69]),
    (29,[53,57,60,64,67]), (36,[52,55,59,62,67]),
    (26,[50,53,57,60,64]), (33,[52,55,60,64,67]),
    (31,[53,57,60,62,67]), (29,[53,57,60,64,67]),
    (36,[52,55,60,62,67])
]
for m,(fond,accord) in enumerate(harmonie):
    a=2*m
    nuance=[.70,.96,.85,.82,1,.86,.54,1,.96,.88,.61,.77,.94,1,.73][m]
    for j,n in enumerate(accord):
        joue('piano',a+.009*j,n,2.77 if m>9 else 1.77,.172*nuance,-.43+j*.181)
        if m in (0,3,4,8,10,11,12,13,14):
            t=axe(2.88)
            for cote in (-1,1):
                p=tau*t*fq(n)*(1+cote*.0017)
                y=np.sin(p+.08*np.sin(t*7+j))+.20*np.cos(2*p)+.11*np.sin(3*p)
                place(nappe,a-.22,y*enveloppe(t,.62,.75),.017*nuance,cote*.83)
    joue('piano',a+.012,fond+12,2.1,.186*nuance,-.28)
    if m in (0,3,8,10,11,12,13,14):
        joue('cello',a-.109,fond+12,2.68,.105*nuance,-.26)
        joue('violon',a-.127,accord[-1],2.65,.066*nuance,.31)
        joue('violon',a+.05,accord[-2]+12,2.47,.035*nuance,-.55)
    if m in (1,2,4,5,7,8,9):
        for j,q in enumerate([0,.381,.762,1.251,1.628]):
            if m==5 and q>1: continue
            joue('alto',a+q,accord[[0,2,3,1,2][j]],.37,.218*nuance,(-1)**j*.32)
            if j in (0,2,4):
                joue('alto',a+q+.012,accord[1],.29,.115*nuance,.44)
    if m in (1,2,4,5,7,8,9,12):
        for offset,taille,transpose in [(0,.33,0),(.381,.188,12),(.75,.43,0),(1.38,.26,7),(1.75,.175,12)]:
            if m==5 and offset>1.0: continue
            basse(a+offset,fond+transpose,taille,.244*nuance)
        for q in (0,.75,1.375):
            if m!=5 or q<1: pulsation(a+q,nuance)
        for q in (.503,1.512):
            if m!=5 or q<1: frappe(a+q,.82*nuance)
        for j in range(8):
            if m==5 and j>=5: continue
            t=axe(.11 if j%2 else .06)
            x=souffle(t,6800,15000)*np.exp(-t*(37 if j%2 else 83))
            place(rythme,a+j*.25+.014*(j%2),x*enveloppe(t,.002,.033),(.038 if j%2 else .017),.28*(-1)**j)
    else:
        basse(a,fond,1.95 if m>9 else 1.42,.202*nuance)
        pulsation(a,.59*nuance)

# Signature en trois notes. Une réponse plus légère passe dans l’autre canal.
motif=[(0,72),(.375,76),(.75,79),(1.5,81),(2,79),(2.76,74),(3.25,71),
       (4,72),(4.38,76),(4.75,79),(5.25,83),(6,79),(6.75,74),(7,72),
       (8,76),(8.38,79),(8.75,81),(9.5,76),(10,74),(10.75,71),(11.49,79),
       (12.50,76),(13,72),(13.75,76),(14,74),(14.63,79),(15.5,83),
       (16,81),(16.38,79),(16.75,76),(17.5,72),(18.04,79),(18.76,74),
       (19.57,76),(20.5,69),(21.5,72),(22,76),(23.5,79),(24,77),
       (24.75,74),(25.5,72),(26,72),(26.375,76),(26.75,79),(27.5,84),(28,79)]
for j,(a,n) in enumerate(motif):
    volume=.099 if a<5 or 11<a<16 else .128
    perle(a,n,1.11 if a<20 else 1.85,volume,.21*(-1)**j)
    perle(a+.245,n,.59,volume*.195,-.55*(-1)**j)
    if a%1==0 or a>=26:
        joue('piano',a+.008,n,1.43,.176,-.13)
for a,n in ((1.5,72),(5.99,76),(7.98,72),(12.51,76),(16,81),(20.49,76),(26,79)):
    joue('piano',a-.73,n,.72,.127,.21,True)

# Matières synchronisées avec le déplacement des lettres, les rouleaux,
# la sélection de l’extension et le passage des sillons sous la lumière.
for a,d,g,p in [(0,1.24,.037,.73),(1.14,.67,.044,-.75),(3.19,.78,.055,.69),
                (5.23,.86,.077,-.81),(6.49,.86,.038,.72),(7.72,.84,.056,-.68),
                (9.78,.93,.049,.65),(12.09,.77,.063,-.85),(15.53,.81,.047,.79),
                (16.15,.85,.031,.78),(18,.51,.035,-.4),(20,.93,.064,-.85),
                (23.55,1.16,.031,.52),(25.16,1.32,.066,.72),(26.8,.82,.039,-.66)]:
    air(a,d,g,p)
for a in [11.49,18.05,19.55]:
    cran(a-.016,1430,.185,.27)
    cran(a,680,.306,.32)
    perle(a+.074,88,.62,.075,.22)
for j in range(9):
    cran(.94+j*.084,680+111*j,.085,j*.166-.66)
for depart in [12.87,13.83,14.73]:
    for j in range(10):
        cran(depart+.47*(j/10)**1.39,684+72*j,.112,.13*j-.65)
for j in range(12):
    cran(15.51+j*.024,1480+42*j,.068,-.55+.10*j)
for j in range(13):
    perle(23.47+j*.089,[72,74,77,79,81][j%5]+12*(j//5),.67,.031+.001*j,j*.078-.54)
cran(27.5,970,.128,-.09)

# Chambre courte, avec réflexions latérales et réverbération diffuse.
def chambre(piste, duree):
    retour=np.zeros_like(piste)
    t=axe(duree)
    for canal in range(2):
        reponse=souffle(t,243,6900)*np.exp(-6.47*t/duree)*enveloppe(t,.053,.08)
        reponse/=np.sqrt(np.sum(reponse**2))
        for i,k in enumerate([.033,.061,.092,.127]):
            reponse[round((k+canal*.009*(-1)**i)*sr)]+=.44-.07*i
        retour[:,canal]=signal.fftconvolve(piste[:,1-canal],reponse)[:longueur]
    return retour


musique=jeu+nappe+sub+rythme+chambre(jeu+.62*nappe+.12*rythme,1.68)*.22
fx=bruitage+chambre(bruitage,.52)*.113
mix=filtre(musique+fx,28,18600)
moy=np.sqrt(signal.fftconvolve(np.mean(mix**2,axis=1),np.ones(7200)/7200,mode='same').clip(0))
gain=.185/(.164+np.maximum(0,moy-.093)*.54)
master=np.tanh(1.32*mix*gain[:,None])
fin=enveloppe(axe(30),.002,.95)[:,None]
for nom,x in [('empreinte',master),('musique',musique),('bruitages',fx)]:
    y=x*fin
    wavfile.write(sortie/(nom+'.wav'),sr,(y*(25800/max(1e-8,abs(y).max()))).astype('<i2'))
