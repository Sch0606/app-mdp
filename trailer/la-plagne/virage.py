"""Retenez ce virage · maquette de projection privée La Plagne / Clave."""
from sortie import rendu
from lumiere import *
import csv, sys

DEBUT=146.062
TEMPS=[60 if p[0]==62 else p[0] for p in PLANS]
# Positions relevées à la lecture du clip indiqué. Les temps intermédiaires
# gardent la pulsation, sans arrondis cumulés à chaque changement de plan.
ACCENTS={60:168.02,64:169.48,72:172.40,80:175.34,88:178.26,92:179.76,
         96:181.19,104:184.11,112:187.04,120:189.97}
COUPES=[round((ACCENTS.get(b,DEBUT+b*T)-DEBUT)*FPS) for b in TEMPS]+[N]
JADE=(196,249,127)
SAPIN=(67,79,6)
RACINE=Path(__file__).resolve().parents[1]
ICONE=cv.imdecode(np.frombuffer((RACINE/'assets/icon.png').read_bytes(),np.uint8),cv.IMREAD_UNCHANGED)
SIGNE=cv.convertScaleAbs(np.clip((ICONE[:,:,1].astype(float)-126)*2.65,0,255))
CERCLE=np.zeros((100,100),np.uint8)
cv.circle(CERCLE,(50,50),49,255,-1,cv.LINE_AA)
ENCODE=RUSH/'virage-image.mp4'

def symbole(im,x,y,s,g):
    if s<3 or g<=0:return
    face=cv.resize(ICONE,(s,s),interpolation=cv.INTER_AREA)
    t,l=round(y-s/2),round(x-s/2)
    a=face[:,:,3:]*np.float32(g/255)
    zone=im[t:t+s,l:l+s]
    zone[:]=zone*(1-a)+face[:,:,:3]*a

def point(im,x,y,r,a):
    n=round(r*2)
    if n<1 or a<=0:return
    m=cv.resize(CERCLE,(n,n),interpolation=cv.INTER_AREA)
    paint(im,m,x,y,JADE,a)

def trajectoire(im,b,k):
    # Le sillage retrouve les deux courbes du virage vu du ciel.
    # Les six points se placent à intervalles réguliers puis rentrent dans le C.
    t=(BORNES[TEMPS.index(b)]+k-frame(116))/FPS
    if b==116:
        voile_vert=ease(t/1.26)*.65
        im[:]=cv.addWeighted(im,1-voile_vert,np.full_like(im,(38,45,2)),voile_vert,0)
    for j in range(6):
        q=(t-.067*j)
        if q<0:continue
        p=ease(q/.84)
        route=[(1445,-128),(835,362),(349,752),(1165-82*j,408)]
        if b==116 and j in (0,5):
            chemin(im,route,p,.81*ease(q/.2)*(1-ease((q-.38)/.49)),JADE,3)
        x,y=np.array([(1-p)**3,3*(1-p)**2*p,3*(1-p)*p*p,p**3])@np.float32(route)
        v=ease((t-1.26-.034*(5-j))/.47)
        point(im,x*(1-v)+594*v,y*(1-v)+340*v-114*sin(v*pi),
              (6+12*p)*(1-v),ease(q/.22)*(1-v))

def titres(im,i,k):
    b=TEMPS[i]
    t=k/FPS
    d=(BORNES[i+1]-BORNES[i])/FPS
    u=t/d
    if b==0:
        a=window(t+.07,d+.07,.4,.43)
        g=sortie(t/.84)
        if g>0:
            s=round(g*106)
            paint(im,cv.resize(SIGNE,(s,s),interpolation=cv.INTER_AREA),960,142,JADE,a)
        mots(im,'LA PLAGNE','sans',79,960,252+20*(1-g),a,810,117,-3,scale=1+.09*(1-g),slant=.11)
        mots(im,'ALPES FRANÇAISES','sans',22,960,329,a*ease((t-.3)/.45),550,108,8)
    elif b==8:
        g=sortie(t/.68)
        mots(im,'Dans dix ans,','serif',216,960,402+(1-g)*72,window(t,d,.4,.3),scale=.97+.06*u,blur=8*(1-g))
    elif b==16:
        a=window(t,d,.22,.29)
        g=sortie(t/.77)
        mots(im,'que restera-t-il','sans',175,960,530+(1-g)*84,a*g,740,106,-6,scale=1+.065*(1-g),reveal=g)
    elif b==24:
        g=sortie(t/.74)
        a=window(t+.08,d+.08,.45,.32)
        mots(im,'de ce matin ?','serif',222,960,385+42*(1-g),a,color=INK,scale=1.025-.06*u,blur=(1-g)*6)
        chemin(im,[(765,534),(924,491),(1140,482),(1284,502)],sortie((t-.42)/1.4),a,SAPIN,6)
    elif b==96:
        titre(im,i,k,'Retenez ce',JADE)
        for j,(x,y) in enumerate(piste(np.arange(10,36,5))):
            g=sortie((k-11-5*j)/8)
            point(im,x+4,y,11*g,g*ease((d-t)/.21))
    elif b in (104,106):
        matte=cv.inRange(im,(70,20,0),(255,185,69))
        mask=cv.GaussianBlur(matte,(5,5),.85).astype(np.float32)/255
        size=1.078-.078*sortie(u*2.8) if b==104 else .99+.057*u
        mots(im,'VIRAGE','tall',646,960,308,1,tracking=-8,scale=size,mask=mask,color=ICE if b==104 else JADE)
    elif b in (108,112):
        im[:]=cv.convertScaleAbs(im,alpha=1.22)
    elif b==116:
        trajectoire(im,b,k)
    elif b==120:
        im[:]=cv.addWeighted(im,.65,np.full_like(im,(34,41,3)),.35,0)
        if t<.51:trajectoire(im,b,k)
        a=window(t+.04,d+.04,.29,.45)
        g=sortie(t/.69)
        symbole(im,594,340,round(227*g),a)
        gg=sortie((t-.11)/.93)
        mots(im,'Clave','nunito',261,1088,339+66*(1-gg),a*gg,950,100,-9,reveal=gg)
        alpha=ease((t-.45)/.42)*a
        mots(im,'retient vos mots de passe.','nunito',71,960,543+22*(1-ease((t-.45)/.59)),alpha,650,100,-1,color=(222,252,195))

