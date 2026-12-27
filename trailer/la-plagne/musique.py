"""Sillage. Partition provisoire originale et bruitages. Synthèse à 48 kHz."""
from montage import *
import numpy as np, warnings, json
from scipy import signal
from scipy.io import wavfile
from functools import lru_cache

S=48000
L=int(DUREE*S)
rng=np.random.default_rng(42)
time=lambda d:np.arange(round(S*d))/S
t=time(DUREE)
tracks=[np.zeros((L,2)) for _ in range(5)]
wind,fx,orch,drums,bass=tracks
def filt(a,f,kind='lowpass',n=2):
    return signal.sosfilt(signal.butter(n,f,kind,fs=S,output='sos'),a,axis=0)
def vol(a):
    return a/(np.max(np.abs(a))+1e-10)
def noise(d,f1,f2):
    return vol(filt(rng.normal(size=round(S*d)),[f1,f2],'bandpass'))
def env(x,a,r):
    return np.sin(np.minimum(1,x/a)*np.pi/2)**2*np.sin(np.minimum(1,(x[-1]-x)/r)*np.pi/2)**2
def panadd(m,b,y,g,p=0):
    i=round(b*T*S)
    a=max(0,-i)
    u=min(len(y),L-i)
    if a>=u:return
    q=np.pi/4*(1+np.clip(p,-1,1))
    v=y*g
    m[i+a:i+u,0]+=(v*np.cos(q))[a:u]
    m[i+a:i+u,1]+=(v*np.sin(q))[a:u]
def freq(note):
    return 440*2**((note-69)/12)
