# Clave — Rotation et révocation des clés

14 décembre 2026 · Phase 3 · Revue interne du code et essais sur données synthétiques

La révocation porte sur le coffre courant, après publication d’une nouvelle génération. Une méthode conservée volontairement (par exemple le kit après changement du mot de passe) reste utilisable. Une copie antérieure complète garde ses propres moyens d’ouverture. Il n’y a ni autorité distante ni compteur matériel de fraîcheur.

Point de départ local sur 69692ea, avec les travaux non validés dans Git de la phase 2.3. Une copie du diff et du rapport antérieurs a été conservée hors dépôt, avec contrôle d’application inverse avant modification. Analyse des audits et des phases précédentes, puis vérification des dépendances dans le magasin Rust, les commandes, les adaptateurs système, le remplissage et l’interface. Aucun vrai coffre, kit, export ou identifiant utilisateur utilisé. Aucune publication.

## 1. Hiérarchie précédente

| Matériel | Production et conservation | Usage, accès et révocation antérieurs |
| --- | --- | --- |
| Clé de données (DEK) | 32 octets aléatoires, en mémoire déverrouillée. Très anciennes installations avec fichier de clé brute, migré puis supprimé au mieux. | Chiffre le document v4 contenant catégories, entrées, historique et corbeille. Toute méthode autorisée retrouve la même clé. Une copie de cette clé survit à un simple changement d’enveloppe. |
| Clé maître d’enveloppement | Mot de passe saisi, sel public de 16 octets tiré par OsRng, Argon2id. Dérivée en mémoire. Authentification v1/v2 par PBKDF2-HMAC-SHA256 et vérificateur, v3 sans ce vérificateur. | La section maître du fichier d’authentification contient la DEK chiffrée. Changer le sel et le mot de passe laisse une ancienne section exploitable sur la même DEK. |
| Kit et clé de récupération | 20 octets OsRng, Base32 sans remplissage, huit groupes de quatre. Copie papier, PDF ou autre support sous contrôle de l’utilisateur. Dérivation avec son propre sel. | Une seconde enveloppe de la DEK s’ouvre sans le mot de passe. L’ancienne enveloppe copiée reste exploitable tant que la DEK ne change pas. |
| Déverrouillage rapide | Ancien secret pouvant être le mot de passe, puis DEK encodée en Base64, protégée suivant le système (§ 6). | La suppression du trousseau ne retire pas les copies déjà sorties. |
| Sauvegarde | Mot de passe d’export, sel aléatoire et clé dérivée indépendamment. | Chiffre les catégories exportées. Le mot de passe du fichier reste valable pour cette copie, indépendamment du coffre. |

Les anciens formats d’entrées et les documents en clair pris en charge passent par les migrations existantes. La politique de création reste de huit caractères minimum après retrait des espaces de bord. Un ancien secret plus court reste lisible pour la migration.

## 2. Problèmes identifiés

Le changement d’enveloppe permettait de réutiliser une DEK mise en cache. Le remplacement du kit prenait effet avant la sauvegarde et la vérification par la personne. Deux remplacements indépendants des données et de l’authentification auraient créé une fenêtre où les clés et le document pouvaient diverger. Le jeton d’association du navigateur survivait à un simple verrouillage. Une invite ou une réponse système déjà ouverte pouvait aussi terminer après changement de session.

## 3. Hiérarchie après rotation

Le format v5 réunit un en-tête et une charge chiffrée dans le fichier de données. Chaque opération génère une DEK indépendante de 256 bits et un identifiant public aléatoire de 256 bits. Les enveloppes maître et secours gardent le format interne d’authentification v3, avec de nouveaux sels. La troisième enveloppe, facultative, est ouverte par une clé aléatoire distincte de 256 bits conservée par le système. Aucune ancienne DEK n’enveloppe la suivante.

