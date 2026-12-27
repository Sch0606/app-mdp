"""Feuille de montage en battements. Le temps absolu est arrondi une seule fois."""
from pathlib import Path
import os

RUSH = Path(os.environ.get("LP_RUSHES", "rushes"))
OUT = Path(os.environ.get("LP_SORTIE", "../renders/La-Plagne"))
FFMPEG = os.environ.get("FFMPEG", "ffmpeg")
FPS, BPM = 25, 164
T = 60 / BPM
DUREE = 48.8
N = round(DUREE * FPS)
W, H = 1920, 816
def frame(b):
    return round(b * T * FPS)

# Temps d'entrée et de sortie dans le plan source, traitement, approche optique,
# hauteur du centre du cadre, intensité de la rampe, abscisse du centre du cadre.
PLANS = [
    (0,   'p36482776', 0.6, 12.75, 'nuit',   1,1.08,.40, 0, .50),
    (8,   'p19492585', 2, 4.5, 'givre', 1.12,1.2,.46, 0, .49),
    (14,  'p34941942', 5.2, 6.55, 'nuit', 1,1.05,.48, 0,.50),
    (16,  'l209', 0,0,'village', 1.05,1.12,.51,0,.49),
    (24,  'p35655931', .35,10.1,'brume', 1.12,1.01,.40,-.37,.50),
    (32,  'v3363', .8,6.6,'pin', 1.07,1,.50,0,.50),
    (38,  'p31807897', 8,14,'or', 1.01,1.11,.45,-.26,.50),
    (42,  'p31572939', 3.9,11.1,'aube',1,1.045,.48, .3,.50),
    (48,  'p6286883', 5.15,1.24,'regard',1.42,1.26,.40,0,.50),
    (52,  'v3356', 7.55,10.85,'aube',1.04,1.11,.53,0,.5),
    (56,  'p35655933', .35,7.15,'aube', 1.09,1,.40,-.43,.5),
    (62,  'p35324156', 1.32,2.4,'clair',1.02,1.1,.56,.63,.5),
    (64,  'p7875576', 10.34,4.62,'poudre',1.27,1.28,.6,.47,.44),
    (72,  'p10599574', 3.1,5.75,'clair',1,1.05,.575,-.53,.5),
    (76,  'v3374', 6.1,13.4,'haut',1.05,1.2,.53,.46,.51),
    (80,  'p11246371', .25,4.87,'ski',1,1.05,.48,-.38,.50),
    (84,  'p36517442', 5.0,7.3,'clair',1.03,1,.687,.34,.5),
    (88,  'p36517442', .25,3.8,'clair',1,1,.27,-.1,.5),
    (92,  'p11297785', .97,2.21,'clair',1,1,.475,.06,.5),
    (96,  'p35777361', .08,7.15,'haut',1.08,1.01,.51,-.55,.5),
    (104, 'l20047152', 0,0,'clair',1.12,1,.608,0,.48),
    (106, 'l20047152', 0,0,'clair',1,1.03,.612,0,.50),
    (108, 'p7875576', 4.52,1.66,'poudre',1.52,1.65,.61,.31,.50),
    (112, 'p854877', 7.1,15.75,'soleil',1.08,1.14,.50,.23,.5),
    (116, 'p854878', 2.45,6.33,'soleil',1.04,1.03,.47,-.25,.5),
    (120, 'p29753521', 9.12,22.94,'final',1,1.04,.45,-.42,.5),
]
BORNES = [frame(p[0]) for p in PLANS] + [N]
def media(id):
    return RUSH/(id+('.jpg' if id.startswith('l') else '.mp4'))
