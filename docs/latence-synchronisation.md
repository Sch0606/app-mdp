# Synchronisation entre deux coffres locaux

Ces mesures locales précèdent la réutilisation du registre. La commande en fin de page
teste la version courante. Le [comparatif sur Supabase](optimisation-synchronisation.md)
reprend les 35 étapes par Internet avant et après optimisation.

Le 27 décembre 2026, sur Windows, l’ajout d’un accès a pris **153 ms en médiane**
du clic sur « Enregistrer » jusqu’à l’apparition de la ligne dans la seconde
fenêtre. Les onze essais vont de 144 à 159 ms.

Les 385 écritures des onze parcours ont atteint le second coffre. La médiane
de coffre à coffre est de **107 ms**. Le 95ᵉ percentile est de 125 ms et
le maximum observé de 195 ms.

## Durées par action

Chaque ligne correspond à onze mesures en millisecondes, dans l’ordre du
parcours. Le chronomètre part avant l’écriture locale et s’arrête après
l’application de la révision sur le second profil. La saisie, les confirmations
et le rendu sont exclus de ce tableau.

| Action | Médiane (ms) | Mini (ms) | Maxi (ms) |
| --- | ---: | ---: | ---: |
| Ajouter un accès | 128 | 119 | 134 |
| Renommer l’accès | 118 | 116 | 126 |
| Modifier l’identifiant | 116 | 112 | 195 |
| Changer le mot de passe | 118 | 115 | 132 |
| Modifier l’adresse du site | 112 | 107 | 125 |
| Modifier l’icône | 112 | 104 | 120 |
| Modifier les notes | 112 | 105 | 124 |
| Ajouter une clé TOTP | 109 | 105 | 116 |
| Retirer la clé TOTP | 110 | 103 | 117 |
| Ajouter aux favoris | 111 | 108 | 115 |
| Retirer des favoris | 107 | 104 | 115 |
| Enregistrer la dernière consultation | 110 | 108 | 127 |
| Créer une étiquette | 107 | 105 | 113 |
| Changer sa couleur | 107 | 105 | 116 |
| Associer une étiquette à un accès | 109 | 104 | 117 |
| Retirer l’étiquette de l’accès | 109 | 104 | 117 |
| Associer deux étiquettes | 104 | 102 | 111 |
| Renommer une étiquette | 109 | 102 | 118 |
| Fusionner deux étiquettes | 104 | 100 | 109 |
| Supprimer une étiquette utilisée | 107 | 101 | 137 |
| Restaurer une version de l’historique | 111 | 102 | 127 |
| Mettre un accès à la corbeille | 109 | 101 | 131 |
| Restaurer l’accès | 106 | 103 | 121 |
| Supprimer à nouveau l’accès restauré | 105 | 101 | 118 |
| Supprimer définitivement l’accès | 106 | 100 | 118 |
| Créer une catégorie vide | 99 | 95 | 111 |
| Importer deux accès ensemble | 103 | 99 | 113 |
| Fusionner les deux doublons | 102 | 100 | 116 |
| Renommer la catégorie | 103 | 99 | 108 |
| Mettre la catégorie et son contenu à la corbeille | 101 | 97 | 104 |
| Restaurer la catégorie et son contenu | 101 | 98 | 107 |
| Supprimer à nouveau la catégorie restaurée | 101 | 100 | 108 |
| Supprimer définitivement la catégorie | 101 | 98 | 132 |
| Vider la corbeille | 100 | 96 | 106 |
| Restaurer la sauvegarde déjà vérifiée | 101 | 97 | 107 |

## Conditions de mesure

