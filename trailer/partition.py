"""Musique et bruitages du film. Synthèse à 120 BPM sans échantillons externes."""
import sys
import wave
from pathlib import Path
import numpy as np

SR = 48000
RNG = np.random.default_rng(3751)
TAU = np.pi * 2
LENGTH = 46 * SR
effects = np.zeros((LENGTH, 2))
music, room, drums = (np.zeros((LENGTH, 2)) for _ in range(3))


def time(seconds):
    return np.arange(round(seconds * SR)) / SR


def hz(note):
    return 440 * 2 ** ((note - 69) / 12)


def place(bus, at, sound, gain, pan=0):
    start = round(at * SR)
    n = min(len(sound), LENGTH - start)
    if n <= 0:
        return
    bus[start:start+n, 0] += sound[:n] * gain * np.sqrt(1 - pan)
    bus[start:start+n, 1] += sound[:n] * gain * np.sqrt(1 + pan)


def gate(t, length, attack=.005, release=.01):
    return np.clip(t / attack, 0, 1) * np.clip((length - t) / release, 0, 1)


def noise(t, low, high):
    bins = np.fft.rfftfreq(len(t), 1 / SR)
    f = np.fft.rfft(RNG.normal(size=len(t)))
    band = (1 - np.exp(-(bins / low)**4)) * np.exp(-(bins / high)**2)
    s = np.fft.irfft(f * band, n=len(t))
    return s / np.std(s)


def mallet(at, note, volume=.12, pan=0, decay=.23):
    length = decay * 6
    t = time(length)
    p = t * TAU * hz(note)
    s = np.sin(p + 1.18 * np.sin(2.003*p) * np.exp(-17*t))
    s += .29 * np.sin(2.01*p) * np.exp(-7*t) + .09 * np.sin(4.02*p) * np.exp(-27*t)
    s *= gate(t, length, .004) * np.exp(-t/decay)
    place(room, at, s, volume, pan)


def chord(at, notes, length, gain):
    t = time(length + .43)
    env = gate(t, length + .43, .115, .56)**1.5 * (.6+.4*np.exp(-1.5*t))
    for k, note in enumerate(notes):
        for side in (-1, 1):
            p = TAU * hz(note) * t * (1+side*.0027)
            p += .14 * np.sin(TAU*(.31+k*.1)*t + k)
            tone = np.sin(p) + .24*np.sin(2*p) + .16*np.sin(3*p) + .05*np.sin(5*p)
            place(music, at, tone * env, gain * (.89**k), side*.68)


def bass(at, note, length, gain):
    t = time(length)
    p = TAU * hz(note) * t + .28*(1-np.exp(-66*t))
    s = np.sin(p) + .35*np.sin(2*p) + .20*np.sin(3*p)*np.exp(-5*t)
    place(music, at, np.tanh(s*1.6)*gate(t, length,.018,.092), gain)


def kick(at, gain):
    t = time(.43)
    phase = TAU*(47*t+1.98*(1-np.exp(-39*t))+.37*(1-np.exp(-285*t)))
    s = np.sin(phase)*np.exp(-9*t) + .09*noise(t,2200,6400)*np.exp(-330*t)
    place(drums, at, np.tanh(s*1.66)*gate(t,.43,.001,.04), gain)


def hat(at, gain, pan, length=.12):
    t = time(length)
    s = noise(t,5600,12000)*np.exp(-t*7/length)
    place(drums, at, s*gate(t,length,.001),gain,pan)


def clap(at, gain):
    t = time(.23)
    s = sum(np.exp(-np.maximum(0,t-a)*d)*(t>=a) for a,d in [(0,220),(.009,170),(.017,34)])
    s *= noise(t,970,4700)
    s += np.sin(TAU*(179*t+.46*(1-np.exp(-85*t))))*np.exp(-30*t)
    place(drums,at,s*gate(t,.23,.001),gain)
    place(room,at+.013,s,.17*gain,.38)


def key(at, tone=1., gain=.11, pan=0):
    t = time(.14)
    s = noise(t,560,4900)*np.exp(-119*t)*.46
    for f,level in [(346,1),(760,.39),(1134,.26),(3421,.13)]:
        s += np.sin(TAU*t*f*tone)*level*np.exp(-t*(80+f*.023))
    s *= gate(t,.14,.00075)
    place(effects,at,s,gain,pan)
    place(effects,at+.049,s,.33*gain,pan-.04)


