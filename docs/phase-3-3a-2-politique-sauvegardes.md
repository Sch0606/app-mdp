# Clave Cloud · Politique des sauvegardes quotidiennes

26 décembre 2026 · Phase 3.3A.2 · Préparation locale, données de test uniquement.

**Objectif de conservation** — Un point par coffre et par jour UTC, pendant sept journées réussies. Le premier jour produit un point. Le septième en produit sept au total. Le huitième remplace le plus ancien après contrôle de la nouvelle copie. Aucune sauvegarde hébergée n’a été créée. Le projet Free n’a pas de planificateur actif d’après le [dernier relevé disponible](audit-supabase-2026-12-26.md).

## Ce qui est sauvegardé

La [migration (en attente)](../supabase/en_attente/20261226165458_clave_daily_backups.sql) copie exactement les octets de `public.clave_vaults.ciphertext` dans `clave_internal.vault_points`. Le modèle actuel admet un coffre par propriétaire. Le registre associe ce propriétaire à un identifiant de coffre unique. Une ligne sans registre ne permet pas de déduire ce périmètre et entraîne une erreur isolée.

Le [prototype natif](../src-tauri/src/store/rotation/archive.rs) relit le conteneur v6 complet sous verrou, vérifie les paramètres Argon2id existants et ouvre le document localement pour le valider. Le marqueur de compatibilité `legacy_access` peut aussi être présent à la création d’un coffre neuf. Les contrôles portent donc sur la version d’authentification et sur les profils de dérivation effectivement utilisés. Les anciens profils ne sont pas publiables par ce chemin. Aucun changement de format local ni de paramètre cryptographique.

Le paquet de transport proposé protège **également l’en-tête local**, y compris les emplacements de clés enveloppées. Rust emploie la primitive AES-256-GCM existante avec le secret de synchronisation de 32 octets de l’époque concernée. Le support de secours du coffre reste local et conserve son seul usage. Il n’entre ni dans la dérivation de la clé Cloud ni dans une preuve serveur.

| Zone | Contenu et vérification |
|---|---|
| Octets 0 à 19 | Marqueur ASCII `CLV6`, époque puis révision sur huit octets chacune, ordre réseau, valeurs positives compatibles avec `bigint`. |
| Suite | Nonce aléatoire de 12 octets, document v6 intégral chiffré, étiquette GCM de 16 octets. Surcoût binaire total de 48 octets. |
| Données associées | Domaine `clave/cloud/document/v1`, identifiants binaires du projet logique, du compte et du coffre (16 octets chacun), puis les 20 octets du préfixe. La modification du contexte invalide l’ouverture. |
| Métadonnées SQL | `owner_id`, `vault_id`, `day_utc`, `created_at`, `revision`, `epoch`, `format`, `size_bytes`, `digest` de 32 octets et `verified_at`. La date de vérification est nulle avant succès. |
| Données observables | Tailles, horaires, rythme des révisions, égalité des instantanés, identifiants techniques et empreintes. Aucune fiche ou clé utilisable en clair. |

Ce contrat supplémentaire est **expérimental**. Il faut le faire relire avant la première écriture. L’UUID logique du projet, le secret d’époque et l’identité du coffre devront provenir de l’état validé sur le poste. Le test utilise un secret aléatoire éphémère. Le transport du bureau n’est pas branché. Ne jamais téléverser le fichier local brut, un export métier ou le PDF.

## Création et rétention

1. Un travail serveur appelle `clave_internal.archive_daily()`. Un verrou consultatif de transaction exclut deux exécutions concurrentes. L’heure de départ serveur détermine le jour UTC de tout le lot, indépendamment du fuseau de la connexion. La fonction n’accepte ni date ni identifiant client.
2. La requête sélectionne au plus 16 sources sans point validé pour ce jour. Les propriétaires jamais en échec passent avant les tentatives à reprendre, puis les erreurs les plus anciennes sont réessayées. La révision, le document et l’époque proviennent de la même vue SQL. Une modification ultérieure attend le point du lendemain. Le point représente le moment de la copie, sans prétendre représenter la clôture du jour.
3. Un sous-bloc transactionnel par propriétaire insère une copie indépendante à l’état non vérifié. La clé primaire `(owner_id, vault_id, day_utc)` interdit les doublons. Même révision et même empreinte deux jours de suite donnent deux points.
4. Le serveur relit la ligne, vérifie la portée, la version, l’époque, la révision, la taille et l’égalité octet par octet avec la source. Il recalcule SHA-256 sur le document stocké. Après mise à jour de `verified_at`, il contrôle à nouveau le résultat.
5. Le serveur écarte uniquement les points validés au-delà des sept plus récents pour ce même couple propriétaire et coffre. Une interruption avant validation de la transaction annule aussi les suppressions. Le huitième point doit pouvoir tenir en base avant cette étape.
6. La fonction renvoie les compteurs `saved` et `failed`. Une erreur par coffre annule son sous-bloc et conserve au plus un horodatage de reprise dans `archive_failures`. Aucun détail de requête ou document n’y figure. Une annulation globale, une panne ou un manque d’espace empêchant même d’écrire ce marqueur impose de contrôler également l’état du planificateur et les jours manquants.

