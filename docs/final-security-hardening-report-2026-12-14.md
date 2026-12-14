# Clave — Clôture du chantier de sécurité

14 décembre 2026 · Rotation, récupération et sauvegardes · Validation locale sous Windows

**Conclusion.** Sur les coffres synthétiques testés, l’ancien kit reste utilisable avant publication. Après publication, seul le kit de remplacement ouvre la nouvelle génération. Le contrôle porte sur le fichier réellement enregistré. La fusion d’une sauvegarde conserve les enveloppes du coffre courant. Aucune garantie de conservation physique du PDF ou de détection d’un instantané complet.

## 1. Problèmes résiduels confirmés

La comparaison de [l’implémentation v5](phase-3-key-rotation-2026-12-14.md) et de [l’audit du kit](audit-emergency-recovery-phase-3.md) avec les sources locales a confirmé quatre problèmes.

- Le remplacement pouvait aboutir après simple ressaisie du code visible à l’écran. Le PDF généré pendant l’attente était présenté comme utilisable.
- La génération active ne permettait pas d’identifier le document papier correspondant. Une interruption après renommage pouvait précéder le retrait de l’ancienne authentification ou la confirmation à l’écran.
- Les exports v1 à v3 ne contenaient pas d’origine vérifiable. La fusion conservait déjà les accès existants, mais l’utilisateur ne voyait pas de diagnostic après authentification du fichier.
- Un retour à une ancienne copie valide du coffre v5 passait inaperçu. Une erreur de lecture de l’authentification ressemblait à l’absence d’un kit.

Les protections déjà présentes ont été conservées. La rotation tire une nouvelle DEK de 256 bits et rechiffre le document entier. Les enveloppes maître et secours restent indépendantes. Argon2id v19 conserve 65 536 Kio, 3 passes et un parallélisme de 4. AES-256-GCM et le minimum de huit caractères ne changent pas.

## 2. Corrections apportées

- Production et enregistrement du PDF de remplacement en Rust, sans transmission de la clé à React. Nouvelle sélection native du fichier, vérification cryptographique et confirmation distincte.
- Numéro du kit lié à l’en-tête authentifié. Témoin de génération séparé et avertissements au chargement. Distinction entre récupération publiée et échec d’ouverture de la session.
- Réutilisation de la publication v5 pour relire et comparer le résultat d’une fusion avant remplacement, y compris pour un coffre encore au format v4.
- Export v4 avec génération authentifiée. Vérification avant confirmation native de fusion. Compatibilité en lecture des trois versions précédentes.
- En récupération sans mot de passe, un ancien fichier d’authentification sans fichier de données ne suffit plus à publier un coffre vide. Les autres migrations historiques restent disponibles.

## 3. Fichiers de cette intervention

| Périmètre | Fichiers |
| --- | --- |
| Magasin et transaction | `src-tauri/src/store.rs`, `src-tauri/src/store/rotation.rs`, `src-tauri/src/store/rotation/kit.rs` |
| Commandes et consentement | `src-tauri/src/lib.rs`, `src-tauri/src/authorization.rs` |
| Tests Rust et Windows | `src-tauri/src/store/rotation/tests.rs`, `src-tauri/src/native_validation.rs` |
| Interface | `src/App.jsx`, `src/components/auth/LockScreen.jsx`, `src/components/settings/SettingsView.jsx`, `src/components/overlays/RecoveryKitDialog.jsx`, `src/components/overlays/BackupDialog.jsx` |
| Démonstration et parcours | `src/dev/demoTauri.js`, `tests/e2e/features.spec.js` |
| Documentation | Le présent rapport |

Le répertoire de travail contenait déjà les modifications des interventions précédentes. Aucun nouveau paquet, service distant ou droit IPC ajouté. Aucun coffre utilisateur ni sauvegarde de production utilisés. Aucun push ou déploiement.

## 4. Remplacement du kit