- Les deux profils chiffrés et déverrouillés tournent sur le même PC. Chaque série démarre avec un accès fictif, deux profils déjà associés et un canal disponible. Les changements sont envoyés un par un dans le même sens. Ce petit coffre atteint trois accès actifs.
- Le [scénario Rust](../src-tauri/src/cloud/devices/tests/sync_flow/latency.rs) utilise la compilation optimisée, la file automatique, la passerelle du projet et PGlite 0.6.3. Le signal est lu dans les messages produits par le déclencheur SQL, puis livré deux fois par WebSocket en mémoire pour contrôler la déduplication.
- Après chaque étape, le test vérifie la révision reçue et compare les accès complets, les catégories, les étiquettes, les couleurs, la corbeille et l’historique des deux profils. Cette vérification se déroule hors chronomètre.
- Pour l’ajout, une [mesure supplémentaire](../tests/sql/syncLatency.mjs) utilise deux fenêtres Chromium en mode sans interface graphique, l’interface compilée, les animations réduites et un pont Tauri simulé. Le premier formulaire déclenche l’écriture Rust. La seconde fenêtre reçoit la vue du coffre destinataire, puis le test attend que la ligne soit visible.
- L’import mesure l’écriture du lot après sélection. La restauration de sauvegarde démarre après vérification du fichier. Les ajouts et modifications depuis l’extension empruntent les mêmes écritures du coffre. Le temps propre au navigateur et à l’extension avant l’écriture reste hors du tableau.
- La passerelle et le banc communiquent par tubes. L’authentification et le trousseau sont simulés. Ce banc local exclut Internet et le service Supabase hébergé. Les performances d’un second ordinateur et les grands coffres restent à mesurer. L’ordre fixe du parcours peut favoriser les dernières étapes une fois le moteur SQL chargé.

## Reproduire les mesures

Il faut Node.js, pnpm, Rust et le navigateur Chromium de Playwright. Depuis la racine
du dépôt, exécuter ce bloc PowerShell. Les deux dépendances du banc sont
installées dans un dossier temporaire. Le test utilise uniquement des données fictives.
La commande `pnpm demo:sync-bouton` sert à manipuler le bouton séparément.

```powershell
pnpm web:build
if ($LASTEXITCODE) { throw 'Compilation de l’interface impossible' }
$build = cargo test --manifest-path src-tauri/Cargo.toml --release --locked --lib --no-run --message-format=json
if ($LASTEXITCODE) { throw 'Compilation Rust impossible' }
$exe = ($build | ForEach-Object { $_ | ConvertFrom-Json } |
  Where-Object { $_.target.name -eq 'clave_lib' -and $_.executable } |
  Select-Object -Last 1).executable
if (!$exe) { throw 'Binaire de test absent' }
$lab = Join-Path $env:TEMP ('clave-mesure-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $lab | Out-Null
$ancienneInterface = $env:CLAVE_TEST_SYNC_UI
$ancienneAssociation = $env:CLAVE_TEST_PAIRING
Push-Location -LiteralPath $lab
try {
  Set-Content -LiteralPath 'package.json' -Value '{"private":true}' -Encoding utf8
  pnpm add --ignore-scripts '@electric-sql/pglite@0.6.3' '@noble/post-quantum@0.5.4'
  if ($LASTEXITCODE) { throw 'Dépendances indisponibles' }
  $env:CLAVE_TEST_PAIRING = '0'
  $env:CLAVE_TEST_SYNC_UI = '1'
  foreach ($i in 1..11) {
    & $exe 'cloud::devices::tests::sync_flow::sync_latency' --exact --ignored --nocapture --test-threads=1
    if ($LASTEXITCODE) { throw "Échec de la série $i" }
  }
} finally {
  $env:CLAVE_TEST_SYNC_UI = $ancienneInterface
  $env:CLAVE_TEST_PAIRING = $ancienneAssociation
  Pop-Location
}
```

Le banc écrit une ligne `MESURE` par durée en millisecondes. La ligne
`clic_affichage` couvre le même ajout que `ajout`. Elle sert à mesurer en plus le
trajet dans l’interface et reste exclue des statistiques de coffre à coffre.