| Autre capacité | Origine, conservation et durée |
| --- | --- |
| Références, autorisations, import, ouverture et remplissage | Clé aléatoire de références HMAC en mémoire, tickets et identifiants de session temporaires, autorisations natives liées à l’action et à la session. Le verrouillage renouvelle la clé et l’époque, retire les propositions et les opérations en attente. |
| Extension | Jeton de 48 caractères aléatoires OsRng dans la configuration locale et chez l’extension. Défis à usage unique, HMAC et clés de canal HKDF-SHA256. À la prochaine consultation, comparaison de génération sous verrou, nouveau jeton et purge des défis si elle diffère. Échec d’écriture bloquant pour l’utilisation du jeton. L’époque est revérifiée pour les lectures et la session pour les propositions. Réassociation requise. |
| Presse-papiers | Marquage et contrôle HMAC privés au processus. Expiration du suivi puis tentative d’effacement conditionnel. Les copies externes et historiques ne sont pas récupérables par Clave. |
| Partage | Clé aléatoire indépendante de 32 octets dans le fragment du lien. L’expiration ou la suppression du partage relève du service. Une rotation locale ne retire ni le lien ni les données déjà reçues. |
| Secrets des entrées | Mots de passe et graines TOTP fournis ou générés à la création, protégés par la DEK au repos. Ils sont rechiffrés à l’identique. Leur révocation chez chaque fournisseur reste distincte. |

## 4. Changement du mot de passe maître

L’action exige une session ouverte, la confirmation native, le mot de passe actuel et, si un kit existe, sa clé. La nouvelle valeur doit être différente. Rust vérifie que le kit ouvre bien la DEK courante. Il ne dispose pas du secret du kit et ne peut pas conserver son enveloppe telle quelle après rotation. En cas de perte, créer et confirmer d’abord un nouveau kit avec le mot de passe actuel.

Chaque nouvelle enveloppe est rouverte puis sa clé comparée à la nouvelle DEK avant publication. Le coffre entier est rechiffré. Après succès, fermeture de session, désactivation du déverrouillage rapide, réinitialisation du remplissage et des caches et tentative de retrait du secret système. L’ancien mot de passe et l’ancienne DEK échouent sur la génération publiée.

## 5. Kit de secours

La création initiale conserve son parcours. Pour remplacer un kit ou en ajouter un depuis les réglages, il faut confirmer l’opération et saisir le mot de passe. Rust prépare uniquement en mémoire la nouvelle DEK et les enveloppes. Le code est affiché pour transcription ou téléchargement PDF. L’ancien kit reste actif. La personne confirme avoir enregistré le nouveau, ressaisit sa clé et approuve l’activation native. Rust dérive la clé à partir de cette saisie et vérifie l’ouverture de la nouvelle enveloppe. Une erreur de saisie permet une nouvelle tentative pendant le délai.

L’attente expire après cinq minutes, ou plus tôt sur verrouillage, annulation ou fermeture. Une nouvelle préparation remplace la précédente. Le fichier provisoire éventuel ne devient jamais un moyen d’ouverture. Si la publication échoue, recommencer la préparation et écarter le PDF non activé. La vérification prouve la validité du code saisi, sans prouver que le PDF a été conservé.

La récupération depuis l’écran verrouillé utilise uniquement la clé du kit et un nouveau mot de passe. Elle conserve le kit avec un nouveau sel, renouvelle la DEK, retire la biométrie et délivre un nouveau ticket d’ouverture après succès. La normalisation historique et les enveloppes de secours PBKDF2 restent lisibles.

## 6. Biométrie et révocation

Activation, remplacement et retrait renouvellent la DEK. Le mot de passe et le kit actif sont revérifiés. L’activation écrit le nouveau secret système avant publication, sans verrou du coffre pendant l’appel système. L’époque et l’autorisation sont contrôlées à nouveau au retour. Un échec peut imposer un nouvel enrôlement si le trousseau a déjà changé. Le mot de passe et le kit précédents ouvrent toujours le coffre non basculé.

Le retrait publie une génération sans enveloppe biométrique avant la tentative de suppression système. Une copie système conservée échoue donc cryptographiquement. Les réglages signalent les erreurs de nettoyage détectées. La récupération poursuit l’ouverture même si ce nettoyage échoue. La présence d’une entrée système ne constitue pas une preuve d’accès. En v5 le chemin biométrique n’essaie jamais le secret comme mot de passe ou comme DEK brute.