def sweep(at, length, gain, direction=1):
    t = time(length)
    u = t / length
    env = np.sin(np.pi * u)**3.6
    s = noise(t,180,1120)*env + noise(t,1400,6000)*env**3*.25
    place(effects,at-length*.50,s*np.cos(u*1.36),gain,-.82*direction)
    place(effects,at-length*.50+.009,s*np.sin(u*1.36),gain,.82*direction)


# Fa dièse mineur vers la majeur. La mélodie et le rythme se dégagent par couches.
progression = [
    (30,[54,57,61,68]), (26,[50,57,61,66]), (33,[52,57,61,71]),
    (26,[50,57,61,66]), (33,[52,57,61,71]), (28,[52,56,59,66]),
    (30,[54,57,61,68]), (26,[50,57,61,66]), (28,[52,57,59,66]),
    (30,[54,57,61,68]), (26,[50,57,61,66]), (33,[52,57,61,71]),
    (28,[52,56,59,66]), (30,[54,57,61,68]), (26,[50,57,61,66]),
    (33,[52,57,61,71]), (28,[52,56,59,66]), (26,[50,57,61,66]),
    (30,[54,57,61,68]), (26,[50,57,61,66]), (28,[52,56,59,66]),
    (33,[52,57,61,68,71])
]
downbeats = []
for m,(base,notes) in enumerate(progression):
    at = m * 2
    tail = m == 21
    groove = 4 <= m <= 14 or 18 <= m <= 20
    chord(at,notes,3.35 if tail else 1.98,.034 if m<3 else .039)
    bass(at,base,2.52 if tail else (.73 if groove else 1.68),.139 if m<3 else .197)
    if groove:
        bass(at+.77,base+12,.21,.128)
        bass(at+1.01,base,.43,.192)
        bass(at+1.48,base,.31,.149)
        if m not in (6,11,14,20):
            bass(at+1.78,base+7,.20,.104)
    beats = [0,.75,1,1.625] if m in (5,8,10,12,18,19) else [0,1,1.75]
    if not groove:
        beats = [0] if m in (1,2,3,15,16,21) else []
    if m in (6,11,14,20):
        beats = [0,.75,1]
    for b in beats:
        kick(at+b,.425 if b in (0,1) else .26)
        downbeats.append(at+b)
    if groove:
        for b in (.5,1.5):
            if m not in (6,11,14,20) or b==.5:
                clap(at+b,.121)
        for k in range(8):
            if m in (6,11,14,20) and k>=5:
                break
            hat(at+k/4, .037 if k%2 else .013, (-1)**k*.32, .17 if k%2 else .078)
            if k in (1,3,6):
                hat(at+k/4+.14,.018,.47)
    if m < 21:
        for k,index in enumerate([1,2,3,2,0,2,3,2]):
            if m in (0,1,2,3,6,11,14,15,16,17,20) and k in (2,4,5,7):
                continue
            vol = (.041 if not groove else .054) * (1 if k%2 else .77)
            mallet(at+k*.25+.016*(k%2),notes[index],vol,(-1)**k*.54,.152)

# Thème en trois notes. Le dernier accord se prolonge sur le logo.
for start, motif in [
    (1.25,[(0,73),(.25,71),(.75,69)]),
    (3.5,[(0,66),(.25,69),(.50,73),(1.25,76)]),
    (6,[(0,78),(.375,76),(.75,73),(1.5,69),(2.25,71),(2.5,73),(3,76)]),
    (10,[(0,71),(.375,68),(.75,66)]),
    (12,[(0,73),(.375,71),(.75,69),(1.5,66),(2.25,69),(2.5,73),(3,76)]),
    (16,[(0,71),(.375,69),(.75,68),(1.5,71)]),
    (18,[(0,73),(.375,76),(.75,78),(1.5,73),(2,76),(2.375,73),(2.75,69)]),
    (22,[(0,69),(.25,73),(.5,76),(1.25,71),(2,68),(2.5,71)]),
    (24,[(0,71),(.75,68),(1,66),(2,66),(2.5,69),(3,73)]),
    (28,[(0,78),(.375,76),(.75,73),(1.5,69)]),
    (30,[(0,69),(.5,73)]),
    (34,[(0,69),(1,73),(1.25,76),(1.5,78),(1.75,81)]),
    (36,[(0,85),(.375,81),(.75,78),(1.5,73),(2,76),(2.5,73),(3,69)]),
    (40,[(0,68),(.375,71),(.75,76)]),
    (42,[(0,69),(.375,73),(.75,76),(1.25,81)])
]:
    for k,(b,note) in enumerate(motif):
        mallet(start+b,note,.105 if start<42 else .148,.19*(-1)**k,.292 if start<42 else .56)

