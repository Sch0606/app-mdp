"""Une seule touche — composition et mixage stéréo, 46 secondes à 120 BPM.

Usage : python orchestre.py <dossier VSCO> <dossier de sortie>
Les pistes sont recalculées hors ligne sans plug-in ni banque propriétaire.
"""
from functools import lru_cache
from pathlib import Path
import sys
import warnings
import numpy as np
from scipy import signal, ndimage
from scipy.io import wavfile

SR = 48000
DUREE = 46
N = DUREE * SR
TAU = np.pi * 2
rng = np.random.default_rng(20261212)
sources = Path(sys.argv[1])
sortie = Path(sys.argv[2])
piano, cordes, synth, grave, rythme, effets = [np.zeros((N, 2), np.float32) for i in range(6)]
temps = np.arange(N) / SR
battements = []


def time(d):
    return np.arange(round(d * SR)) / SR


def gate(t, a, r):
    return np.sin(np.clip(t / a, 0, 1) * np.pi/2)**2 * np.sin(np.clip((t[-1]-t) / r, 0, 1) * np.pi/2)**2


def hz(n):
    return 440 * 2**((n-69)/12)


def filtre(x, f, mode='lowpass', ordre=2):
    return signal.sosfilt(signal.butter(ordre, f, mode, fs=SR, output='sos'), x, axis=0).astype(np.float32)


def air(t, bas, haut):
    x = filtre(rng.standard_normal(len(t)), (bas, haut), 'bandpass')
    return x/(np.std(x)+1e-8)


def ajouter(bus, at, x, gain, pan=0):
    i = round(at * SR)
    if i < 0:
        x = x[-i:]
        i = 0
    size = min(N-i, len(x))
    if size < 1:
        return
    x = x[:size]
    if x.ndim == 1:
        x = x[:, None]
    if np.ndim(pan):
        pan = pan[:size, None] * np.array([[-1, 1]])
    else:
        pan = np.array([-pan, pan])
    bus[i:i+size] += gain*x*np.sqrt(1+pan)


# Les fichiers de piano et de cordes de VSCO ont des conventions d’octave différentes.
banque = {
    'p': ('UR1_{}_mf_RR2', 'G2 C3 G3 C4 G4 C5 G5 C6', 12),
    'pp': ('UR1_{}_pp_RR1', 'G2 C3 G3 C4 G4 C5 G5', 12),
    'vc': ('susvib_{}_v1_1', 'G1 B1 D2 F2 A2 C3 E3', 24),
    'vn': ('VlnEns_susVib_{}_v1', 'B2 D3 F#3 A3 C4 E4 G4', 24),
    'sp': ('Violas_spic_{}_v2_rr1', 'E2 G2 B2 D3 F3 A3 C4 E4', 24)
}


def midi(s):
    return 'C.D.EF.G.A.B'.index(s[0])+12*int(s[-1])+int('#' in s)


utilises = set()


@lru_cache(maxsize=48)
def lire(nom, instrument):
    utilises.add(nom)
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', wavfile.WavFileWarning)
        rate, raw = wavfile.read(sources / (nom+'.wav'))
    x = raw[:int(rate*5.25)].astype(np.float32)
    if x.ndim == 1:
        x = np.stack((x, x), axis=1)
    x /= max(1, abs(x).max())
    debut = np.argmax(abs(x).max(axis=1) > (.09 if instrument=='sp' else .034))
    x = x[max(0, debut-int(rate*.011)):]
    if rate != SR:
        x = signal.resample_poly(x, SR, rate, axis=0)
    x = filtre(x, 63 if instrument in ('p','pp','vc') else 144, 'highpass')
    x = filtre(x, dict(p=7900, pp=4150, vc=3300, vn=5400, sp=6400)[instrument])
    x = x*.77 + .23*x[:, ::-1]
    # Niveau d’attaque de référence, indépendant de la durée du fichier.
    ref = x[:round(SR * (.20 if instrument=='sp' else .56))]
    return x * (.25/np.sqrt((ref**2).mean()))