- Windows utilise tauri-plugin-biometry 0.2.8. Le code de la dépendance combine KeyCredentialManager, signature Windows Hello, dérivation SHA-256, AES-CBC avec remplissage et IV déterministe lié au domaine, puis PasswordVault. L’enveloppe Clave AES-GCM vérifie la clé récupérée. Le retrait de l’entrée PasswordVault ne prouve pas l’effacement de toutes les clés Hello. Certaines erreurs de recherche peuvent être assimilées à une absence.
- macOS utilise LocalAuthentication et Keychain. La variante Data Protection utilise WhenUnlockedThisDeviceOnly et UserPresence. Le repli sur le trousseau de session et l’authentification du propriétaire peuvent autoriser le mot de passe de l’appareil. Aucune garantie de liaison au jeu actuel d’empreintes.
- Linux ne dispose pas d’un fournisseur biométrique équivalent dans ce chemin de code. Aucun stockage de remplacement en clair. Le mot de passe et le kit restent disponibles.

Un changement d’appareil ou de biométrie système ne déclenche pas automatiquement de rotation. Un très ancien enrôlement contenant le mot de passe lui-même exige de changer aussi ce mot de passe si une copie a pu sortir du système.

## 7. Publication transactionnelle

Les commandes utilisent le magasin partagé sous verrou, un verrou de cycle de vie pour les appels système et un verrou de publication dans le processus. Le programme utilise aussi le module Tauri d’instance unique. Le code ne coordonne pas deux machines modifiant le même dossier.

