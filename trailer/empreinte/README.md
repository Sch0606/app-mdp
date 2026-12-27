# Clave — Empreinte

Un film de 30 secondes au format 16:9, à 60 images par seconde. Un astérisque de verre vert se détache d’une multitude de signes. On le retrouve dans le coffre, sur les rouleaux du générateur et dans le formulaire de connexion. À la fin du film, la lumière passe dans les sillons d’une empreinte avant de retrouver le C de Clave.

## Montage

| Temps | Plan |
| --- | --- |
| 0 à 5,8 s | Les astérisques s’écartent pour découvrir « Tous vos mots de passe. Un seul à retenir. » |
| 5,8 à 8 s | Le C apparaît en volume et rejoint le nom de Clave. |
| 8 à 12,5 s | La caméra avance dans le coffre jusqu’au bouton de copie. |
| 12,5 à 16 s | Douze rouleaux tirent des caractères puis les masquent. |
| 16 à 20,8 s | L’extension remplit un formulaire sur un site fictif. |
| 20,8 à 26 s | L’empreinte accompagne le message sur le coffre local et l’accès hors ligne. |
| 26 à 30 s | Clave signe le film avec la mention « Gratuit sur Windows et macOS. » |

L’écran du coffre est une capture du mode démo de Clave avec des comptes fictifs. Le curseur et la confirmation de copie sont animés. Les rouleaux, l’empreinte et la connexion dans le navigateur sont des illustrations. Les caractères affichés sont des exemples.

## Choix de mouvement

- Les titres se posent avec un ressort à amortissement critique. La courbe de `film.js` ralentit à l’approche de la position finale sans la dépasser. Voir [Animate with springs, WWDC23](https://developer.apple.com/videos/play/wwdc2023/10158/).
- Les départs et les arrêts des objets sont progressifs. Ce choix s’inspire de l’expérience de suivi d’objets de [Dragicevic et al., CHI 2011](https://doi.org/10.1145/1978942.1979233).
- Les mots démarrent à 44 ms d’intervalle puis la ligne reste fixe pendant la lecture. [Kuraitytė, Bessemans et Nuyts](https://journals.uc.edu/index.php/vl/article/view/4632) ont mesuré des écarts de durée de fixation selon le type d’animation typographique. Le rythme retenu ici vient des essais de montage.

## Prévisualiser ou exporter

Ouvrir un terminal dans le dossier contenant ce fichier. Prévoir Node.js, pnpm et un navigateur compatible WebGL 2. La composition charge GSAP 3.14.2 depuis jsDelivr. La police, les visuels et la bande-son sont locaux.

```powershell
pnpm dlx hyperframes@0.10.37 preview .
pnpm dlx hyperframes@0.10.37 lint .
```

La prévisualisation tient compte de la réduction des animations demandée par le système. Les deux MP4 livrés utilisent les mouvements complets.

Les sept scènes partagent une horloge et deux canevas pour assurer la continuité des objets entre les plans. Le vérificateur HyperFrames recommande de les séparer en sous-compositions. Il émet huit avertissements de structure, sans erreur.

Pour exporter une version avec le son intégré à la composition, arrêter le serveur de prévisualisation puis lancer la commande suivante.

```powershell
pnpm dlx hyperframes@0.10.37 render . --fps 60 --resolution 4k --quality high --crf 15 --browser-gpu --strict --workers 3 --output "$env:TEMP/empreinte.mp4"
```

Pour les fichiers livrés, HyperFrames a rendu l’image seule dans une copie temporaire de la composition sans la balise audio. FFmpeg a ensuite associé la piste stéréo au flux vidéo sans recomprimer l’image 4K. On peut aussi remplacer la bande-son d’un export existant avec cette commande.

```powershell
ffmpeg -i "$env:TEMP/empreinte.mp4" -i assets/empreinte.wav -map 0:v:0 -map 1:a:0 -c:v copy -c:a aac -b:a 320k -ar 48000 -movflags +faststart "$env:TEMP/Clave-Empreinte-4K.mp4"
```

## Modifier les sources

- `index.html` et `studio.css` contiennent les textes, leur position et la typographie.
- `film.js` pilote les entrées, la mise au point, les clics et le déplacement de la caméra dans le coffre.
- `jade.js` calcule le relief des astérisques, du C et les reflets en WebGL.
- `gestes.js` dessine les rouleaux, la connexion, les confirmations et l’empreinte.
- `assets/empreinte.wav` contient le mixage stéréo à 48 kHz. L’archive des sources contient aussi les pistes `pistes/musique.wav` et `pistes/bruitages.wav`. Leur niveau est normalisé individuellement. Utiliser le mixage livré pour conserver l’équilibre et le traitement de la dynamique.

La partition originale à 120 BPM se régénère avec Python, NumPy et SciPy depuis l’archive décompressée. Les prises instrumentales nécessaires sont dans `instruments/`. La commande produit trois fichiers dans le dossier temporaire.

```powershell
python musique.py instruments "$env:TEMP/empreinte-son"
```

## Crédits

Identité et application Clave. Police [Nunito](https://github.com/googlefonts/nunito) sous licence SIL Open Font License 1.1, incluse dans `assets/OFL.txt`. Icônes de services issues de [Simple Icons](https://simpleicons.org/). Les marques appartiennent à leurs titulaires. Les échantillons de piano et de cordes proviennent de [Versilian Studios Chamber Orchestra 2 Community Edition](https://github.com/sgossner/VSCO-2-CE), sous CC0 1.0. La licence accompagne les instruments dans l’archive.