def note(at, n, gain, d, instrument='p', pan=0, inverse=False):
    motif, choix, base = banque[instrument]
    source = min(choix.split(), key=lambda s: abs(midi(s)+base-n))
    x = lire(motif.format(source), instrument)
    facteur = 2**((n-(midi(source)+base))/12)
    lie = instrument in ('vc','vn')
    t = time(min(d, (len(x)-1)/SR/facteur))
    indices = t * (SR*facteur)
    i = indices.astype(int)
    a = (indices-i)[:, None]
    y = (1-a)*x[i]+a*x[i+1]
    env = gate(t, .14 if lie else .002, min(d*.52, .48 if lie else .29))
    if lie:
        env *= .66+.34*np.sin(np.pi*t/d)
    y *= env[:, None]
    if inverse:
        y = y[::-1]
    ajouter(cordes if lie or instrument=='sp' else piano, at, y, gain, pan)


def brillance(at, n, g, pan=0, bus=synth, d=1.3):
    t = time(d)
    f = TAU*hz(n)
    phase = f*t+.39*np.sin(f*2.002*t)*np.exp(-15*t)
    y = np.sin(phase)+.28*np.sin(f*2.006*t)*np.exp(-6*t)+.095*np.sin(3.008*f*t)
    ajouter(bus, at, y*np.exp(-4.6*t/d)*gate(t, .003, .13), g, pan)


def nappe(at, accord, d, vol):
    t = time(d)
    for k, n in enumerate(accord):
        for j in [-1, 1]:
            phase = TAU*hz(n)*(1+j*.00195)*t+.086*np.sin(t*7.9+j)+rng.uniform(0,TAU)
            y = np.sin(phase)+.29*np.sin(2*phase)+.21*np.cos(3*phase)+.08*np.cos(4*phase)
            ajouter(synth, at, y*gate(t,.38,.55), vol, j*.84)


def basse(at, n, d, vol):
    t = time(d)
    a = TAU*hz(n)*t+.39*(1-np.exp(-43*t))
    x = np.sin(a)+.21*np.sin(2*a)+(.14+.24*np.exp(-13*t))*np.sin(3*a)+.14*np.sin(4*a)*np.exp(-15*t)
    ajouter(grave, at, np.tanh(x*1.52)*gate(t,.012,.077)*(.72+.28*np.exp(-4*t)), vol)


# Nuances et renversements de la partie de piano. Les vingt-trois mesures
# laissent respirer le premier logo, la copie puis la remise du lien.
accords = {
    'Bm': (35, [54,57,62,66], [59,62,69]),
    'G':  (31, [50,54,59,62], [55,59,66]),
    'D':  (38, [54,57,62,64], [57,62,66]),
    'A':  (33, [52,57,61,64], [57,61,64]),
    'F#': (30, [50,54,57,64], [54,57,62]),
    'C#': (37, [52,57,61,64], [57,61,64]),
    'Em': (40, [55,59,62,66], [55,59,64]),
    'As': (33, [52,57,62,64], [57,62,64]),
    'Bm7':(35, [50,54,59,61], [54,59,62]),
    'D9': (38, [54,57,62,64,69], [54,62,69])
}
suite = 'Bm G D As G F# A Bm7 G F# Em A D C# Bm G Em As G Bm A D D9'.split()
intensites = [.6,.55,.72,.56,1,.97,.94,.71,.86,.92,1,1.04,1.17,1.08,1.04,.8,.69,.76,1.21,1.15,1.1,.78,.34]
for m, nom in enumerate(suite):
    pos = 2*m
    b, notes, choeur = accords[nom]
    v = intensites[m]
    duree = {2:1.55,3:1.76,7:1.29,11:1.73,14:1.72,17:1.65,20:1.64,21:3.85,22:1.75}.get(m,2.38)
    nappe(pos-.17, choeur, duree+.15, .017*v)
    if m not in (0,22):
        note(pos-.10,b+12,.153*v,duree+.06,'vc',-.21)
    if m in [2,3,4,5,6,9,10,11,12,13,14,15,16,17,18,19,20,21]:
        for i,n in enumerate([choeur[1],choeur[-1]+(12 if choeur[-1]<65 else 0)]):
            note(pos-.13,n,(.082 if i else .069)*v,duree+.03,'vn',[-.44,.38][i])
    # Le dernier accord reste suspendu pendant le générique.
    if m==22:
        continue
    note(pos+.006, b+12, .225*v, min(2.5,duree), 'pp',-.28)
    for j,n in enumerate(notes):
        note(pos+.015+j*(.031 if m in [0,2,3,15,21] else .009), n, .144*v*(1-.055*j), min(duree,3.54), 'pp' if m in [0,1,3,7,15,16,17,21] else 'p', -.27+.15*j)
    if m in (0,1,2,3,7,15,16,17,21):
        basse(pos, b, duree-.16, .109*v)
    else:
        for i,(p,long) in enumerate([(0,.64),(.765,.59),(1.5,.38)]):
            basse(pos+p,b if i!=2 or m%3 else b+12,long,.154*v)
    if m in (4,5,6,8,9,10,11,12,13,14,18,19,20):
        for i,nid in enumerate([0,2,1,3,0,1,2,1]):
            if (m in [6,14,20] and i>=6) or (m==11 and i>=7):
                continue
            at=pos+i*.25+(.014 if i%2 else 0)
            n=notes[nid]
            level=[1,.52,.71,.93,.6,.51,.85,.61][i]
            note(at-.014,n,.156*v*level,.34,'sp',-.25+.08*i)
            if i%2 or i==6:
                brillance(at,n+12,.033*v*level,np.sin(i*1.74)*.67,d=.48)
        for j,n in enumerate(notes[1:]):
            note(pos+.761+.009*j,n,.106*v,.69,'p',.25)
    if m in [1,3,7,15,16,17]:
        for i,j in enumerate([1,3,2]):
            note(pos+.515+.25*i,notes[j],.126,.95,'pp',-.2+.22*i)