def preparer():
    if not (RUSH/'nunito.ttf').exists():
        from fontTools.ttLib import TTFont
        font=TTFont(RACINE/'empreinte/assets/Nunito.woff2')
        font.flavor=None
        font.save(RUSH/'nunito.ttf')
    i=TEMPS.index(60)
    n=COUPES[i+1]-COUPES[i]
    return list(lecture(PLANS[i],np.arange(n)/n))

def virage(i,j):
    n=COUPES[i+1]-COUPES[i]
    k=round(j*(BORNES[i+1]-BORNES[i]-1)/(n-1))
    return film(i,k,titres,skis[j] if TEMPS[i]==60 else None)

def journal():
    with open('plans.csv',encoding='utf-8-sig') as f:
        rows=list(csv.reader(f,delimiter=';'))
    with (OUT/'Clave-La-Plagne-calage.csv').open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f,delimiter=';',lineterminator='\n')
        w.writerow(rows[0][:6]+['entrée clip (s)','repère','écart image (ms)']+rows[0][6:])
        for i,b in enumerate(TEMPS):
            x,y=COUPES[i:i+2]
            ref=ACCENTS.get(b,DEBUT+b*T)
            w.writerow([i+1,x,y,f'{x/FPS:.2f}',f'{y/FPS:.2f}',b,f'{ref:.3f}',
                'accent mesuré' if b in ACCENTS else 'grille',round(1000*(x/FPS+DEBUT-ref))]+rows[i+1][6:])

def assembler():
    wav=OUT/'La-Plagne-bruitages.wav'
    credit='Maquette privée. Bruitages seuls. Belle Plagne view, Weldon Kennedy, CC BY 2.0, recadrage et étalonnage. https://commons.wikimedia.org/wiki/File:Belle_Plagne_view_(8326372788).jpg | https://creativecommons.org/licenses/by/2.0/'
    subprocess.run([FFMPEG,'-loglevel','error','-y','-i',str(ENCODE),'-i',str(wav),
        '-map','0:v','-map','1:a','-c:v','copy','-af','volume=-9dB','-c:a','aac','-b:a','256k',
        '-bsf:v','h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
        '-metadata','title=La Plagne × Clave — Retenez ce virage','-metadata','comment='+credit,
        '-movflags','+faststart',str(OUT/'Clave-La-Plagne.mp4')],check=True)
    journal()
    subprocess.run([FFMPEG,'-loglevel','error','-y','-ss','41.8','-i',str(OUT/'Clave-La-Plagne.mp4'),
        '-frames:v','1','-q:v','1','-update','1',str(OUT/'Clave-La-Plagne-ouverture.jpg')],check=True)

if __name__=='__main__':
    skis=preparer()
    if 'planche' in sys.argv:
        images=[(0,39),(8,28),(16,44),(24,49),(60,20),(96,35),(96,52),(104,13),(106,12),(116,15),(116,30),(120,5),(120,11),(120,19),(120,62)]
        tiles=[cv.resize(virage(TEMPS.index(b),k),(570,242),interpolation=cv.INTER_AREA) for b,k in images]
        cv.imwrite(str(RUSH/'epreuve2.jpg'),np.vstack([np.hstack(tiles[i:i+3]) for i in range(0,len(tiles),3)]),[cv.IMWRITE_JPEG_QUALITY,95])
    else:
        # Dix images au maximum entre deux images clés pour la reprise après un saut.
        if 'son' not in sys.argv:rendu(virage,COUPES,ENCODE,OUT/'Clave-La-Plagne.jpg',crf=16,gop=10)
        assembler()
