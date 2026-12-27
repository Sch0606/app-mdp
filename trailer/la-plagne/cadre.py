"""Décodage des prises, recadrage scope et courbes d'accélération."""
from montage import *
import subprocess, cv2 as cv, numpy as np
from math import sin,pi
cv.setNumThreads(3)

def geometry(plan,u):
    beat,id,start,end,grade,z0,z1,y,ramp,x=plan
    k=u+ramp*(u*u-u)
    t=start+(end-start)*k
    z=z0+(z1-z0)*u
    if beat==88: y=.248+.044*u
    if beat==92: y=.47-.045*u
    if beat==48: y=.405-.055*u
    if beat==104: z=1.38 if u<.48 else 1.01
    if beat==56 and u>.79:z+=.065*((u-.79)/.21)**3
    if beat==64:
        # Conserver le skieur et la poudreuse dans l'axe du panoramique.
        a=[0,.17,.28,.40,.52,.62,.75,.9,1]
        z=np.interp(u,a,[1.11,1.24,1.50,1.68,1.72,1.71,1.8,1.6,1.51])
        x=np.interp(u,a,[.5,.465,.412,.398,.389,.405,.36,.435,.51])
        x-=.059*np.exp(-((u-.48)/.074)**2)
        y=np.interp(u,a,[.57,.675,.72,.69,.623,.616,.68,.70,.69])
    if beat==108:
        x=.55-.19*u
        y=.61+.014*sin(u*pi)
    if beat in (0,16,24,96): x+=.018*(u-.5)
    return t,z,x,y

def cadre(pic,geo,w,h):
    t,z,x,y=geo
    ah,aw=pic.shape[:2]
    s=max(w/aw,h/ah)*z
    matrix=np.array([[s,0,np.clip(w/2-aw*x*s,w-aw*s,0)],
                     [0,s,np.clip(h/2-ah*y*s,h-ah*s,0)]],np.float64)
    return cv.warpAffine(pic,matrix,(w,h),flags=cv.INTER_CUBIC,borderMode=cv.BORDER_REFLECT)

def lecture(plan,us,w=W,h=H):
    b,id,ta,tb,*_=plan
    path=media(id)
    assert path.is_file(),path
    geos=[geometry(plan,u) for u in us]
    if id[0]=='l':
        pic=cv.imread(str(path))
        for geo in geos:yield cadre(pic,geo,w,h)
        return
    cap=cv.VideoCapture(str(path))
    sx,sy=int(cap.get(3)),int(cap.get(4))
    fps=cap.get(5)
    assert fps>0,path
    cap.release()
    # La réduction du capteur 4K utilise Lanczos avant le cadrage subpixel.
    srcw=min(sx,round(1.34*w/2)*2)
    srch=round(sy*srcw/sx/2)*2
    frames=[round(g[0]*fps) for g in geos]
    inv=ta>tb
    if inv:frames.reverse();geos.reverse()
    cmd=[FFMPEG,'-loglevel','error','-threads','4','-ss',str(frames[0]/fps),
         '-i',str(path),'-an','-sn','-filter_threads','3','-vf',f'scale={srcw}:{srch}:flags=lanczos',
         '-frames:v',str(frames[-1]-frames[0]+1),'-f','rawvideo','-pix_fmt','bgr24','-']
    proc=subprocess.Popen(cmd,stdout=subprocess.PIPE)
    pending=[]
    try:
        index=frames[0]-1
        for g,f in zip(geos,frames):
            while index<f:
                buf=proc.stdout.read(srcw*srch*3)
                if len(buf)<srcw*srch*3:raise IOError((path,f,index))
                index+=1
            obj=cadre(np.frombuffer(buf,np.uint8).reshape((srch,srcw,3)),g,w,h)
            if inv:pending.append(obj)
            else:yield obj
        if proc.wait():raise IOError(path)
    finally:
        if proc.poll() is None:proc.kill()
        proc.stdout.close()
    if inv:yield from reversed(pending)

if __name__=='__main__':
    from PIL import Image,ImageDraw
    sheet=Image.new("RGB",(4*320,len(PLANS)*154))
    draw=ImageDraw.Draw(sheet)
    for i,plan in enumerate(PLANS):
        print(plan[:2],flush=True)
        for j,p in enumerate(lecture(plan,[.01,.35,.67,.98],320,136)):
            sheet.paste(Image.fromarray(p[:,:,::-1]),(j*320,i*154))
        draw.text((8,i*154+136),str(plan[:2]))
        if i%4==0:sheet.save(RUSH/"cadres.jpg",quality=88)
    sheet.save(RUSH/"cadres.jpg",quality=91)