# Motif de Clave, repris en contretemps puis en augmentation au logo final.
melodie = [
    (.26,73),(.77,74),(1.24,78),(2.01,76),(2.75,74),(3.25,69),
    (3.77,73),(4.03,74),(4.78,69),(5.27,66),(6.04,69),(6.79,76),(7.27,73),
    (8.02,74),(8.76,69),(9.28,71),(9.77,74),(10.02,76),(10.78,74),(11.52,69),
    (12.02,73),(12.51,76),(12.79,78),(13.26,76),(14.03,74),(14.76,69),
    (15.8,71),(16.01,74),(16.77,78),(17.25,81),(17.76,78),
    (18.01,76),(18.78,74),(19.52,69),(20.02,71),(20.51,74),(20.78,76),(21.26,78),
    (21.78,76),(22.02,73),(22.76,69),(23.28,73),
    (24.01,74),(24.77,78),(25.24,81),(25.79,78),(26.02,76),(26.77,73),(27.5,69),
    (28.01,71),(28.51,74),(28.77,78),(29.51,76),(30.02,74),(31.01,69),
    (31.77,66),(32.02,67),(32.77,71),(33.51,74),(34.02,76),(34.76,73),(35.28,69),
    (36.01,74),(36.76,78),(37.25,81),(37.76,83),(38.02,81),(38.78,78),
    (39.51,74),(40.02,73),(40.77,76),(41.26,69),(42.01,74),(42.76,78),(43.24,81),
]
for k,(at,n) in enumerate(melodie):
    fort = (7.9<at<15 or 19.8<at<30 or 35.9<at<41)
    gain = (.342 if fort else .281)*rng.uniform(.89,1.08)
    d = 2.69 if at>=42 else min(1.63,melodie[k+1][0]-at+.57)
    note(at,n,gain,d,'p' if fort or at>41 else 'pp',(n-72)*.021)
    if fort or at>=42 or at<4:
        note(at+.009,n-12,gain*.45,d*.86,'pp',-.28)
    brillance(at+.005,n,.048 if fort else .028,.17,d=min(2.4,d+.34))
for at,n in [(3.97,74),(7.99,74),(15.95,71),(23.94,74),(29.98,74),(35.98,74),(41.97,74)]:
    note(at-.9,n,.164,.90,'p',-.35,True)