1. Vérifier la session et relire le dernier état avec l’ancienne DEK. Les modifications réalisées pendant la préparation du kit sont incluses. Une autre rotation déjà publiée rend cette lecture impossible avec l’ancienne clé.
2. Sceller l’état complet, vérifier les bornes, écrire un temporaire voisin et synchroniser son contenu. Relire le fichier, comparer les octets, déchiffrer et comparer le document logique entier.
3. Vérifier de nouveau la session et remplacer le fichier de données en une opération de renommage sur le même volume. Windows utilise [MoveFileExW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw) avec remplacement et écriture synchrone demandée, sans copie entre volumes. Sur Unix, [NamedTempFile::persist](https://docs.rs/tempfile/latest/tempfile/struct.NamedTempFile.html#method.persist) précède la synchronisation du répertoire.
4. Le fichier v5 est désormais la seule autorité. Après synchronisation réussie, remplacer au mieux l’ancienne authentification séparée par un marqueur public. Les nettoyages ultérieurs ne rétablissent jamais une clé révoquée. Les sauvegardes courantes du document v5 vérifient l’état chiffré existant avant de réutiliser son en-tête.

## 8. Reprise après interruption

| Situation | Comportement attendu sur un stockage local respectant le renommage atomique |
| --- | --- |
| Échec de dérivation, déchiffrement, chiffrement ou validation | Aucun remplacement du fichier de données. Le code provisoire n’est pas actif. |
| Manque de place, écriture incomplète, perte du temporaire, échec du renommage | L’opération échoue. L’ancien état publié reste la référence. Un temporaire chiffré orphelin est ignoré au lancement. |
| Arrêt après renommage, avant retrait de l’ancienne authentification ou du secret OS | Au redémarrage, la v5 publiée prime. Le reliquat ne permet pas de déchiffrer cette génération. |
| Échec de synchronisation Unix du répertoire après renommage | L’état visible reste publié, le retrait du fichier d’authentification est différé. Cette incertitude de durabilité n’est pas remontée à l’interface. Après panne électrique, la persistance du renommage dépend du stockage. |
| État publié endommagé | Refus d’ouverture. Pas de sélection automatique d’une ancienne copie ou d’un temporaire. Une sauvegarde indépendante peut être nécessaire. |

Conserver les deux kits jusqu’à confirmation du résultat en cas d’arrêt au moment de la publication. La garantie dépend du système de fichiers, des caches et du support. Les tests injectent des erreurs et rouvrent les fichiers. Ils ne reproduisent pas une coupure d’alimentation physique.

## 9. Compatibilité et sauvegardes

Aucune conversion v5 à la seule ouverture d’une v4. L’activation d’un kit, la modification du mot de passe, la récupération et les changements biométriques déclenchent la migration annoncée. Les anciennes versions de Clave ne savent pas ouvrir un coffre v5. La création initiale et les migrations historiques restent distinctes.

Les sauvegardes v1 à v3 restent importables avec leur mot de passe. Les versions antérieures à la v3 utilisent PBKDF2, la v1 n’a pas les données associées des suivantes. L’export v3 chiffre les catégories avec sa propre clé Argon2id et authentifie les paramètres. Ce fichier ne constitue pas une image complète de l’historique et de la corbeille. Importer des entrées ne restaure aucune ancienne enveloppe. Ni les exports ni les copies de répertoire déjà sortis de Clave ne sont révoqués.

## 10. Intégrité cryptographique

- Argon2id v19, 65 536 Kio, 3 passes, parallélisme 4, sortie 32 octets. Sels indépendants de 16 octets. Paramètres historiques bornés avant dérivation. AES-256-GCM existant, nonce aléatoire OsRng de 96 bits par chiffrement. Le risque de collision est probabiliste.
- Les données associées des enveloppes distinguent rôle, version, paramètres et sel. La biométrie lie son rôle à la génération. Le document v5 authentifie la sérialisation Rust de l’en-tête complet, génération et enveloppes comprises. Les champs publics servent à orienter l’ouverture avant vérification. La preuve finale est le déchiffrement authentifié du contenu.
- Préserver l’ordre et la représentation des champs à la sérialisation. La lecture rapide attend le préfixe compact produit par Clave. Une réécriture JSON externe peut rendre le document illisible. La lecture de l’en-tête est bornée à 16 Kio et celle du document à 256 Mio.
- Les clés temporaires, blocs Argon2, mots de passe et tampons sensibles utilisent Zeroizing lorsque possible. Les copies internes des bibliothèques, du système, du transport IPC et du moteur JavaScript ne sont pas toutes effaçables. Un PDF contient le secret en clair.
- La génération aléatoire distingue les états sans établir leur ordre. Le remplacement de tout le répertoire par une copie valide antérieure reste indétectable localement. Voir aussi les principes de [gestion du cycle de vie des clés de l’OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Key_Management_Cheat_Sheet.html).

## 11. Fichiers de la phase 3

- `src-tauri/src/store.rs`, `src-tauri/src/store/rotation.rs` et `src-tauri/src/store/rotation/tests.rs` pour le stockage, la migration et les essais.
- `src-tauri/Cargo.toml` pour la fonctionnalité Windows de gestion des fichiers de windows-sys.
- `src-tauri/src/lib.rs`, `src-tauri/src/authorization.rs`, `src-tauri/src/macos_biometry.rs`, `src-tauri/src/autofill.rs`, `src-tauri/src/native_validation.rs` et `src-tauri/permissions/clave.json` pour les commandes, les autorisations et les intégrations.
- `src/App.jsx`, `src/components/auth/LockScreen.jsx`, `src/components/settings/SettingsView.jsx`, `src/components/overlays/RecoveryKitDialog.jsx`, `src/dev/demoTauri.js` et `tests/e2e/features.spec.js` pour les parcours et les tests.
- Le présent rapport. D’autres fichiers du diff local appartiennent à la phase précédente.

## 12. Tests et résultats

- `pnpm check` sous Windows a exécuté 179 tests réussis, aucun échec et quatre essais natifs exclus par défaut. Trois ont ensuite été exécutés séparément.
- Onze tests du module de rotation vérifient le rejet direct de l’ancienne DEK, du secret système conservé, du mot de passe précédent et du kit remplacé. Ils couvrent aussi relecture après redémarrage, annulation, expiration, dernière modification avant confirmation, concurrence, en-tête et charge altérés, trousseau simulé, sauvegarde et restauration, historique et corbeille.
- Les injections StorageFull interviennent après chiffrement, création, écriture, synchronisation et vérification. Les essais modifient aussi réellement le temporaire synthétique ou le retirent pour faire échouer le renommage. Un autre scénario restaure le reliquat de l’ancienne authentification après publication. Aucun disque de travail n’a été rempli.
- Les suites d’autorisation et d’association vérifient la révocation d’une permission, d’une référence, d’un jeton et d’un défi après réouverture. Les tests historiques couvrent la migration PBKDF2, les anciennes sauvegardes et la lecture sans kit.
- `pnpm test:unit` a réussi les 88 tests. Les six contrôles de `python -B tests/test_tauri_static_app.py` passent. `pnpm web:build` réussit avec un avertissement sur la taille des bundles.
- `pnpm test:e2e --workers=3` a réussi les 102 tests Playwright, dont la récupération sans mot de passe, le kit initial, le refus puis la confirmation, l’annulation, le maintien du kit lors du changement de mot de passe et le retour d’une erreur de nettoyage système. Les ponts IPC de ces tests sont simulés.

## 13. Validation des plateformes

| Cible | Résultat et portée |
| --- | --- |
| Windows x64 | Compilation et tests Rust, remplacement de fichiers réels en répertoire temporaire, intégration WebView2 et refus IPC dans la fenêtre secondaire, annulation du dialogue natif, interrogation Windows Hello disponible et absence d’une entrée synthétique aléatoire. |
| macOS Intel et Apple Silicon | Adaptateur examiné et raccordé. Les deux essais de compilation croisée s’arrêtent sur objc2-exception-helper faute de compilateur cc. Ni compilation complète ni exécution native confirmée. |
| Linux x64 | Compilation croisée arrêtée dans GLib, GObject et GIO faute de sysroot pkg-config configuré. Pas d’essai natif. |

Les trois tests Windows isolés sont `native_validation::windows_ipc`, `native_prompt::windows_cancel_is_not_consent` et `native_validation::windows_hello_availability_and_absent_test_credential`. Le test de presse-papiers privé reste exclu après le refus de création de station Windows observé en phase 2.3. Les scénarios de suppression impossible et de secret conservé testent le comportement cryptographique avec des valeurs synthétiques. Aucun cycle d’écriture, lecture avec présence utilisateur et suppression du trousseau réel n’a été réalisé. Aucun audit indépendant.

## 14. Risques restants

Les anciennes données copiées restent accessibles avec leurs secrets. Le contrôle total du poste, la capture d’une session déjà ouverte, la modification hostile du répertoire entre vérification et renommage et la substitution de la configuration d’association dépassent ces garanties. Une autorisation révoquée ne retire pas un secret déjà transmis. Le jeton d’association est conservé localement et suppose des droits d’accès privés sur le profil. Le maintien volontaire d’un kit compromis maintient un accès au coffre. Le remplacer explicitement.

## 15. Limites connues

Le trousseau système et le système de fichiers ne partagent pas de transaction. L’activation vérifie l’enveloppe en mémoire et dépend du succès déclaré par le fournisseur pour l’enregistrement. Une entrée absente ou inutilisable peut exiger une nouvelle activation. Le remplacement des fichiers ne garantit pas l’effacement physique sur SSD, journal ou instantané. Le contrôle de réutilisation porte sur le mot de passe courant, sans historique des mots de passe maîtres. La rotation mobilise plusieurs copies du document en mémoire et exige l’espace d’une seconde copie chiffrée.

## 16. Recommandations avant diffusion

1. Sur des profils jetables Windows, macOS Intel et Apple Silicon, tester avec un coffre synthétique l’enrôlement réel, la lecture, le refus, le changement de biométrie, la perte du trousseau, le remplacement et le retrait. Sur Linux, vérifier le repli sans biométrie. Exécuter les tests Rust et d’intégration sur chaque hôte.
2. Sur volumes de test NTFS, APFS et ext4, interrompre le processus et la machine virtuelle autour de chaque synchronisation et renommage. Contrôler à froid les deux kits, les mots de passe et l’intégralité des données. Tester quota, fichier occupé et échec de synchronisation du répertoire. Signaler séparément la publication et une durabilité incertaine.
3. Faire auditer la migration, les dépendances biométriques, la sérialisation authentifiée et les limites de concurrence. Conserver des fixtures v5 de référence pour les prochaines versions.
4. Pour détecter le retour à un instantané complet, étudier un compteur monotone matériel ou un témoin externe authentifié liant identité du coffre, séquence et empreinte de génération. Définir d’abord la reprise après interruption, le changement de machine, le fonctionnement hors ligne et la restauration volontaire. Un compteur stocké à côté du coffre serait restauré avec lui.
