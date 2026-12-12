# Clave — Un seul à retenir

Bande-annonce de 46 secondes au format 16:9. Le fichier livré est `renders/Clave-4K.mp4` en 3 840 × 2 160 à 60 images par seconde, avec une piste stéréo AAC à 48 kHz et 320 kbit/s. Les textes à l’écran permettent de suivre le film sans le son.

Les deux affiches UHD sont dans `renders/Clave-4K-jour.png` et `renders/Clave-4K-nuit.png`. L’archive `renders/Clave-4K-sources.zip` contient le projet et les instruments du film. Les versions antérieures et leurs sources restent disponibles sous les noms `Clave.mp4` (30 s) et `Clave-46s.mp4` (46 s en Full HD).

## Identité de la campagne

La clé est dessinée en creux dans le C de `assets/clave.svg`. Le fichier `renders/Clave-logo.zip` regroupe le symbole, les signatures complètes pour fond clair et sombre en SVG et PNG, et les icônes Windows et macOS. Le nouveau logo est intégré au film. Les icônes du logiciel et du site restent indépendantes de ce dossier.

## Ouvrir le montage

Depuis la racine du dépôt, avec Node.js 24, pnpm et FFmpeg incluant ffprobe dans le PATH, exécuter les commandes suivantes selon le besoin.

```powershell
pnpm dlx hyperframes@0.10.37 preview trailer
pnpm dlx hyperframes@0.10.37 lint trailer
$image = Join-Path ([IO.Path]::GetTempPath()) "clave-image.mp4"
pnpm dlx hyperframes@0.10.37 render trailer --resolution 4k --fps 60 --quality high --browser-gpu --strict --workers 3 --output "$image"
New-Item -ItemType Directory -Force -Path trailer/renders
ffmpeg -n -i "$image" -i trailer/assets/clave.wav -map 0:v:0 -map 1:a:0 -c:v copy -c:a aac -b:a 320k -ar 48000 -movflags +faststart -metadata title="Clave — Un seul à retenir" -metadata:s:a:0 language=fra trailer/renders/Clave-4K.mp4
```

La grille de mise en page mesure 1 920 × 1 080 points. Le préréglage 4K double la densité de rendu de Chromium. Les surfaces WebGL 2 des touches et des reflets calculent directement les 3 840 × 2 160 pixels. La ligne agrandie du coffre provient d’une capture dédiée à 5×. Le son est multiplexé après le rendu, sans réencodage de l’image. Le projet garde une horloge commune pour les transitions entre les onze plans. Les avertissements de structure du linter concernent ce choix de montage. Le mode de réduction des mouvements du navigateur propose une prévisualisation avec des poses fixes et des fondus courts.

## Ajuster le film

- `index.html` contient les titres, les pistes et les images du mode de démonstration de Clave. Les identifiants et les suites de caractères visibles sont fictifs.
- `film.css` définit la composition, les couleurs et la typographie Geist. La licence de la police accompagne les fichiers dans `assets/`.
- `film.js` orchestre la caméra, le curseur, les changements de longueur et les transitions sur la chronologie GSAP.
- `campagne.js` et `campagne.css` ajoutent la révélation du logo, la simulation du formulaire, le partage à usage unique et l’appel au téléchargement. Le formulaire de connexion et le transfert sont des illustrations animées. Le coffre et le bilan de santé utilisent des captures du mode démo.
- `clavier.js` construit le modèle des touches, les marquages et l’éclairage. `mouvement.js` pilote leurs trajectoires.
- `signes.js` dessine et anime les sept pictogrammes. `optique.js` calcule le verre et ses reflets, `optique.css` fixe la mise en page UHD.
- `assets/clave.wav` contient le master stéréo. Les fichiers `renders/Clave-4K-musique.wav` et `renders/Clave-4K-bruitages.wav` commencent au même instant que le film. Chacun a son propre niveau pour être utilisable seul.

## Refaire le son

`orchestre.py` contient la composition, le jeu du piano et des cordes, les synthétiseurs, les percussions, les gestes sonores et le mixage. Le projet Hyperframes utilise directement le master fourni. Pour modifier la partition, extraire l’archive des sources, puis exécuter ces commandes depuis le dossier parent de `trailer` avec Python, NumPy et SciPy.

```powershell
$audio = Join-Path ([IO.Path]::GetTempPath()) "clave-son"
New-Item -ItemType Directory -Force -Path "$audio"
python trailer/orchestre.py trailer/instruments "$audio"
Copy-Item -LiteralPath "$audio/clave.wav" -Destination trailer/assets/clave.wav
```

Le piano droit, les altos, les violons et les violoncelles proviennent de [Versilian Studios Chamber Orchestra — Community Edition](https://github.com/sgossner/VSCO-2-CE), sous [CC0 1.0](https://github.com/sgossner/VSCO-2-CE/blob/master/LICENSE). Les 29 prises utilisées sont incluses dans le sous-dossier `instruments` de l’archive, avec leur licence. Le fichier `instruments.txt` liste leurs chemins d’origine. La musique est une composition originale pour Clave. Les clics, les souffles et les autres bruitages sont synthétisés.

Les exports et l’historique local d’Hyperframes sont exclus de Git. Le film peut être rendu indépendamment de l’application.