def kick(at, g):
    t = time(.45)
    p = TAU*(48*t+2.55*(1-np.exp(-43*t))+.203*(1-np.exp(-475*t)))
    y = np.sin(p)*np.exp(-10*t) + .125*air(t,1900,4300)*np.exp(-340*t)
    ajouter(rythme,at,np.tanh(y*1.72)*gate(t,.00045,.11),g)
    battements.append((at,g))


def frappe(at, g):
    t = time(.235)
    percu = .41*np.sin(TAU*(181*t+.76*(1-np.exp(-51*t))))*np.exp(-30*t)
    percu += .25*np.sin(TAU*339*t)*np.exp(-45*t)
    ajouter(rythme,at,percu*gate(t,.001,.025),g)
    for dt, pan in [(-.011,-.5),(.002,.56),(.013,-.27)]:
        blanc = air(t, 860, 7850)
        env = .21*np.exp(-78*t)+.104*np.exp(-19*t)
        ajouter(rythme,at+dt,blanc*env*gate(t,.0013,.068),g,pan)


def charley(at, g, pan, long=False):
    t = time(.24 if long else .109)
    x = air(t,6800,14800)+.16*np.sin(TAU*t*8532)*np.sin(TAU*t*3157)
    ajouter(rythme, at,x*np.exp(-t*(23 if long else 70))*gate(t,.002,.04),g,pan)


for m in [2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20]:
    v = intensites[m]
    sparse = m in (2,3,7,15,16,17)
    seq = [0] if sparse else ([0,.75,1,1.75] if m in (5,9,13,19) else [0,.5,1,1.5])
    if m in (6,11,14,20):
        seq = [0,.5,1]
    for beat in seq:
        kick(2*m+beat, v*(.34 if beat==0 else .282))
    if m in (2,3,16):
        continue
    for beat in ([1.] if sparse else [.5,1.5]):
        if m==20 and beat==1.5:
            continue
        frappe(2*m+beat+.009,.302*v)
    if not sparse:
        for i in range(16):
            if (i%2==0 and i%4!=2) or (m in (11,14,20) and i>12):
                continue
            at=2*m+i*.125+.009*(i%2)
            charley(at, (.039 if i%4==2 else .013)*v*rng.uniform(.75,1.05),.47*np.sin(i*1.21+m),i==14)
    if m in (3,7,11,17,19):
        for j in range(4):
            charley(2*m+1.5+.125*j,.013+.006*j,.4-j*.22)
for at in [0.02, 6, 24, 36, 42]:
    t=time(1.6)
    ajouter(grave,at, np.sin(TAU*(37*t+2.7*(1-np.exp(-6*t))))*gate(t,.015,.25)*np.exp(-2.87*t),.15)
    for ch in [-.64,.64]:
        ajouter(rythme,at,air(t,5500,13700)*np.exp(-4.3*t)*gate(t,.028,.22),.029,ch)

# Bruitages. Modèles résonants pour la mécanique et flux stéréo pour les mouvements.
def touche(at, g, pan, hauteur=1, retour=True):
    t = time(.134)
    def impact(shift, pression):
        fibre = air(t, 1250*shift, 7450*shift)
        x = .21*fibre*np.exp(-331*t)+.18*air(t,185,1580)*np.exp(-111*t)
        for f, vol, decay in [(244,.36,52),(528,.26,83),(942,.21,131),(2440,.098,173),(3833,.127,216)]:
            x += vol*np.sin(TAU*f*shift*t)*np.exp(-t*decay)
        return x*gate(t,.00051,.021)*pression
    ajouter(effets, at, impact(hauteur,1), g, pan)
    if retour:
        ajouter(effets, at+.047, impact(hauteur*1.35,.49), g, pan)


def passage(at, g, d=.7, direction=1):
    t = time(d)
    u = t/d
    courbe = np.exp(-((u-.59)/.217)**2)
    mouvement = .71*direction*np.tanh(5.5*(u-.55))
    hauteur = .85+.32*np.cos(at*3.1)
    y = air(t,84*hauteur,470*hauteur)*.56 + air(t,440,2800*hauteur)*.20 + air(t,3700,9600)*.089
    y *= courbe
    y += air(t,1250,7200)*(.12 if direction>0 else .058)*np.exp(-((u-.49)/.084)**2)
    y += .67*np.sin(TAU*(115*t-36*t*u))*np.exp(-((u-.635)/.17)**2)
    ajouter(effets, at-.59*d,y*gate(t,.086,.092),g,mouvement)


