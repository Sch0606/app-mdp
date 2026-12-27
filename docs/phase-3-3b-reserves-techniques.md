# Clave Cloud 3.3B — Réserves techniques

Le [rapport de déploiement](phase-3-3b-deploiement-supabase.md) distingue les contrôles distants des tests de laboratoire. Le déploiement est suspendu après la création des cinq tables du registre.

## Validation locale sur Windows

| Contrôle | Constat |
|---|---|
| JavaScript et Playwright | 123 et 170 réussites. Interface inchangée. Compilation web réussie avec avertissement de taille des fichiers. |
| Rust | 311 réussites, 6 tests ignorés par défaut. Exécution isolée hors ligne avec le verrou Cargo. |
| Windows séparé | 5 réussites, 1 échec. Identité, stockage, reprise OTP simulée, IPC et disponibilité Hello vérifiés. |
| Edge | 5 tests Deno réussis, contrôle de types et analyse statique réussis. Exécution hébergée non testée. |
| PostgreSQL | PostgreSQL natif 17.12 et PGlite. Schéma Auth simulé. Concurrence réelle sur le moteur natif. |
| Bureau | `pnpm tauri dev` sur copie et identifiant isolés, port 1439, configuration publiable du projet, fenêtre réactive et HTTP 200. Fermeture du seul processus d’essai. Configuration Cargo locale du projet concordante. |

Dans [native_validation.rs](../src-tauri/src/native_validation.rs#L231), Windows refuse la création exclusive de la station privée avec l’erreur 5. Le test s’arrête avant tout accès au presse-papiers. Il a échoué de la même manière hors bac à sable. Aucun chemin d’amorçage impliqué. Conserver ce test et le réexécuter sur une session autorisant une station isolée.

Les cibles macOS Intel et Apple Silicon et Linux x86-64 sont installées. Les contrôles croisés s’arrêtent sur l’absence de compilateur C cible pour macOS et de configuration pkg-config et sysroot pour Linux. Il reste à compiler sur les systèmes natifs et à valider Trousseau Apple et Secret Service, redémarrage, verrouillage, refus, perte de l’identité et séparation entre comptes. Aucune validation physique de ces plateformes.

## Emballage v6 expérimental

La [couche d’archive](../src-tauri/src/store/rotation/archive.rs) reste locale. Le bundle v6 conserve sa clé de données et ses emplacements d’accès Argon2id. L’enveloppe d’appareil utilise ML-KEM-768, HKDF-SHA-256 et AES-256-GCM. La couche externe du document utilise directement le secret de synchronisation fourni au module. La séparation d’usage par rapport aux futurs autres consommateurs de cette clé reste à faire examiner avant activation.

Le préfixe public CLV6 inclut génération et révision. Les données authentifiées ajoutent domaine, projet, compte et coffre. AES-GCM utilise un nonce aléatoire de 12 octets par chiffrement. Il faut définir les volumes et limites par clé, y compris pour plusieurs postes. SHA-256 vérifie les octets du point, sans remplacer le contrôle GCM ou un ancrage contre le retour en arrière. Vérifier la compatibilité des rotations de la clé de document, du mot de passe et du secret distribué.

La restauration vérifie la génération et l’empreinte locale, ouvre les deux bundles, applique la restauration causale puis vérifie le remplacement local. Une ancienne génération peut devenir inaccessible. Une écriture incertaine exige une relecture. Le raccordement à la comparaison atomique de révision distante manque encore. Un audit cryptographique indépendant est recommandé avant tout document personnel. Aucun algorithme, format local, historique, corbeille ou kit de récupération modifié dans ce lot.

## Sauvegardes suspendues

La [politique locale](phase-3-3a-2-politique-sauvegardes.md) conserve sept points journaliers UTC, y compris sans changement. La copie intégrale chiffrée doit être relue et vérifiée par SHA-256 avant éviction. Compter le document courant et sept copies, temporairement huit copies, avant les surcoûts PostgreSQL.

Le projet Free ne garantit pas la disponibilité continue. Les extensions pg_cron et pg_net sont disponibles et non installées au relevé. Cron avec une fonction SQL bornée reste envisageable. Une fonction Edge planifiée ajoute le transport et une dépendance au planificateur. Un ordonnanceur externe ne réveille pas nécessairement une base suspendue. Tester les jours manqués, la capacité, les erreurs, les restaurations et les rotations avant activation. Aucune sauvegarde hébergée, tâche, nouvelle extension, offre payante ou bucket créé. Voir [les offres Supabase](https://supabase.com/pricing), [Cron](https://supabase.com/docs/guides/cron) et [la documentation sur les sauvegardes](https://supabase.com/docs/guides/platform/backups).
