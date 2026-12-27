"""Contrôle du montage et exports, à partir des plans mis en cache."""
from lumiere import *
import sys,json,time
from concurrent.futures import ThreadPoolExecutor
def planche():
    img=Image.new("RGB",(4*440,7*209))
    dr=ImageDraw.Draw(img)
    for i,(b,id,*_) in enumerate(PLANS):
        n=BORNES[i+1]-BORNES[i]
        p=film(i,int(n*.56))
        x,y=(i%4)*440,(i//4)*209
        img.paste(Image.fromarray(cv.resize(p,(440,187),interpolation=cv.INTER_AREA)[:,:,::-1]),(x,y))
        dr.text((x+4,y+189),str((b,id)))
    img.save(RUSH/'epreuves.jpg',quality=94)
def rendu(composer=film,bornes=BORNES,destination=RUSH/'image.mp4',affiche=OUT/'La-Plagne-affiche.jpg',crf=15,gop=250):
    OUT.mkdir(exist_ok=True,parents=True)
    cmd=[FFMPEG,'-loglevel','error','-y','-f','rawvideo','-pix_fmt','bgr24','-s',f'{W}x{H}','-r',str(FPS),'-i','-',
        '-vf','scale=out_color_matrix=bt709:flags=accurate_rnd+full_chroma_int,format=yuv420p',
        '-c:v','libx264','-preset','medium','-crf',str(crf),'-g',str(gop),'-threads','6','-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709',
        '-movflags','+faststart',str(destination)]
    p=subprocess.Popen(cmd,stdin=subprocess.PIPE)
    start=time.monotonic()
    try:
        with ThreadPoolExecutor(3) as pool:
            for i,plan in enumerate(PLANS):
                print(i,plan[1],round(time.monotonic()-start,1),flush=True)
                def one(k):return composer(i,k)
                for k,raw in enumerate(pool.map(one,range(bornes[i+1]-bornes[i]),buffersize=6)):
                    p.stdin.write(raw.data)
                    if i==25 and k==54:cv.imwrite(str(affiche),raw,[cv.IMWRITE_JPEG_QUALITY,97])
    finally:
        p.stdin.close()
        if p.wait():raise RuntimeError('Encodage interrompu')
def export():
    cmd=[FFMPEG,'-y','-loglevel','error','-i',str(RUSH/'image.mp4'),'-i',str(RUSH/'mixage.wav'),
         '-map','0:v','-map','1:a','-c:v','copy',
         '-bsf:v','h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
         '-af','volume=-2.1dB','-c:a','aac','-b:a','320k','-movflags','+faststart',
         '-metadata','title=La Plagne — La première trace','-metadata','comment=Maquette interne. Musique originale provisoire, Sillage. Belle Plagne view, Weldon Kennedy, CC BY 2.0, recadrage et étalonnage. https://commons.wikimedia.org/wiki/File:Belle_Plagne_view_(8326372788).jpg | https://creativecommons.org/licenses/by/2.0/',
         str(OUT/'La-Plagne-brouillon.mp4')]
    subprocess.run(cmd,check=True)
if __name__=='__main__':
    if 'planche' in sys.argv:planche()
    else:
        if 'son' not in sys.argv:rendu()
        export()