def butee(at, g, f=135, pan=0):
    t = time(.34)
    y = np.sin(TAU*(f*.58*t+.71*(1-np.exp(-65*t))))*np.exp(-19*t)
    y += .22*air(t,200,810)*np.exp(-68*t)
    ajouter(effets,at,y*gate(t,.0016,.07),g,pan)


def cristal(at, notes, g, pan, dt=.061):
    for j,n in enumerate(notes):
        brillance(at+j*dt,n,g*(1-.12*j),pan,effets,.68+.085*j)
        brillance(at+j*dt+.003,n+12,g*.17,pan*.5,effets,.34)


for i in range(10):
    touche(.051+.076*i+rng.uniform(-.019,.019),rng.uniform(.107,.21),-.69+.142*i,rng.uniform(.72,1.22))
for at,g,d,sens in [
    (1.11,.098,1,1),(3.24,.103,.75,-1),(5.76,.112,.84,1),(7.81,.095,1.1,-1),
    (8.34,.054,.65,1),(11.98,.125,1.24,1),(13.02,.04,.57,1),(15.34,.113,.84,-1),
    (15.74,.043,.59,1),(17.42,.099,.6,-1),(19.54,.103,.82,1),(20.99,.049,.4,1),
    (22.06,.062,.5,1),(23.89,.114,.91,-1),(24.32,.061,.67,-1),(25.53,.042,.46,1),
    (26.88,.038,.44,-1),(29.79,.124,1.15,1),(30.58,.05,.79,-1),(31.96,.07,1.71,1),
    (35.67,.147,1.16,-1),(37.97,.115,.98,1),(39.85,.109,.75,-1),
    (41.88,.13,1.08,1),(42.7,.054,.77,-1)]:
    # Les volets latéraux sont plus feutrés que la grande ouverture du coffre.
    passage(at,g*(.73 if at in (1.11,11.98,23.89,35.67,41.88) else .52),d,sens)
for at,vol in [(1.37,.13),(3.58,.14),(5.54,.206),(6.09,.12),(8.44,.14),(12.47,.128),
               (16,.167),(16.18,.105),(17.45,.144),(17.65,.084),(19.85,.143),(24.48,.13),
               (28.06,.15),(30.52,.118),(32.93,.164),(35.88,.18),(38.16,.19),(40.04,.18),
               (42.12,.182),(43.24,.144)]:
    butee(at,vol)
touche(5.54,.284,0,.68)
touche(5.68,.125,0,1.18,False)
touche(8.47,.254,-.29,.87)
for at,pan in [(13.51,.54),(25.44,.32),(26.67,.52),(28,.39)]:
    touche(at,.308,pan,1.58)
    butee(at,.106,365,pan)
for at,ns,g,pan in [(3.54,[74,81],.053,0),(6.16,[81,85,88],.055,-.24),
                    (8.51,[78,86],.04,-.35),(13.59,[76,81],.113,.32),
                    (20.98,[76],.049,.12),(22.02,[81],.057,.31),
                    (26.78,[81,88],.041,.46),(28.13,[78,83],.112,.36),
                    (30.48,[78,81],.046,-.42),(32.92,[79,83,86],.094,.53),
                    (36.14,[78,86],.052,.17),(43.24,[74,81,90],.068,-.07)]:
    cristal(at,ns,g,pan)
for at,n,largeur,base in [(19.93,12,.46,-.37),(20.99,13,.44,-.38),(22.02,16,.47,-.5),
                            (23.29,12,.36,-.45),(26.9,10,.32,.18),(35.78,8,.38,-.51)]:
    for i in range(n):
        touche(at+largeur*i/n,rng.uniform(.055,.108),base+.76*i/n,rng.uniform(.87,1.6),False)
for at in [30.44,30.52,32.53,33.39,38.2,40.11,42.15]:
    touche(at,.148,0,.82)