1. **Préparation.** Après autorisation native et vérification du mot de passe, le magasin prépare une nouvelle génération en mémoire. L’ancien état reste publié. La préparation expire après cinq minutes ou lors du verrouillage.
2. **Document.** Un PDF A4 porte la mention « PROVISOIRE LORS DE SA CRÉATION », les instructions de confirmation, la clé complète et un numéro public. Ce numéro correspond aux 80 premiers bits de SHA-256 du code normalisé de 160 bits. Il sert au rapprochement visuel. Il ne donne aucun droit d’ouverture.
3. **Enregistrement.** Le sélecteur système choisit un nouveau fichier PDF. Rust écrit et synchronise un temporaire voisin, le publie sans écraser un fichier existant, synchronise le fichier et, sur Unix, le répertoire. Il relit et compare les octets. L’interface reçoit uniquement le numéro.
4. **Vérification.** La personne sélectionne à nouveau le même chemin. Le fichier doit être ordinaire, de taille bornée à 16 Kio et conforme octet pour octet au document attendu. Rust extrait le code de l’emplacement prévu, vérifie sa forme, régénère le document puis dérive la clé de secours. La clé doit déchiffrer l’enveloppe préparée et restituer exactement la DEK attendue. Un autre PDF, une copie déplacée, un fichier réimprimé ou modifié sont refusés.
5. **Activation.** Une invite native identifie le kit vérifié. Au retour, le magasin contrôle la session, relit le PDF et vérifie de nouveau le code avant de publier. La case de confirmation seule et une chaîne transmise par React ne peuvent pas activer un kit.
6. **Révocation.** Le même renommage rend actif le nouveau kit et retire l’ancien du coffre courant. La DEK précédente ne peut plus déchiffrer cette génération. Le verrouillage retire les autorisations, les références et la session de remplissage. L’extension doit être réassociée et le déverrouillage rapide est retiré.

Une rotation ultérieure qui conserve le code conserve aussi son numéro. Pour rester lisible, une ancienne v5 sans numéro est sérialisée sans ce champ. Le numéro apparaît à la prochaine rotation avec le kit. Le parcours de création initiale reste distinct et conserve la transcription, la copie et le PDF depuis React. L’activation renforcée concerne le remplacement et l’ajout depuis les réglages.

**Pour récupérer le coffre**, utiliser la clé inscrite dans le document actif et choisir un nouveau mot de passe. Aucun ancien mot de passe ni trousseau biométrique n’est requis. Les données chiffrées et l’enveloppe correspondante restent indispensables. En v4, conserver aussi le fichier d’authentification associé.

## 5. Comportement après interruption

| Point d’arrêt | État au redémarrage et conduite à tenir |
| --- | --- |
| Après génération, enregistrement ou vérification du PDF, avant publication | L’ancienne génération est active. Toute préparation en mémoire est perdue. Recommencer avec un nouveau fichier. |
| Échec de lecture, mauvaise sélection, annulation de la confirmation | Aucune publication. Nouvelle tentative possible pendant la validité de la préparation. |
| Échec de chiffrement, d’écriture, de contrôle ou de renommage | Le fichier publié reste inchangé. Si la préparation a été consommée, lancer une nouvelle préparation. |
| Après renommage, avant retrait de l’ancienne authentification ou mise à jour du témoin | Le fichier v5 visible prime. Une divergence du témoin produit un avertissement. L’ancien fichier d’authentification ne réactive pas l’ancien kit. |
| Après publication, avant réponse IPC ou chargement de la session | Relire le statut du coffre, puis vérifier le numéro après ouverture. Si la récupération a été publiée, utiliser le nouveau mot de passe. |
| Synchronisation du répertoire incertaine après renommage | Ne pas restaurer automatiquement l’ancien état. Conserver les deux documents et vérifier la génération réellement retrouvée à froid. |

