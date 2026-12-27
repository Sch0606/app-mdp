"""Titres en pixels de sortie, tracé du soleil et masques de premier plan."""
from prises import *
from functools import lru_cache
from PIL import Image,ImageFont,ImageDraw
from math import cos,sin,pi
ICE=(242,248,255) # BGR
INK=(47,29,12)
ORANGE=(65,112,255)
def clamp(t):
    return min(1.,max(0.,t))
def ease(t):
    v=clamp(t)
    return v*v*(3-2*v)
def sortie(t):
    return 1-(1-clamp(t))**4
def window(t,duration,attack=.4,fade=.25):
    return ease(t/attack)*ease((duration-t)/fade)
@lru_cache(120)
def lettres(line,face,size,weight,width,tracking):
    f=ImageFont.truetype(str(RUSH/(face+'.ttf')),size*2)
    if face=='sans':f.set_variation_by_axes([weight,width])
    if face=='nunito':f.set_variation_by_axes([weight])
    img=Image.new('L',(round(f.getlength(line)+size*4+max(0,tracking*len(line)*2)),size*4),0)
    d=ImageDraw.Draw(img)
    if tracking==0:
        d.text((size,size*2.7),line,font=f,anchor="ls",fill=255)
    else:
        for i,k in enumerate(line):
            x=f.getlength(line[:i+1])-f.getlength(k)
            d.text((x+size+tracking*i*2,size*2.7),k,font=f,anchor="ls",fill=255)
    img=img.crop(img.getbbox())
    return cv.resize(np.asarray(img),None,fx=.5,fy=.5,interpolation=cv.INTER_AREA)
def paint(im,m,x,y,color,alpha=1,mask=None):
    if alpha<=0:return
    top,left=int(round(y-m.shape[0]/2)),int(round(x-m.shape[1]/2))
    t,l=max(top,0),max(0,left)
    b,r=min(H,top+m.shape[0]),min(W,left+m.shape[1])
    if t>=b or l>=r:return
    a=m[t-top:b-top,l-left:r-left].astype(np.float32)*(clamp(alpha)/255)
    if mask is not None:a*=mask[t:b,l:r]
    region=im[t:b,l:r]
    # Les bords des glyphes sont anticrénelés à double définition.
    three=cv.cvtColor(a,cv.COLOR_GRAY2BGR)
    region[:]=cv.convertScaleAbs(cv.add(cv.multiply(region,1-three,dtype=cv.CV_32F),cv.multiply(three,tuple(map(float,color)))))
def mots(im,line,face,size,x,y,alpha=1,weight=740,width=100,tracking=0,color=ICE,scale=1,mask=None,reveal=1,slant=0,blur=0):
    if alpha<=0 or reveal<=0:return
    m=lettres(line,face,size,weight,width,tracking)
    h,w=m.shape
    if scale!=1 or slant:
        a=np.array([[scale,-slant,h*slant],[0,scale,0]])
        m=cv.warpAffine(m,a,(round(w*scale+h*slant),round(h*scale)),flags=cv.INTER_CUBIC)
    if blur>.42:
        m=cv.GaussianBlur(m,(0,0),blur)
    if reveal<1:
        m=m.copy()
        m[round(m.shape[0]*reveal):]=0
    paint(im,m,x,y,color,alpha,mask)
def disque(im,x,y,r,u,alpha=1):
    if r<1 or alpha<=0:return
    s=round(r*5)
    v=np.linspace(-1,1,s,dtype=np.float32)
    a=np.sqrt(np.clip(1-v**2,0,1))
    m=(abs(v[None,:])<a[:,None]).astype(np.uint8)*255
    # Deux sillons au rayon décroissant dans le soleil.
    q=np.linspace(0,1,160)
    yy=2*q-1
    xx=.29*np.sin(q*2.12*pi-.35)*(q*1.17+.35)+.14-0.44*q
    count=round(sortie(u)*160)
    for n in (-1,1):
        centre=xx+n*(.018+.099*q**2)
        ep=.006+.045*q**2
        if count>2:
            l=np.column_stack([centre-ep,yy])[:count]
            d=np.column_stack([centre+ep,yy])[:count]
            cv.fillPoly(m,[np.int32((np.vstack([l,d[::-1]])+1)*s/2)],0)
    paint(im,cv.resize(m,(round(2*r),)*2,interpolation=cv.INTER_AREA),x,y,ORANGE,alpha)
