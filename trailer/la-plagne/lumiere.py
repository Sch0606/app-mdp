"""Étalonnage par séquence, neige en profondeur et raccords de lumière."""
from generique import *
from functools import lru_cache
LOOK={
# contraste, exposition, saturation, température, gain de sortie
'nuit':(1.14,-8,.81,-7,.88),'givre':(1.16,-21,.64,-15,.69),
'village':(1.04,-3,.55,-6,.81),'brume':(1.17,11,.83,8,1.08),
'pin':(1.09,2,.81,4,1),'or':(1.08,2,.68,8,1.02),
'aube':(1.10,7,.9,6,1.01),'regard':(1.1,2,.73,3,.97),
'clair':(1.09,9,.71,-4,1.02),'poudre':(1.15,25,.68,1,1.12),
'haut':(1.12,10,.53,-4,1),'ski':(1.14,12,.92,-5,1.02),
'soleil':(1.21,12,.58,11,.96),'final':(1.1,1,.94,6,.83)}
@lru_cache(40)
def lut(name):
    c,e,sat,w,g=LOOK[name]
    x=np.arange(256,dtype=np.float32)
    b=(x-106)*c+106+e
    # Pied légèrement bleu et épaule couleur ivoire.
    q=np.interp(b,[0,20,60,106,144,195,235,255,310],[6,16,50,101,150,207,236,245,251])
    scale=np.maximum(0,np.sin(x*np.pi/255))**.75
    curve=np.stack([q+14*(1-x/255)-w*scale-5*x/255,q+6*(1-x/255)+3*scale,q-5*(1-x/255)+w*scale],axis=1)
    mat=np.repeat([[.11,.69,.20]],3,axis=0)*(1-sat)+np.eye(3)*sat
    return np.uint8(np.clip(curve*g,0,255)).reshape(256,1,3),mat.astype(np.float32)
X=np.linspace(-1,1,W,dtype=np.float32)[None,:]
Y=np.linspace(-1,1,H,dtype=np.float32)[:,None]
def rgb(a):
    return cv.cvtColor(a.astype(np.float32),cv.COLOR_GRAY2BGR)
VIGNETTE=rgb(1-.17*(X**2+.73*Y**2)**1.65)
@lru_cache(8)
def eclat(x,y):
    src=np.exp(-((X-x)**2+.36*(Y-y)**2)*6)*.61+np.exp(-((X-x)**2+.28*(Y-y)**2)*39)*.26
    return np.uint8(src[:,:,None]*np.array([60,167,245],np.float32))
def grade(raw,i,k):
    b,id,_,_,name,*_=PLANS[i]
    n=BORNES[i+1]-BORNES[i]
    u=k/n
    curve,matrix=lut(name)
    im=cv.LUT(cv.transform(raw,matrix),curve)
    im=cv.multiply(im,VIGNETTE,dtype=cv.CV_8U)
    if b in (108,112):
        im=cv.convertScaleAbs(im,alpha=.73 if b==108 else .61,beta=1)
    if b==120:
        im=cv.convertScaleAbs(im,alpha=1-.32*ease(u*2.7),beta=1)
    if b==96:
        im=cv.convertScaleAbs(im,alpha=.74,beta=1)
    if b in (16,42,52,56,112,116,120):
        x,y,a={16:(.21,-.31,.43),42:(-.75,-.47,.35),52:(.49,-.13,.40),
               56:(-.46,-.68,.37),112:(-.15,-.56,.54),116:(-.2,-.44,.58),120:(.84,-.85,.35)}[b]
        im=cv.addWeighted(im,1,eclat(x,y),a*(.54+.46*sin(pi*u)),0)
    return im

def souffle(im,f,amount):
    # La vitesse, le diamètre apparent et le flou dépendent de la profondeur.
    t=f/FPS
    rng=np.random.default_rng(42)
    for count,s,d,angle,light in [(603,1,123,1,.61),(115,2.1,205,1.2,.37),(23,6,382,1.65,.23)]:
        m=np.zeros((H//2,W//2),np.uint8)
        x,y,v,a=rng.uniform(size=(4,count))
        dx=(x*W-t*d*.49*(.38+v)+26*np.cos(1.82*t+x*50))%W
        dy=(y*H+t*d*(.5+v*.48))%H
        for xp,yp,ap in zip(dx,dy,a):
            cv.circle(m,(round(xp/2),round(yp/2)),round(s*(.29+ap*.82)),int(74+181*ap),-1,cv.LINE_AA)
        m=cv.resize(cv.GaussianBlur(m,(0,0),s*.68),(W,H))
        im=cv.addWeighted(im,1,cv.cvtColor(m,cv.COLOR_GRAY2BGR),light*amount,0)
    return im
@lru_cache(12)
def bruit(k):
    m=np.random.default_rng(k).normal(127,2.45,(H,W)).astype(np.uint8)
    return cv.cvtColor(m,cv.COLOR_GRAY2BGR)
def voile(im,a):
    return cv.addWeighted(im,1-a,np.full_like(im,(238,243,247)),a,0)

def film(i,k,titrage=titre,prise=None):
    b=PLANS[i][0]
    f=BORNES[i]+k
    n=BORNES[i+1]-BORNES[i]
    u=k/n
    im=grade(cv.imread(str(source(i,k))) if prise is None else prise,i,k)
    if b in [0,8,14,16,24,32,48]:
        strength={0:.08+.75*u**4,8:1,14:1.16,16:.88-.47*u,24:.44*(1-u),32:.13,48:.14}[b]
        im=souffle(im,f,strength)
    if b in (8,16,24,32,56,96,120):
        # Surimpression courte. La coupe précède l'extinction du plan sortant.
        if k<9:
            last=BORNES[i]-BORNES[i-1]-1
            prev=grade(cv.imread(str(source(i-1,last))),i-1,last)
            im=cv.addWeighted(im,.48+.52*ease(k/9),prev,.52*(1-ease(k/9)),0)
    titrage(im,i,k)
    # Filés latéraux à la sortie du bois. Plan suivant pris au mouvement.
    for beat in (38,62,64,76,80,84,88,92):
        m=f-frame(beat)
        if abs(m)<4:
            g=(1-abs(m)/4)**2
            kernel=np.zeros((33,91),np.float32)
            cv.line(kernel,(0,32),(90,0),1,3)
            sm=cv.filter2D(im,-1,kernel/kernel.sum())
            im=cv.addWeighted(im,1-.93*g,sm,.93*g,0)
    for beat in [16,24,42,52,64,96,104,120]:
        gap=f-frame(beat)
        if -5<=gap<7:
            g={16:.23,24:.22,42:.16,52:.2,64:.31,96:.53,104:.21,120:.58}[beat]*np.exp(-abs(gap+.5)*.51)
            im=voile(im,g)
    im=cv.addWeighted(im,1,bruit(f%12),.59,-74.7)
    if f<7 or N-f<17:
        im=cv.convertScaleAbs(im,alpha=min(.33+.67*ease(f/7),ease((N-f-1)/16)))
    return im