instruments=Path(os.environ.get('LP_INSTRUMENTS','instruments'))
used=set()
@lru_cache(None)
def prise(m,n):
    table={
    'p':('UR1_{}_pp_RR1',[36,43,48,55,60,67,72,79,84]),
    'P':('UR1_{}_mf_RR2',[36,43,48,55,60,67,72,79,84]),
    'c':('susvib_{}_v1_1',[36,40,43,47,50,53,55,57]),
    'v':('VlnEns_susVib_{}_v1',[55,59,62,66,69,72,76,79,83,86]),
    's':('Violas_spic_{}_v2_rr1',[48,52,55,59,62,65,69,72,76,79])}
    fmt,ns=table[m]
    root=min(ns,key=lambda a:abs(a-n))
    name='C C# D D# E F F# G G# A A# B'.split()[root%12]+str(root//12-(1 if m in 'Pp' else 2))
    file=fmt.format(name)+'.wav'
    used.add(file)
    with warnings.catch_warnings():
        warnings.simplefilter('ignore')
        sr,a=wavfile.read(instruments/file)
    if a.ndim==2:a=a.astype(float).mean(axis=1)
    a=vol(a.astype(float))
    a=a[max(0,np.argmax(abs(a)>.032)-650):]
    return np.interp(np.arange(0,len(a),sr/S*2**((n-root)/12)),np.arange(len(a)),a)
def play(m,n,b,d,g,p=0,attack=None):
    a=prise(m,n)[:round(d*T*S)]
    x=np.arange(len(a))/S
    slow=m in 'cv'
    a=a*env(x,attack or (.32 if slow else .006),min(x[-1]*.6,.64 if m!='s' else .14))
    if slow:a*=.55+.45*np.sin(np.pi*x/x[-1])
    panadd(orch,b,a,g,p)

def drum(b,g=1,big=False):
    x=time(1.7 if big else .54)
    a=2*np.pi*((44 if big else 52)*x+2.7*(1-np.exp(-43*x))+.21*(1-np.exp(-410*x)))
    v=np.tanh(1.32*np.sin(a))*np.exp((-3.35 if big else -9)*x)
    v+=noise(x.size/S,740,4900)*np.exp(-104*x)*.48
    panadd(drums,b,v*env(x,.001,.1),g*.66)
    if big:
        panadd(drums,b,noise(1.7,80,252)*np.exp(-2.6*x)*env(x,.011,.1),g*.47,.11)
def snare(b,g):
    x=time(.71)
    u=(noise(.71,780,11900)*np.exp(-8.8*x)*1.3+np.sin(2*np.pi*(183*x+1.3*(1-np.exp(-40*x))))*np.exp(-17*x)*.47)
    panadd(drums,b,u*env(x,.002,.1),g,.07)
    for k in range(3):
        q=noise(.71,520,7100)*np.exp(-20*x)*env(x,.003,.1)
        panadd(drums,b+k*.039-.03,q,g*.65,(-1)**k*.61)
def ch(b,g,long=False):
    x=time(.55)
    u=noise(.55,7100,18650)*np.exp((-8 if long else -36)*x)
    panadd(drums,b,u*env(x,.001,.075),g,rng.uniform(-.75,.75))
def sub(b,n,d,g):
    x=time(d*T)
    a=freq(n)*x*2*np.pi
    y=np.tanh(np.sin(a)*1.09+.36*np.sin(2*a)+.17*np.sin(3*a)+.1*np.sin(4*a))
    panadd(bass,b,y*env(x,.037,.13),g)
def plume(b,d,g,pan=1,pre=.35,band=(130,7800)):
    x=time(d)
    m=x/d-pre
    v=np.exp(-np.abs(m)*np.where(m<0,10,5))*env(x,.06,.24)
    u=noise(d,*band)*.62+noise(d,95,570)*.39+noise(d,2800,14900)*.17
    panadd(fx,b-d*pre/T,v*u,g,np.tanh(m*4)*pan)
def heurt(b,g):
    for delay,f,p in [(0,900,.3),(.055,190,-.3),(.113,500,.2)]:
        x=time(.28)
        a=(noise(.28,750,12800)+.47*np.sin(2*np.pi*f*x))*np.exp(-41*x)*env(x,.001,.06)
        panadd(fx,b+delay,a,g,p)
# Deux couches de vent et le sifflement lointain du câble.
for p in [-.8,.8]:
    a=(noise(DUREE,76,480)+noise(DUREE,810,6200)*.35)
    rise=np.interp(t/T,[0,3,14,24,32,49,60,63.4,64,100,119,124,134],[.25,.17,.43,.12,.17,.06,.3,0,.25,.26,.45,.2,0])
    panadd(wind,0,a*(.8+.24*np.sin(1.7*t+p))*rise,p)
    x=time(5)
    panadd(wind,30,env(x,1.26,1.87)*np.sin(2*np.pi*x*(185+p*1.1-.22*x)),.018,p)
for b,d,g,p in [(0,2,.68,1),(8,1.4,.32,-1),(15.9,1.4,.54,1),(24,2.4,.49,-1),(31.9,1.5,.4,1),(38,1.4,.5,-1),(42,2.2,.7,1),(48,.8,.42,1),(52.2,1.6,.48,-1),(56,1.9,.52,1),(62,.9,.52,-1),(64,2.6,.91,1),(67.5,1.7,.74,-1),(72,1.8,.62,1),(76,2.3,.85,-1),(81.4,1.75,.96,1),(84,1.35,.8,-1),(86.5,1,.62,1),(89.1,2.4,1,-1),(94.8,2.2,1.38,1),(96,1.35,.52,1),(103.9,1.1,.79,-1),(106,.76,.76,1),(109.6,2.3,1.17,-1),(114.5,2.3,1.1,1),(117.7,1.63,1.27,-1),(120.2,3.8,.83,1)]:
    plume(b,d,g,p)
heurt(32,.11);heurt(51.5,.65);heurt(62,.8);heurt(104,.53);heurt(105,.42)
# Souffle, glissement de la semelle et morsure des carres.
for b,d in [(45,1.16),(56.7,1.83),(72,1.35),(84,1.48),(106,.75)]:
    x=time(d)
    a=noise(d,570,3600)*env(x,.31,.59)*(.65+.2*np.sin(x*5))
    if b>=70:a+=noise(d,1700,9400)*env(x,.05,.18)*(.68+.2*np.sin(x*40))
    panadd(fx,b,a,.4 if b>=70 else .26,-.1)
# Sillage, thème en ré majeur / si mineur. Un motif de piano à trois notes
# revient aux violons lors du départ. Le dernier accord conserve la neuvième.
harm=[(35,[47,54,57,62,66]),(31,[43,50,57,59,66]),(38,[50,57,61,64,66]),(33,[45,52,57,59,64]),
      (35,[47,54,57,62,66]),(31,[43,50,54,59,62]),(38,[50,57,61,64,66]),(33,[45,52,56,59,64]),
      (31,[43,50,57,59,66]),(38,[50,57,61,64,66]),(33,[45,52,57,61,64]),(35,[47,54,57,62,66]),
      (31,[43,50,57,59,66]),(35,[47,54,57,62,66]),(33,[45,52,57,61,64]),(38,[50,57,61,64,66])]
for k,(root,c) in enumerate(harm):
    b=k*8
    length=13 if k==15 else 6.8 if k==7 else 9.15
    power=np.interp(k,[0,3,6,7,8,11,12,14,15],[.44,.64,.92,.72,1,1,.73,1.1,.92])
    for j,n in enumerate([c[0],c[1],c[3],c[4]]):
        play('c' if j<2 else 'v',n,b-.22+(.12*j),length,.208*power,[-.19,.25,-.53,.48][j])
    if k==15 or k<8:
        for j,n in enumerate([root+12,c[2],c[3]]):
            play('p',n,b+.047*j,length,.265 if j==0 else .19,(-.2,.19,-.24)[j])
    if k<8:sub(b,root-12 if root>=36 else root,6.42,.09 if k<4 else .18)
    if 3<=k<=14:
        for j in range(8):
            if k==7 and j>4 or k==12 and j<4:continue
            n=c[[0,2,1,3,0,1,3,2][j]]
            play('s',n,b+j+.014,1.31,(.16 if j%2==0 else .09)*power,(-1)**j*.32)
            if k>=8:play('s',n+12,b+j+.048,1.24,.104,(-1)**(j+1)*.52)
    if 8<=k<=14:
        for delay,d,n in [(0,2.82,root),(3,.83,root+12),(4,1.91,root),(6,1.85,root)]:
            sub(b+delay,n,d,.31)
        for j in [1,3,5,7]:
            play('P',c[[2,3,4,3][j//2]]+12,b+j,3,.153,.17*(-1)**(j//2))
for b,n in [(0,74),(3,69),(5,76),(10,71),(15,66),(16,69),(19,64),(21,66),(24,76),(27,73),(29,69),(32,74),(35,69),(37,76),(40,78),(43,76),(45,71),(48,69),(51,74),(53,76),(56,73),(60,69),(96,83),(99,81),(101,76),(120,78),(123,76),(125,74)]:
    play('p',n,b,7.8,.46 if b<32 or b>=120 else .35,.12)
for b,n,d in [(56,76,6),(64,78,6),(70,81,4),(74,76,5),(79,73,4),(83,76,5),(88,74,8),(96,71,5),(101,69,3),(104,74,5),(109,76,3),(112,81,7),(120,78,9)]:
    for dp,p in [(0,.33),(.057,-.39)]:play('v',n,b+dp,d+.86,.186,p,.24)
for b in (0,16,32,42,56,64,80,96,112,120):drum(b,.85 if b>=64 else .55,True)
for b in range(32,62,4):drum(b,.23+(b-32)*.009)
for b in range(48,62):
    ch(b,.113);snare(b,.045*(1+(b-48)/3))
for b in np.arange(60,62.9,.5):snare(b,.16+(b-60)*.058)
for b in range(64,120,4):
    if b==96:continue
    drum(b,.92)
    if b%8==4:drum(b+3,.67)
    snare(b+2,.61)
    for j in range(8):ch(b+j*.5,[.25,.1,.17,.09,.19,.09,.26,.1][j],j==6)
    if b>=108:snare(b+3.5,.21)
sub(120,26,10,.23)
print("Réverbération",flush=True)
def space(a,d,wet):
    x=time(d)
    out=a.copy()
    for c in (0,1):
        ir=noise(d,190,7250)*np.exp(-x*5.2/d)*env(x,.06,.42)
        ir/=np.linalg.norm(ir)
        out[:,c]+=wet*signal.fftconvolve(.8*a[:,c]+.2*a[:,1-c],ir)[:L]
    return out
def render(a):
    return filt(a,29,'highpass')*env(t,.025,1.39)[:,None]
def save(file,a):
    wavfile.write(RUSH/(file+'.wav'),S,(np.clip(a,-1,1)*32760).astype('int16'))
m=render(space(orch,3.02,.37)+space(drums,1.65,.19)+bass)
s=render(wind+space(fx,1.8,.135))
save('ambiances',.88*vol(s))
save('sillage',.94*vol(m))
mix=m+.93*s
mix=np.tanh(mix*1.65)
save('mixage',.90*vol(mix))
(RUSH/'instruments.json').write_text(json.dumps(sorted(used)))