# Le bruitage a son propre bus pour garder ses attaques au premier plan.
def switch(at, pitch=1., gain=.19, pan=0):
    t = time(.18)
    body = (np.sin(TAU*178*pitch*t) + .4*np.sin(TAU*416*pitch*t))*np.exp(-45*t)
    click = noise(t,1500,8300)*np.exp(-310*t)
    place(effects,at,(body+.69*click)*gate(t,.18,.0006),gain,pan)
    key(at+.006,pitch*1.35,gain*.71,pan)
    key(at+.071,pitch*1.65,gain*.37,pan)


def slide(at, length, f0, f1, gain, pan=0):
    t = time(length)
    u = t / length
    phase = TAU*length*(u*f0+(f1-f0)*u*u*.5)
    s = np.sin(phase+.19*np.sin(phase*3))*np.sin(np.pi*u)**1.8
    place(effects,at,s,gain,pan)


def chime(at, note, volume=.115, pan=0):
    t = time(1.33)
    p = TAU * hz(note) * t
    s = np.sin(p)*np.exp(-4.9*t) + .41*np.sin(2.007*p)*np.exp(-11*t)
    s += .13*np.sin(4.32*p)*np.exp(-22*t)
    place(effects,at,s*gate(t,1.33,.002),volume,pan)


def lock(at):
    for i,offset in enumerate([0,.086,.16,.217,.254]):
        key(at+offset,1.66-.13*i,.146,.1*i-.3)
    switch(at+.34,.74,.242)
    slide(at+.30,.29,179,42,.16)
    t = time(.35)
    metal = sum(np.sin(TAU*f*t)*np.exp(-d*t) for f,d in [(787,24),(1223,30),(2741,43)])
    place(effects,at+.39,metal*gate(t,.35,.002),.072)


# Une frappe par touche, de gauche à droite.
for i,at in enumerate([.033,.132,.243,.304,.427,.552,.68,.754,.889]):
    switch(at,.89+.34*RNG.random(),.131,-.62+i*.15)
for at,length,gain,direction in [
    (1.17,.82,.055,1),(3.24,.74,.069,-1),(5.76,.96,.069,1),(7.81,.68,.053,-1),
    (8.95,1.4,.022,1),(11.99,1.11,.073,-1),(15.35,.76,.059,1),(17.39,.54,.06,-1),
    (19.52,.70,.061,1),(24.02,.92,.065,-1),(25.51,.44,.024,-1),(26.87,.35,.026,1),
    (29.85,.89,.059,1),(30.75,.95,.03,1),(32.62,.76,.032,1),(33.75,1.53,.036,1),
    (35.7,.93,.068,-1),(37.97,.82,.049,1),(39.86,.50,.056,-1),
    (41.89,.83,.064,-1),(42.68,.78,.039,1)
]:
    sweep(at,length,gain,direction)
for at in [1.32,3.54,8.03,12.05,19.65,24.24,29.96,36.03,42.03]:
    slide(at-.025,.39,102,36,.117)

# Le mouvement de la serrure et le premier accord servent de signature.
lock(5.2)
for i,n in enumerate([69,73,76,81]):
    chime(6.01+.098*i,n,.086,(i-1.5)*.24)
    key(6.05+.048*i,1.6+i*.1,.067)
for at,pitch in [(3.77,.86),(13.51,1.58),(17.51,1.11),(20.98,.84),(22.02,1.12),
                 (25.44,1.78),(26.67,1.48),(28,1.65),(35.97,.72),(39.89,.86),(42.99,.91)]:
    switch(at,pitch,.181,.18 if 25<at<29 else 0)