La charge, les enveloppes, la génération et le numéro sont réunis dans le fichier de données. Rust relit le dernier état, contrôle l’égalité des octets temporaires, déchiffre puis compare le document logique entier. Le remplacement utilise [MoveFileExW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw) sous Windows et [NamedTempFile::persist](https://docs.rs/tempfile/latest/tempfile/struct.NamedTempFile.html#method.persist) avec synchronisation du répertoire sur Unix.

La reprise est idempotente. Relire le statut ne publie rien, ne rejoue aucune activation, ne sélectionne aucun temporaire et ne modifie pas le témoin. Une nouvelle récupération explicitement demandée effectue sa propre rotation. Les temporaires orphelins éventuels sont ignorés. Après une fermeture brutale, un PDF provisoire ou un temporaire de création du PDF peut contenir le code en clair sur le support choisi.

## 6. Sauvegardes et restauration

La version **4 de l’export** est indépendante de la version **5 du coffre**. La génération source entre dans les données associées AES-GCM de l’export. En v5, il s’agit de l’identifiant aléatoire du coffre courant. Avant v5, une empreinte SHA-256 de l’enveloppe maître sert de repère de provenance. Aucun secret maître ou kit n’est embarqué. Un lecteur antérieur limité aux exports v3 ne lit pas les nouveaux exports.

Le mot de passe d’export, son sel et sa clé restent autonomes. Le code choisit PBKDF2 pour v1 et v2, Argon2id pour v3 et v4. L’export v1 garde sa convention sans données associées. La génération des anciens exports est indiquée comme inconnue. Les métadonnées des nouveaux fichiers sont contrôlées avant présentation. Une étiquette invalide interdit la fusion.

La confirmation native précise la version et signale une génération identique, différente ou inconnue. Une génération différente peut aussi désigner un autre coffre. Une génération identique n’établit pas la date du contenu. L’interface avertit que des accès supprimés ou obsolètes peuvent réapparaître. La session, le lot, son expiration et la destination sont revérifiés avant fusion.

La restauration ajoute les contenus absents et ignore les doublons identiques. Elle ne remplace ni les enveloppes, ni le kit, ni les moyens d’accès actuels. Les entrées sont rechiffrées sous la clé courante. L’ancien document reste intact jusqu’à la vérification et au renommage. Il n’y a pas d’historique supplémentaire de copies de secours après succès. Aucun export antérieur n’est supprimé. L’export contient les catégories et les accès, sans image complète de l’historique ni de la corbeille.

## 7. Détection du retour à un ancien état

Après une rotation dont la synchronisation a réussi, Clave écrit séparément la génération publique dans un fichier voisin portant l’extension `.generation`. Une absence de témoin sur un coffre v5, une erreur de lecture ou un écart sont signalés. L’ouverture reste possible pour préserver le secours. Le statut avant déverrouillage est indicatif. Seul le déchiffrement authentifie l’en-tête.

| Restauration | Détection obtenue |
| --- | --- |
| Ancien fichier de données seul, génération différente et témoin récent intact | Avertissement de divergence. |
| Ancienne version des données dans la même génération | Le témoin de rotation ne détecte pas ce retour. |
| Plusieurs fichiers, dont l’ancien témoin correspondant | La cohérence locale peut être rétablie sans avertissement. |
| Instantané complet de la machine | Aucune détection fiable avec les seules données restaurées. |

Le témoin est local et modifiable. Il ne fournit ni preuve d’ordre ni compteur sécurisé. Il n’est pas placé dans le trousseau biométrique, dont la disponibilité et la révocation dépendent de la plateforme. Une restauration volontaire, un ancien coffre v5 sans témoin et une interruption peuvent produire des alertes légitimes. Aucune date certaine ou intention malveillante n’est déduite de l’écart.

## 8. Tests exécutés

| Contrôle | Résultat et portée |
| --- | --- |
| `pnpm check` | 183 réussis, 0 échec, 4 exclus par défaut. Trois des quatre essais Windows ont été lancés séparément. |
| `pnpm test:unit` | 88 réussis. |
| `pnpm web:build` | Réussi. Avertissement de taille de certains bundles, sans erreur de compilation. |
| `python -B tests/test_tauri_static_app.py` | 6 contrôles réussis. |
| `pnpm test:e2e --workers=3` | 102 scénarios réussis avec ponts simulés. Le parcours de remplacement vérifie l’absence de clé de remplacement dans l’interface, le refus du mauvais PDF et le numéro affiché après activation. |
| Dernier contrôle ciblé de l’interface | Après ajustement du message en cas de réponse IPC perdue, 8 parcours Playwright réussis, dont un nouveau scénario de publication sans accusé de réception. Sept recoupent la suite précédente. Les tests unitaires JS et la compilation web ont également été relancés avec succès. |
| Vérification des PDF produits par Rust | Deux documents synthétiques relus et rendus avec PyMuPDF. Une page par fichier, sans réparation, mention provisoire, clé complète et numéro correspondant, blocs dans les limites de la page. Aucun code de récupération n’a été affiché dans les journaux. |

Quatre tests Rust supplémentaires ciblent les changements.

- `saved_pdf_is_verified_again_before_commit` contrôle le refus d’écrasement, le mauvais chemin, le document manquant, tronqué, vide, altéré ou trop volumineux et le maintien du numéro après récupération. Les comparaisons portent sur le fichier réellement enregistré.
- `interrupted_process_keeps_one_authoritative_kit` exécute deux processus enfants réels qui sortent sans dérouler les destructeurs. Le premier s’arrête après vérification du temporaire, le second après remplacement avant mise à jour du témoin. Une instance neuve relit les fichiers. Le test vérifie l’accès à une catégorie témoin, le rejet du mauvais kit, la stabilité des lectures répétées, l’alerte après interruption et la détection du retour du fichier seul. L’arrêt est déclenché dans le test Rust, sans tuer le bureau Tauri.
- `backup_origin_is_authenticated_and_merge_keeps_the_current_kit` falsifie la génération, contrôle l’absence de modification en cas de refus, puis restaure des données après changement du mot de passe et remplacement du kit. Le nouveau kit récupère les notes témoins et l’ancien échoue.
- `previous_v5_headers_and_v3_exports_still_open` vérifie la lecture d’un en-tête v5 sans numéro et la fusion d’un export v3 construit avec ses données associées historiques.

Les tests existants couvrent notamment les anciennes DEK, les kits PBKDF2, les exports v1 et v2, la concurrence, les droits à usage unique, l’association de l’extension, le secret biométrique conservé, les échecs de renommage et les erreurs de stockage injectées. L’épuisement physique d’un disque et la coupure de courant ne sont pas simulés par un simple arrêt de processus.

## 9. Validation native

| Plateforme | Résultat |
| --- | --- |
| Windows x64 | Compilation native et exécution des suites Rust. Écritures et renommages sur le système de fichiers local. Trois tests natifs isolés réussis. |
| macOS Intel et Apple Silicon | Les deux `cargo check --locked --target` échouent sur la dépendance objc2-exception-helper faute de compilateur cc pour Apple. Aucun Mac ni environnement Keychain natif disponible. |
| Linux x64 | Compilation croisée arrêtée sur GLib, GObject, GIO et GDK. Le sysroot et la configuration pkg-config de la cible manquent. Aucune exécution Linux. |

Sous Windows, `windows_ipc` contrôle WebView2, les permissions de la fenêtre secondaire, la fusion et la consommation du lot. La décision de consentement est déterministe dans ce test. `windows_cancel_is_not_consent` exerce le dialogue natif et son annulation. `windows_hello_availability_and_absent_test_credential` confirme la disponibilité annoncée de Hello et l’absence d’une identité synthétique. Le test séparé de presse-papiers privé reste exclu, la création de station de test ayant été refusée précédemment.

Un essai distinct via Windows PowerShell et WinRT a créé une entrée PasswordVault à nom aléatoire avec deux valeurs factices successives, contrôlé chacune, retiré l’entrée et vérifié le résultat « élément introuvable ». PowerShell moderne ne résolvait pas le type WinRT, Windows PowerShell l’a chargé. Cet essai ne valide ni une signature matérielle Hello ni l’enrôlement complet du plugin. Les secrets biométriques de substitution dans les tests Rust exercent les enveloppes cryptographiques réelles.

### Procédure manuelle pour les environnements indisponibles

1. Utiliser une session système jetable sans données personnelles et un répertoire applicatif vide. Sur Mac, installer Xcode et les outils de ligne de commande et utiliser l’application signée avec ses droits Keychain. Sur Linux, installer la chaîne native, pkg-config, GTK et WebKitGTK adaptés à Tauri. Exécuter `pnpm check` puis lancer la version locale sur la machine cible.
2. Créer un coffre synthétique, inscrire une valeur témoin, enregistrer le kit initial et exporter une sauvegarde. Fermer complètement l’application, la relancer et récupérer sans l’ancien mot de passe. Contrôler la valeur témoin.
3. Enregistrer un kit de remplacement. Refuser un autre fichier et un PDF tronqué. Quitter avant activation et vérifier que l’ancien kit fonctionne. Refaire le parcours, confirmer le PDF correct, quitter immédiatement, comparer le numéro et contrôler l’acceptation du nouveau kit et le refus de l’ancien.
4. Sur Windows Hello et sur chacun des deux Mac, tester l’enrôlement, le refus de présence, le remplacement, le retrait puis le redémarrage. Vérifier la récupération par le kit, y compris si le trousseau est indisponible. Sur Linux, contrôler le repli sans biométrie. Clave n’y dispose pas d’un fournisseur natif équivalent.
5. Importer l’export antérieur. Contrôler l’avertissement historique, annuler une première fois, confirmer ensuite et vérifier les accès récents et le kit actif. Sur une copie jetable, restaurer le fichier de données seul puis avec son témoin. Noter la différence d’alerte.

## 10. Limites de validation

La sélection effective dans les deux fenêtres natives de fichier n’a pas été automatisée de bout en bout. Le PDF, la persistance, la relecture et les primitives Rust ont été testés sur disque. Le parcours graphique utilise un pont simulé. Aucun essai de capteur réel, d’impression physique, de panne secteur ou de redémarrage complet du bureau sur les quatre plateformes. Aucun audit indépendant.

La vérification ne prouve pas qu’un support restera lisible après la dernière lecture. Le PDF est un secret en clair. Son emplacement doit rester privé et hors synchronisation. Les droits du dossier choisi, la fiabilité matérielle et les éventuelles copies par le système restent déterminants. La première création conserve le parcours historique de remise du kit, sans relecture obligatoire du PDF initial.

## 11. Risques irréductibles avec la seule architecture locale

Un détenteur d’un kit actif et d’une copie intacte du coffre peut récupérer sans mot de passe. Changer le mot de passe conserve volontairement ce kit. Sa divulgation exige un remplacement explicite. Une ancienne copie complète reste déchiffrable avec les secrets valables au moment de sa création. Une sauvegarde chiffrée authentifie son contenu sous son propre mot de passe, sans prouver l’identité civile de son auteur ni sa fraîcheur.

Un instantané qui rétablit tous les fichiers de référence peut rétablir un état ancien cohérent. Une preuve de fraîcheur indépendante nécessiterait un ancrage hors du périmètre restauré, par exemple un véritable compteur matériel monotone ou un témoin externe. Aucun service distant n’a été ajouté. Ni le fichier de génération, ni un numéro interne, ni un trousseau restauré avec la machine n’apportent seuls cette garantie.
