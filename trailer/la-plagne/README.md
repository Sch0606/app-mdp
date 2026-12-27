# La Plagne × Clave · Retenez ce virage

> Dans dix ans, que restera-t-il de ce matin ?  
> Retenez ce virage. Clave retient vos mots de passe.

**Projection privée de 48,8 secondes.** Dans l’Explorateur Windows, double-cliquez sur [Projection.cmd](Projection.cmd), puis choisissez « Lancer avec YouTube ». Le [clip de Panic! At The Disco](https://www.youtube.com/watch?v=IPXIgEAGe4U&t=143s) s’ouvre dans une seconde fenêtre. Choisissez vos préférences sur YouTube et lancez la lecture si nécessaire. Laissez les deux fenêtres ouvertes. Utilisez les commandes de YouTube pour faire une pause ou revenir en arrière. Fermez la fenêtre du film pour quitter.

La projection utilise Node.js, Playwright installé dans le projet et Chrome ou Edge, avec un profil temporaire distinct. Elle nécessite Internet. Le lecteur ne copie pas la chanson. Le [MP4 du film](../renders/La-Plagne/Clave-La-Plagne.mp4) contient le vent, les carres et la neige. Il se regarde aussi sans connexion. La projection ne vaut pas autorisation de synchronisation. Aucune licence musicale n’a été obtenue. Il s’agit d’une proposition créative indépendante, sans partenariat validé avec la station.

### Export avec une piste autorisée

Avec un fichier local dont l’utilisation est autorisée, [Exporter.cmd](Exporter.cmd) recherche le passage du morceau à l’aide de cinq séries de niveaux sonores tirées du clip. Il s’agit de repères de rythme, sans enregistrement audio. Ouvrir le lanceur et choisir le fichier MP3, FLAC, M4A ou WAV. On peut aussi le déposer sur le lanceur dans l’Explorateur.

Le script refuse un calage ambigu. S’il trouve le passage, il mélange le titre et les bruitages puis crée `Clave-La-Plagne-High-Hopes.mp4` et le mixage de 48,8 s `Clave-La-Plagne-High-Hopes.mp3` à 320 kbit/s dans le dossier de livraison. L’image est copiée sans réencodage. Aucun fichier existant n’est remplacé. L’export utilise Python, NumPy et FFmpeg. Pour choisir une autre destination, utiliser `python mixage.py "musique.flac" --sortie "D:/Films/Maquette"`.

Le traitement a été vérifié sur un morceau témoin et reste à vérifier avec le fichier autorisé de « High Hopes ».

### Le souvenir du virage

La première question laisse au spectateur dix ans pour oublier le matin qui s’annonce. Le retour de la batterie donne la réponse. Six points jade apparaissent le long du sillage des skis. Dans le nuage de poudreuse, ils s’alignent comme les caractères masqués d’un mot de passe, puis rejoignent la clé de Clave. Le C, déjà aperçu dans le ciel d’ouverture, prend alors son sens.

| Film | Clip | Raccord |
| --- | --- | --- |
| 0 s | 2 min 26,062 s | C de Clave, nuit et lever du jour |
| 21,96 s | 2 min 48,02 s | Impact sur les skis |
| 23,40 s | 2 min 49,48 s | Départ du dernier refrain et bascule dans la pente |
| 35,12 s | 3 min 01,19 s | Sillage dessiné autour de « Retenez ce » |
| 38,04 s | 3 min 04,11 s | Le skieur de La Plagne découpe « VIRAGE » |
| 43,92 s | 3 min 09,97 s | Les points deviennent la signature Clave |
| 48,80 s | 3 min 14,862 s | Fin du fondu |

La [feuille de calage des 26 plans](../renders/La-Plagne/Clave-La-Plagne-calage.csv) distingue les dix accents repérés dans le clip des coupes interpolées sur la grille à 164 BPM. Chaque coupe est placée à l’image disponible la plus proche à 25 images par seconde. Le calage des fichiers et l’écart entre les horloges en lecture sont deux mesures différentes. Les latences du matériel et de la sortie audio peuvent modifier le résultat perçu.

Pour contrôler la projection depuis ce dossier, utiliser `node projection.cjs --controle`. L’option supplémentaire `--interactions` vérifie la pause et un saut de cinq secondes. Ces tests lisent le clip dans un navigateur sans fenêtre avec la sortie audio coupée. Pour refaire le montage à partir du cache des prises décrit plus bas, placer le WAV des bruitages dans le dossier de sortie et exécuter `python virage.py`. Nunito provient de [l’identité de Clave](../empreinte/assets/OFL.txt) et sa conversion requiert fontTools avec Brotli.

## Première version · La première trace

**Brouillon de 48,8 secondes pour visionnage privé.** Le film et l’affiche proposent une identité de campagne indépendante. La station n’a pas validé cette création. Le morceau de Panic! At The Disco n’est pas inclus.

> Cette nuit, il a neigé sur hier.  
> La première trace est à vous.

## Visionnage

Les fichiers se trouvent dans [le dossier de livraison](../renders/La-Plagne/). La version principale est [La-Plagne-brouillon.mp4](../renders/La-Plagne/La-Plagne-brouillon.mp4), au format panoramique 1 920 × 816, 25 i/s, H.264, Rec. 709. [L’aperçu léger](../renders/La-Plagne/La-Plagne-apercu.mp4) mesure 1 280 × 544. Tous deux contiennent le même montage et la composition provisoire « Sillage ». Le son du fichier principal est en AAC stéréo à 48 kHz, avec un niveau intégré de −14 LUFS.

[Le lecteur de comparaison](comparaison.html) s’ouvre directement dans le navigateur, après extraction complète de l’archive. Il lit le MP4 local. Avec un enregistrement autorisé, le bouton « Écouter avec un fichier autorisé » coupe la musique du MP4, joue le fichier choisi et remet les bruitages séparés. Le fichier reste sur l’appareil. Le lecteur ne produit aucun export. Les deux WAV livrés sont normalisés séparément.

## Parti pris

La station propose une [première descente avant l’ouverture générale](https://www.la-plagne.com/decouvrir-la-plagne/domaine-skiable/les-experiences/first-tracks). Ce privilège dure le temps d’un virage. C’est lui qui donne au film sa structure. La nuit recouvre les traces de la veille. Le jour se lève, un masque descend, une carre accroche. Le spectateur devient le premier à écrire dans la neige.

| Temps dans le film | Image et son |
| --- | --- |
| 0 à 5,84 s | Le soleil à deux sillons signe le ciel du mont Blanc. Le vent rapproche les flocons. |
| 5,84 à 11,72 s | La lumière gagne Belle Plagne. Les dernières lettres de « sur hier. » apparaissent dans la brume. |
| 11,72 à 23,40 s | La remontée, les branches, le masque puis le sommet rapprochent le départ. La batterie se retire avant la bascule. |
| 23,40 à 35,12 s | Retour du grave. La caméra suit le skieur, descend au niveau des spatules et prend de la hauteur. La neige envahit l’objectif. |
| 35,12 à 43,92 s | Deux traits suivent le virage. Un skieur photographié à La Plagne traverse le mot « TRACE ». Le dernier passage soulève la poudreuse. |
| 43,92 à 48,80 s | La crête rejoint le soleil. Le nom de la station et son adresse restent seuls à l’écran. |

## Recherche et décisions

- **Faire vivre une action.** La [méta-analyse de van Laer et ses coauteurs](https://www.sciencedirect.com/science/article/pii/S0148296318305356) étudie l’immersion narrative. Ici, un seul geste relie l’attente au départ. Le gros plan du masque prépare le passage aux yeux du skieur.
- **Réserver une surprise.** [Teixeira, Wedel et Pieters](https://www.jstor.org/stable/23142841) ont étudié l’effet de la surprise et de la joie sur l’attention et la rétention. La poudreuse qui masque la caméra à 35 secondes sert de coupe et fait surgir la vue zénithale.
- **Faire sentir l’échelle.** [Berger et Milkman](https://journals.sagepub.com/doi/full/10.1509/jmr.10.0353) relient notamment l’émerveillement à la propension au partage. Le plan du sommet laisse un personnage minuscule émerger devant le massif. Le film ne prédit pas de résultat commercial.
- **Donner une place au spectateur.** La sélection du [Million Dollar Challenge de GoPro](https://gopro.com/en/gr/news/hero8-max-million-dollar-challenge-video-bts) et les [films de ski retenus par Red Bull](https://www.redbull.com/us-en/theredbulletin/best-freeski-edits-of-the-season-2014-2015) inspirent l’alternance entre poursuite et caméra embarquée. Aucun extrait de leurs campagnes n’a été repris.
- **Signer tôt.** Le [retour d’expérience de Google sur la publicité vidéo](https://business.google.com/ca-en/think/search-and-video/youtube-marketing-success-playbook/) soutient une présence précoce de la marque. La première et la dernière image partagent le soleil découpé par les deux skis. La dernière garde une seule destination, la-plagne.com.

## Images et crédits à conserver

Le [journal de montage](plans.csv) donne les sources, les intervalles utilisés, les repères et les licences. Ce montage associe deux photographies de La Plagne à des plans d’illustration. Le télésiège et la forêt vus du ciel sont notamment des prises de vues canadiennes. Avant une campagne présentée comme tournée sur place, remplacer les plans d’illustration par des prises locales documentées et confirmer les autorisations relatives aux personnes et aux marques visibles.

- [Belle Plagne view](https://commons.wikimedia.org/wiki/File%3ABelle_Plagne_view_%288326372788%29.jpg), Weldon Kennedy, [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/). Recadrage, couleur, neige, mouvement et titre ajoutés. Crédit également inscrit dans les métadonnées du MP4.
- [Skieur de La Plagne](https://www.pexels.com/photo/person-skiing-under-clear-sky-20047152/), Nathan Poncet. Arrêt sur image, recadrage et masquage typographique. Les autres plans Pexels relèvent des [conditions Pexels](https://help.pexels.com/hc/en-us/articles/360042295214-Can-I-use-the-photos-and-videos-for-a-commercial-project).
- Les trois prises Mixkit sélectionnées sont sous [Stock Video Free License](https://mixkit.co/license/modal/videoFree/). Les rushes bruts ne sont pas redistribués dans le kit.
- Archivo, Barlow Condensed et Instrument Serif sont fournis avec leurs licences SIL OFL dans l’archive. Instruments [Versilian Studios Chamber Orchestra 2 Community Edition](https://github.com/sgossner/VSCO-2-CE), CC0. Musique de travail originale, piano, cordes, percussions et synthèse. Bruitages de synthèse.

## Reprendre la production

Le [dossier musique](droits.md) contient les repères et un projet de demande de licence. Les MP4 et les pistes sonores sont utilisables directement en montage. Pour recalculer la composition, le kit contient aussi les scripts Python, les polices et les échantillons utilisés. L’environnement de production comprenait Python 3.14, NumPy 2.5, SciPy 1.18, Pillow 12.2, OpenCV 5 et FFmpeg avec libx264.

Depuis le dossier de scripts extrait, créer un dossier temporaire hors du dépôt et y placer les médias de la colonne « fichier » de plans.csv à partir des liens fournis. Copier dans ce dossier les polices du répertoire « polices ». Prévoir 7 Go pour les images de travail. La variable FFMPEG peut pointer vers l’exécutable s’il est absent du PATH. Utiliser un cache vierge si les plans, les médias ou les recadrages ont changé.

```powershell
$env:LP_RUSHES = Join-Path $env:TEMP 'la-plagne-rushes'
$env:LP_INSTRUMENTS = (Resolve-Path './instruments').Path
$env:LP_SORTIE = Join-Path $env:TEMP 'la-plagne-export'
python prises.py
python musique.py
python sortie.py planche
python sortie.py
```

Les temps sont exprimés en battements dans `montage.py`. `cadre.py` pilote les accélérations. `generique.py` et `lumiere.py` produisent les titres, les effets de neige et l’étalonnage. `musique.py` produit le mixage provisoire et les pistes séparées. La commande `python sortie.py son` réassocie ce mixage au rendu image existant sans réencoder la vidéo.