**Limites de la vérification.** SHA-256 et la comparaison de la source attestent la fidélité de la copie. Le serveur ne peut pas vérifier l’étiquette GCM, la cohérence de l’horloge interne, la disponibilité des clés ou l’authenticité d’une source déjà altérée. Une base malveillante peut remplacer un document et recalculer une empreinte. Seul un appareil disposant du contexte correct vérifie l’authenticité. En 3.3B, exiger un engagement signé sur le document publié, sa révision et son époque, ainsi qu’une comparaison atomique de révision. Une révocation changeant l’époque avant la republication du document bloque la sauvegarde de cet état incohérent. La coordination des deux opérations est une condition d’ouverture.

En cas d’erreur sur une journée entière, conserver les sept derniers jours **réussis** et signaler le trou. Une relance ne reconstitue pas le passé. Un point vérifié qui se détériore plus tard est refusé à la lecture. La liste donne l’état enregistré à la création. La tâche ne répare pas automatiquement une copie déjà marquée vérifiée. Prévoir un contrôle périodique de toutes les empreintes, une alerte et une procédure de réparation avant exploitation.

## Stockage et droits

Le choix initial de sept copies physiques évite la gestion de références partagées et limite l’effet d’une corruption d’un objet. Une déduplication ultérieure peut séparer les points et les objets au sein d’un seul coffre. Elle devra vérifier l’égalité exacte des octets, conserver les sept dates et protéger le dernier objet référencé. Aucune déduplication intercomptes.

RLS est activée et forcée sur les deux nouvelles tables. `clave_archivist` est une capacité interne sans connexion ni contournement RLS. Des politiques explicites lui donnent lecture de toutes les sources, des colonnes utiles des têtes et maintenance des seules archives et erreurs. La fonction s’exécute sous ce rôle et reste réservée au propriétaire de migration pour Cron. Le rôle n’est accordé à aucun client. `clave_registry_writer` ne peut lire que des points vérifiés du compte courant. Les rôles API, y compris `service_role`, et le vérificateur n’ont aucun droit direct sur les tables privées.

Ces copies restent dans la même base. La suppression physique du compte ou de sa tête entraîne une suppression en cascade. Elles ne couvrent ni la perte du projet, ni l’indisponibilité de la base, ni une suppression administrative. Il faut décider de la conservation à la clôture et d’une copie chiffrée hors site avant exploitation. Aucun bucket ni export réel créé.

## Planification et capacité Free

Le [script indépendant](../supabase/operations/planifier_sauvegardes.sql) prépare une tâche nommée, toutes les quinze minutes. Elle reste hors migrations. L’extension `pg_cron` et la tâche sont absentes des essais. Un seul planificateur doit les gérer, sous un propriétaire stable. La fréquence donne 96 occasions par jour et un plafond théorique de 1 536 traitements de coffre par jour avant erreurs et reprises. Mesurer la durée, la mémoire et le nombre de points attendus. La requête de recherche des journées manquantes parcourt les sources. Ce plafond théorique ne constitue pas un engagement de capacité.