for at,n in [(13.58,81),(13.7,85),(25.58,78),(26.78,81),(28.13,78),(28.25,85),(32.93,80),(33.055,83)]:
    chime(at,n,.094,.36)

# Deux coups sourds ponctuent le tracé du bilan de santé.
for at in [15.82,17.42]:
    slide(at,.17,154,61,.19)
    slide(at+.166,.15,123,62,.134)
    key(at+.18,1.26,.105)
for at,count in [(19.87,12),(20.98,15),(22.02,19),(23.31,13),(26.91,9)]:
    for i in range(count):
        key(at+i*.42/count,1.37+RNG.random(),.067,-.53+i/count)
for at,n in [(20,78),(21,81),(22,85),(23.5,78)]:
    mallet(at,n,.076,.23,.2)

# Un paquet glisse dans le champ stéréo puis éclate en grains de verre.
slide(30.28,.88,211,422,.054,-.52)
for i in range(12):
    u = i/11
    chime(31.1+1.6*u,[66,69,73,76,78,81][i%6],.042,-.78+1.56*u)
for i in range(155):
    u = RNG.random()
    at = 33.14+u*.88
    t = time(.068)
    f = 896+RNG.random()*2610
    s = np.sin(TAU*t*f)*np.exp(-t*83)*gate(t,.068,.001)
    place(effects,at,s,.032*(1-u*.68),u*1.76-.88)
for i,note in enumerate([88,85,81,76,73,69]):
    chime(33.27+i*.106,note,.044,.6-i*.2)
for i in range(10):
    key(35.69+.043*i,1.84-i*.088,.092,-.46+i*.1)
lock(37.99)
for i,n in enumerate([73,69,64]):
    chime(39.81+.083*i,n,.074,-.25)
for i,n in enumerate([69,73,76,81]):
    chime(42.85+.14*i,n,.097,.14*i-.22)
slide(43.4,.25,286,577,.055)
switch(44.23,1.74,.092)

# Réflexions courtes de la pièce pour les effets ponctuels.
direct = effects.copy()
for delay, gain in [(.047,.105),(.081,.075),(.142,.046),(.216,.021)]:
    n = round(SR*delay)
    effects[n:] += direct[:-n,::-1]*gain
del direct

# Retours stéréo, réverbération diffuse et atténuation sous les coups de grosse caisse.
for seconds,amount in [(.188,.128),(.375,.196),(.5625,.085),(.75,.053)]:
    delay = round(SR*seconds)
    music[delay:] += room[:-delay,::-1]*amount
for side in range(2):
    t = time(1.67)
    ir = noise(t,100,4600) * np.exp(-4.4*t) * gate(t,1.67,.04,.32)
    ir *= .103 / np.linalg.norm(ir)
    n = 2**int(np.ceil(np.log2(LENGTH+len(ir))))
    reverb = np.fft.irfft(np.fft.rfft(ir,n)*np.fft.rfft(room[:,side]+.41*music[:,side],n),n)
    music[:,side] += reverb[:LENGTH]
music += room
for at in downbeats:
    i = round(SR*at)
    music[i:i+SR//4] *= (1-.49*np.exp(-time(.25)*16))[:,None]
# Dégager les clics, le verrou et le partage avec une baisse musicale locale.
timeline = time(46)
duck = np.ones(LENGTH)
for at,width in [(5.57,.23),(13.55,.18),(15.88,.18),(21,.14),(22,.14),(25.48,.15),
                 (26.67,.20),(28.07,.24),(33.41,.63),(38.33,.25),(43.24,.34)]:
    duck -= .34*np.exp(-((timeline-at)/width)**2)
score = (music+drums)*duck[:,None]
mix = np.tanh((score + effects*1.31)*1.51)
envelope = gate(timeline,46,.012,1.34)[:,None]

def export(filename, track, peak):
    track = track * envelope
    track *= peak / np.max(np.abs(track))
    with wave.open(str(Path(filename)), 'wb') as output:
        output.setparams((2,2,SR,LENGTH,'NONE','NONE'))
        output.writeframes(np.rint(track*32767).astype('<i2').tobytes())

export(sys.argv[1],mix,.75)
if len(sys.argv)>2:
    export(Path(sys.argv[2])/'Clave-bruitages.wav',effects,.84)
    export(Path(sys.argv[2])/'Clave-musique.wav',score,.84)
