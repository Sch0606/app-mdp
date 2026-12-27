"""Cache de travail, hors du dossier de livraison."""
from cadre import *
import sys
def source(i,k):
    revision={12:'f',16:'b',17:'e',21:'c',22:'d'}.get(i,'')
    return RUSH/'cadres'/f'{i:02}{revision}-{k:04}.bmp'
def genere(i):
    n=BORNES[i+1]-BORNES[i]
    if all(source(i,j).exists() for j in range(n)):return
    print(i,PLANS[i][:2],flush=True)
    for k,a in enumerate(lecture(PLANS[i],np.arange(n)/n)):
        if not cv.imwrite(str(source(i,k)),a):raise IOError(source(i,k))
if __name__=='__main__':
    (RUSH/'cadres').mkdir(exist_ok=True)
    for i in list(map(int,sys.argv[1:])) or range(len(PLANS)):genere(i)
