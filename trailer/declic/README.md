# Clave — Déclic

Deux montages en 16:9 à 60 images par seconde. Les 30 plans suivent le rythme du [clip de Bennie](https://x.com/0xBenniee/status/2133019320791998469). Le C de Clave reste au centre du cadre pendant que les motifs et les objets se succèdent. Le premier accord coïncide avec la première image. La dernière coupe, à 5,90 s, laisse le symbole blanc sur fond noir.

| Montage | Durée | Fichier dans `trailer/renders/` |
| --- | --- | --- |
| Symbole seul | 7,03 s | `Clave-Declic-symbole-4K.mp4` |
| Nom et signature « Vos mots de passe restent chez vous. » | 8,40 s | `Clave-Declic-signature-4K.mp4` |

Chaque montage existe aussi en Full HD, avec le suffixe `1080p`. Les fichiers sont encodés en H.264, avec une piste stéréo AAC à 48 kHz. Les quatre vidéos sont indépendantes de l’application.

## Refaire le rendu

Depuis la racine du dépôt, avec Node.js 24, les dépendances du projet installées par pnpm, Chromium pour Playwright, WebGL 2 et FFmpeg avec libx264. Le script utilise la variable d’environnement `FFMPEG` si l’exécutable est hors du PATH.

```powershell
node trailer/declic/rendu.mjs
```

La commande régénère les quatre MP4. Pour travailler sur une version légère ou extraire des images numérotées à partir de zéro, utiliser un dossier de sortie distinct.

```powershell
node trailer/declic/rendu.mjs --largeur=1280 --sortie="$env:TEMP/clave-720"
node trailer/declic/rendu.mjs --poses=0,78,123,212,250,332,420 --sortie="$env:TEMP/clave-poses"
```

## Modifier le montage

- `son.js` définit les coupes, la durée de chaque édition et la synthèse de l’accord et du déclic. La même liste d’images pilote le son et les décors.
- `animation.js` place le symbole, dessine les formes et anime la typographie.
- `objets.js` calcule le cadenas, le cadran, le disque et les touches du clavier en WebGL 2.
- `feuillage.js` anime les feuilles et projette leurs ombres.
- `rendu.mjs` produit les images, les assemble et encode les deux fins. Les images intermédiaires sont temporaires.

Le logo vient de `trailer/assets/clave.svg`, les pictogrammes du site Clave et les polices Geist de `src/assets/fonts/`. La licence Geist est fournie dans `trailer/assets/LICENSE`. Le bref « bonjour » utilise Edwardian Script ITC si elle est installée et une italique avec empattements à défaut. Tous les décors et les sons sont générés localement. Le rendu ne nécessite ni la vidéo de référence ni un coffre Clave.