# Le déplacement du secret dessine un glissando discret entre deux harmoniques.
t=time(1.86)
u=t/1.86
y=np.sin(TAU*(221*t+39*t*u))*gate(t,.43,.48)
ajouter(effets,31.04,y,.024,.72*(2*u-1))
for k in range(117):
    u = rng.random()
    at = 33.11+u*.88+rng.random()**2*.63
    n = rng.choice([76,79,83,86,88,91,95,98])+rng.uniform(-.08,.08)
    brillance(at,n,rng.uniform(.005,.017)*(1.16-.62*u),1.5*u-.75,effets,rng.uniform(.096,.41))
    if k%4==0:
        touche(at,.036,1.5*u-.75,1.74,False)
for j in range(2):
    t=time(1.76)
    ajouter(effets,33.03,air(t,7150,14500)*gate(t,.22,1.37),.023,1.28*(t/1.76-.5)+.28*(-1)**j)

# Espace commun. Réflexions initiales suivies d’une queue de salle stéréo diffuse.
def espace(bus, niveau, longueur, echo):
    piste = bus.copy()
    for secondes, facteur in [(.029,.17),(.051,.125),(.084,.086),(.375,echo),(.75,echo*.37)]:
        k = round(SR*secondes)
        piste[k:] += bus[:-k,::-1]*facteur
    t=time(longueur)
    for i in [0,1]:
        ir=air(t,185,6900)*np.exp(-5.3*t/longueur)*gate(t,.049,.27)
        ir=ir*(niveau/np.linalg.norm(ir))
        piste[:,i]+=signal.oaconvolve(bus[:,i],ir.astype(np.float32))[:N]
    return piste


def limiter(x, cible=.82):
    # Le seuil s’applique simultanément aux deux canaux pour conserver le panoramique.
    pics=ndimage.maximum_filter1d(abs(x).max(axis=1), size=1901)
    valeur=np.minimum(1,cible/np.maximum(.001,pics))
    rampe=signal.fftconvolve(valeur,np.hanning(1201)/600,mode='same')
    return x*rampe[:, None]


def sauver(nom,x):
    wavfile.write(sortie/(nom+'.wav'),SR,(32767*np.clip(x,-1,1)).round().astype('<i2'))


instrumental = espace(piano+synth,.205,2.52,.135)+espace(cordes,.138,1.83,.023)
fx = espace(effets,.134,1.42,.036)
for at,g in battements:
    i=round(at*SR)
    u=time(.35)
    instrumental[i:i+len(u)]*=(1-.31*np.exp(-u*12))[:,None]
    grave[i:i+len(u)]*=(1-.69*np.exp(-u*16))[:,None]
musique = instrumental+rythme+grave
for at,d,g in [(5.59,.23,.47),(8.46,.13,.18),(13.55,.29,.45),(15.32,.31,.29),
               (17.47,.18,.23),(20.99,.15,.19),(22.04,.15,.18),(25.44,.18,.3),
               (26.73,.19,.33),(28.09,.21,.34),(32.95,.32,.26),(33.79,.56,.33),
               (35.64,.26,.36),(39.84,.22,.29),(41.83,.26,.32)]:
    i=round((at-3*d)*SR)
    l=round(6*d*SR)
    musique[i:i+l]*=(1-g*np.exp(-((temps[i:i+l]-at)/d)**2))[:,None]
fin=gate(temps,.019,1.32)[:,None]
musique=filtre(musique,27,'highpass')*fin
fx=filtre(fx,38,'highpass')*fin
mix=musique+1.23*fx
for label,x in [('Musique',musique),('Effets',fx),('Mix',mix)]:
    print(label, 'pic et niveau moyen (dB)',np.around(20*np.log10([abs(x).max(),np.sqrt(np.mean(x*x))]),1))
sauver('Clave-4K-musique',limiter(musique*.978))
sauver('Clave-4K-bruitages',limiter(fx*1.51))
sauver('clave',limiter(mix*.994,.793))
(sortie/'instruments.txt').write_text(''.join(n+'.wav\n' for n in sorted(utilises)), encoding='utf-8', newline='\n')