def chemin(im,pts,u,g=1,col=ORANGE,width=4):
    if u<=0 or g<=0:return
    pts=np.array(pts,np.float32)
    step=np.linspace(0,clamp(u),170)[:,None]
    while pts.ndim<3:pts=pts[None,:,:]
    for _ in range(pts.shape[1]-1):
        pts=pts[:,:-1,:]*(1-step[:,:,None])+pts[:,1:,:]*step[:,:,None]
    line=np.round(pts[:,0,:]).astype(np.int32)
    dx,dy=line.min(axis=0)-width*2
    ex,ey=line.max(axis=0)+width*2
    m=np.zeros((ey-dy,ex-dx),np.uint8)
    cv.polylines(m,[line-(dx,dy)],False,255,width,lineType=cv.LINE_AA)
    paint(im,m,(ex+dx)/2,(ey+dy)/2,col,g)
def piste(f):
    xy=np.array([(5,1418,-17),(10,1270,141),(15,1144,247),(20,990,305),
                 (25,873,393),(30,785,503),(35,714,642),(40,628,758),(44,559,855)])
    return np.column_stack([np.polynomial.Polynomial.fit(xy[:,0],xy[:,c],5)(f) for c in (1,2)])

def titre(im,i,k,accroche='La première',teinte=ICE):
    b=PLANS[i][0]
    t=k/FPS
    d=(BORNES[i+1]-BORNES[i])/FPS
    u=t/d
    if b==0:
        a=window(t+.07,d+.07,.4,.43)
        g=sortie(t/.84)
        disque(im,960,147,32*g,t/1.16,a)
        mots(im,'LA PLAGNE','sans',79,960,252+20*(1-g),a,810,117,-3,scale=1+.09*(1-g),slant=.11)
        mots(im,'ALPES FRANÇAISES','sans',22,960,329,a*ease((t-.3)/.45),550,108,8)
    elif b==8:
        g=sortie(t/.68)
        mots(im,'Cette nuit,','serif',216,960,402+(1-g)*72,window(t,d,.4,.3),scale=.97+.06*u,blur=8*(1-g))
    elif b==16:
        a=window(t,d,.22,.29)
        g=sortie(t/.77)
        mots(im,'il a neigé','sans',185,960,530+(1-g)*84,a*g,740,106,-6,scale=1+.065*(1-g),reveal=g)
    elif b==24:
        g=sortie(t/.74)
        a=window(t+.08,d+.08,.45,.32)
        mots(im,'sur hier.','serif',240,960,385+42*(1-g),a,color=INK,scale=1.025-.06*u,blur=(1-g)*6)
        chemin(im,[(626,542),(830,474),(1140,482),(1284,502)],sortie((t-.42)/1.4),a,ORANGE,5)
    elif b==96:
        a=window(t,d,.38,.15)
        g=sortie(t/.66)
        mots(im,accroche,'serif',187,518,220+45*(1-g),a,scale=.99+.033*u,blur=6*(1-g))
        # Trajectoire mesurée dans le plan zénithal.
        if k>6:
            f=np.linspace(5,min(k-1.6,44),80)
            path=piste(f)
            for offset in (0,9):
                m=np.zeros((H,W),np.uint8)
                cv.polylines(m,[np.int32(path+[offset,0])],False,255,2,cv.LINE_AA)
                paint(im,m,960,408,teinte,.73*a)
    elif b in (104,106):
        # Deux expositions et un arrêt sur le skieur de La Plagne.
        matte=cv.inRange(im,(70,20,0),(255,185,69))
        mask=cv.GaussianBlur(matte,(5,5),.85).astype(np.float32)/255
        if b==104:
            mots(im,'TRACE','tall',714,965,331,1,tracking=-10,scale=1.12-.12*sortie(u*2.8),mask=mask)
        else:
            mots(im,'TRACE','tall',714,961,331,1,tracking=-10,scale=.99+.07*u,mask=mask,color=ORANGE)
    elif b in (108,112):
        t+= (BORNES[i]-frame(108))/FPS
        g=sortie(t/.64)
        a=window(t,8*T,.3,.45)
        mots(im,'est à vous.','serif',207,957,409+48*(1-g),a,scale=.99+.019*t,blur=4*(1-g))
    elif b==120:
        g=sortie(t/.76)
        a=window(t+.04,d+.04,.29,.45)
        disque(im,960,217,60*g,t/1.29,a)
        gg=sortie((t-.10)/.97)
        mots(im,'LA PLAGNE','sans',193,960,423+77*(1-gg),a*gg,835,118,-9,scale=1+.13*(1-gg)+.013*u,reveal=gg,slant=.115)
        mots(im,'LA-PLAGNE.COM','sans',30,960,592,ease((t-.75)/.55)*a,610,108,8.5)