| Solution | Conséquences |
|---|---|
| [Supabase Cron](https://supabase.com/docs/guides/cron) et fonction SQL | Option retenue sous réserve de disponibilité sur le projet. Pas de transport HTTP des coffres, de secret HTTP ni de dépendance au bureau. Supabase recommande au plus huit tâches concurrentes et moins de dix minutes par tâche. Contrôler les délais SQL réels, la rétention des journaux Cron et les échecs par compte. |
| [Fonction Edge planifiée](https://supabase.com/docs/guides/functions/schedule-functions) | Le mécanisme hébergé utilise encore Cron et un appel HTTP via `pg_net`. Ces deux extensions manquaient au dernier audit. Il faudrait protéger l’appel serveur, borner les lots et payer en invocations et temps. Aucun avantage pour la copie interne. |
| Planificateur externe autorisé ultérieurement | Appeler exclusivement la fonction SQL via une connexion restreinte et vérifiée. Nécessite une machine disponible, une gestion de secrets et une supervision. N’assure pas le service lorsque le projet est en pause. |
| [Sauvegardes natives](https://supabase.com/docs/guides/platform/backups) | Les sept jours de sauvegarde quotidienne de projet sont annoncés sur Pro. Sur Free, Supabase recommande des exports réguliers hors site. Restaurer la base entière ne répond pas à une demande de fusion par coffre. |

D’après les [quotas publiés](https://supabase.com/pricing), Free inclut 500 Mo de base, 1 Go de fichiers distinct de la base, 5 Go de sortie non mise en cache, 500 000 invocations Edge mensuelles, 200 connexions Realtime simultanées et 2 millions de messages mensuels. Le calcul est partagé. La mise en pause après une semaine d’inactivité exclut une garantie de production quotidienne continue. Ne pas présumer que Cron empêchera la pause. La [taille du disque](https://supabase.com/docs/guides/platform/database-size) et le quota de base sont deux mesures différentes. Le disque fixe de 2 Go sur Free héberge aussi les usages système. Ne pas compter cet espace comme capacité d’archives.

Pour un document de taille S, compter environ **8 × S** en régime stable et **9 × S** pendant la rotation, avant index, TOAST, anciennes versions, journaux de transactions et autres tables. Un document de 10 Mo mobilise environ 80 Mo puis 90 Mo au pic. Six documents de cette taille dépassent déjà les 500 Mo au pic. La limite locale de 256 Mio ne garantit aucune capacité Cloud. Les [limites Edge](https://supabase.com/docs/guides/functions/limits) incluent 256 Mo de mémoire, 2 s de CPU et 150 s de durée de travail sur Free. La réponse de restauration en base64 ajoute environ un tiers, plus les copies en mémoire. Établir une taille Cloud mesurée et bloquer l’admission de fichiers excessifs avant activation. Un transport par flux nécessiterait une revue distincte.

Aucun engagement payant. Si la marge ne permet pas le huitième jour, suspendre l’admission de nouveaux volumes et alerter. Conserver les anciens points même si le nouveau échoue. Une autre politique de stockage devra être arbitrée sans diminuer silencieusement les sept jours.

## Restauration autorisée

1. La passerelle exige une session AAL2 valide, une preuve fraîche d’administrateur actif et la tête courante. `points` liste les métadonnées. `point` relit un seul jour, vérifie à nouveau l’intégrité et limite l’époque à celles auxquelles cet administrateur pouvait avoir accès. Aucun remplacement SQL de `clave_vaults`.
2. Le poste doit disposer de la clé de cette époque et du coffre local ouvert. Il vérifie l’empreinte, la taille et le préfixe. L’ouverture GCM dépend du projet, du compte, du coffre, de l’époque et de la révision. Il refuse un format ou une génération locale incompatibles et une empreinte locale différente de celle examinée avant confirmation.
3. Sous verrou, Rust ouvre les deux v6 avec la clé locale courante et effectue la [jointure existante](../src-tauri/src/store/causal/merge.rs). Elle conserve les purges, les marqueurs de suppression, les catégories retirées, l’historique et la corbeille. Le [choix conservateur du prototype](../src-tauri/src/store/causal/restore.rs) permet de rétablir un ancien mot de passe, une note ou un secret TOTP non vides pour une même fiche active et une même incarnation, lorsque le champ courant descend de la version sauvegardée sans nouvel effacement. Un changement de site, d’identifiant ou de plateforme interdit ce report. Les autres champs restent soumis à la fusion normale. Faire valider cette granularité avant raccordement.
4. Toute valeur remplacée passe dans l’historique. Une opération causale est émise même pour une jointure sans changement visible. La publication locale existante chiffre, relit puis remplace atomiquement le document. La publication Cloud devra ensuite comparer la révision courante, produire sa suivante et reprendre la fusion en cas de concurrence. Aucune écriture distante implémentée.
5. Une clé d’époque perdue ou une ancienne génération locale ne sont pas récupérées par le compte. La restauration sur un poste vierge sans copie compatible, le retour arrière intégral et la réactivation automatique d’éléments supprimés sont exclus de ce prototype.

Les [scénarios SQL](../tests/sql/phase332.mjs) et les [tests natifs](../src-tauri/src/store/causal/tests/archive.rs) sont détaillés dans le [bilan de validation](phase-3-3a-2-finalisation-infrastructure-cloud.md).
