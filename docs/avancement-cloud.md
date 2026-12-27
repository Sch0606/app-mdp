# Clave Cloud — Avancement

## Phase 2 · Sécurité et préparation du multi-appareil

Le [rapport de phase 2](phase-2-cloud-report.md) recense les essais, les limites et la procédure sur deux postes. Les sections de phase 1 ci-dessous conservent leurs résultats historiques.

| Domaine | État actuel |
| --- | --- |
| Auth | Sept commandes principales. Session en mémoire par défaut, reprise facultative par trousseau natif, validation de l’identité après renouvellement et signalement des échecs de nettoyage. Essais hébergés à deux postes à mener. |
| Windows | Contrat IPC vérifié dans les deux fenêtres WebView2. Refus de la station de presse-papiers privée sur ce poste. Aucun recours au presse-papiers courant. |
| Secours | Un code de 160 bits, premier PDF sur deux lignes. Restauration synthétique sur profil vierge vérifiée pour v4 et v5, mécanisme inchangé. |
| Supabase | [Contrôle en lecture seule](configuration-supabase.md#contrôle-de-phase-2-en-lecture-seule). Aucune migration supplémentaire. |
| Appareils et synchronisation | [Conception détaillée](architecture-cloud-clave.md#conception-détaillée-soumise-à-approbation) et simulations de conflits. Registre, enveloppes, rotation partagée, Realtime et publications restent à approuver et à développer. |

## Historique de la phase 1

20 décembre 2026 · Clave 0.3.9 · Windows

**Le client du compte est prêt pour une validation contrôlée. La synchronisation est absente.** La base du projet existant contient une table vide dont les écritures clientes sont interdites. Aucun nouveau projet, déploiement, compte d’essai, envoi d’e-mail ou transfert de coffre.

### Livré en phase 1

- Inspection du connecteur et du projet confirmé **app-mdpClave** (`bpedafhgfqaqunldmoxi`, eu-west-1). Revue du stockage, des migrations, des permissions, des accès locaux et du secours. Voir [architecture](architecture-cloud-clave.md).
- Après accord explicite, application par le connecteur de la seule migration [20261220193234 clave_cloud_vaults](../supabase/migrations/20261220193234_clave_cloud_vaults.sql), enregistrée localement avec ses tests dans le commit `b4253f9`. Historique distant vérifié, aucune deuxième migration. Aucun réglage Auth modifié. Voir [configuration et procédure](configuration-supabase.md).
- Compte accessible depuis l’écran local avant création ou ouverture du coffre. Inscription par e-mail, confirmation par code, renvoi, connexion, renouvellement automatique et déconnexion de la session courante. Mode mémoire Rust uniquement. Le verrouillage local ne ferme pas la session. Une sortie complète impose une nouvelle connexion.
- Étude E2EE et post-quantique, avec distinction entre TLS hybride existant et futur établissement de clé entre appareils. Aucune intervention sur AES-GCM, Argon2id, les formats, la biométrie ou le kit. Voir [sécurité et risques](securite-cloud.md).

### Fichiers de la phase 1

| État | Fichier | Objet |
| --- | --- | --- |
| Ajout | `supabase/.gitignore` | Exclure l’état local de la CLI |
| Ajout | `supabase/migrations/20261220193234_clave_cloud_vaults.sql` | Table, droits, RLS et signal privé |
| Ajout | `tests/sql/clave_cloud.sql` | Isolation et refus d’accès |
| Ajout | `tests/sql/verify.mjs` | PostgreSQL en mémoire et services simulés |
| Ajout | `src-tauri/src/cloud/mod.rs` | Cycle des sessions et traitement sérialisé |
| Ajout | `src-tauri/src/cloud/transport.rs` | Client Auth, configuration et erreurs |
| Ajout | `src-tauri/src/cloud/tests.rs` | Tests du compte et de la file |
| Modification | `src-tauri/src/lib.rs` | État indépendant et six commandes |
| Modification | `src-tauri/src/safe_fetch.rs` | Client HTTPS Auth sans redirection |
| Modification | `src-tauri/permissions/clave.json` | Commandes de la fenêtre principale |
| Ajout | `src/components/cloud/CloudAccount.jsx` | Formulaire Cloud séparé |
| Modification | `src/components/auth/LockScreen.jsx` | Accès au compte et retour local |
| Modification | `src/style.css` | Présentation dans les deux thèmes |
| Modification | `src/dev/demoTauri.js` | Statut sans configuration en démo |
| Ajout | `tests/e2e/cloud.spec.js` | Cinq scénarios de bout en bout |
| Ajout | `docs/architecture-cloud-clave.md` | État existant et conception future |
| Ajout | `docs/configuration-supabase.md` | Inventaire, configuration, migration et suites OAuth |
| Ajout | `docs/securite-cloud.md` | Clés, secours, menaces et normes |
| Ajout | `docs/avancement-cloud.md` | Ce bilan |

Aucune nouvelle dépendance du client. Réutilisation de reqwest, rustls, serde, serde_json, url, zeroize, Tauri et de la bibliothèque standard. Aucun changement de manifeste ou de fichier de verrouillage. Outils ponctuels hors dépendances applicatives, CLI Supabase 3.7.0 via pnpm dlx et PGlite 0.6.3 dans un dossier temporaire. Pas de SDK Supabase dans la WebView.

### Vérifications de la phase 1

| Vérification | Résultat et limites |
| --- | --- |
| `pnpm check` | 205 réussites, dont 9 tests Cloud, aucune erreur. Trois tests natifs ignorés par défaut pour le presse-papiers Windows, Windows Hello et IPC WebView2. Les tests existants de migration, récupération, rotation, interruption, suppression, isolation et négociation hybride sont inclus. |
| `pnpm test:unit` | 99 réussites |
| `pnpm web:build` | Réussi. Avertissement Vite pour deux fichiers JS minifiés dépassant 500 ko. |
| `pnpm test:e2e --workers=3` | 138 réussites sous Chromium avec pont Tauri simulé, dont 5 nouvelles. Le premier lancement ne trouvait pas le navigateur dans le cache isolé. Après reprise, le sélecteur du renvoi de code a été limité au formulaire pour éviter une collision avec la zone de notifications. Suite entière relancée avec succès. |
| `python -B tests/test_tauri_static_app.py` | 9 réussites, dont contrôle statique de la couverture des permissions |
| `rustfmt --check --edition 2021 src-tauri/src/cloud/mod.rs` | Réussi pour le module et ses sous-modules |
| Contrôle visuel | Rendu Chromium à 920 × 620, couleurs claires et sombres, animations réduites. Correction puis nouvelle vérification du bandeau local. |
| SQL local | Migration exécutée dans PGlite vide, deux comptes synthétiques, rôles et privilèges simulés, refus des écritures et des jetons anonymes ou incomplets, signaux privés vides, contrôle de sujet, plans et cascade. |
| Supabase hébergé | Une migration vérifiée, zéro ligne dans la nouvelle table, RLS forcée, droits et déclencheur contrôlés par lecture du catalogue. Deux avertissements de performance sur les politiques, détaillés dans la [configuration](configuration-supabase.md). Aucun constat de sécurité ou de santé du connecteur. |

Les scénarios Auth utilisent des réponses synthétiques. Aucun essai d’inscription ou de rafraîchissement sur le service réel. Le comportement SMTP, les réglages effectifs du Dashboard et la livraison WebSocket restent à vérifier.

### Reproduire uniquement les essais SQL hors ligne

Depuis la racine du dépôt, initialiser une dépendance de test temporaire avec pnpm. L’acquisition du paquet demande le réseau s’il n’est pas en cache. Le test lui-même se déroule entièrement en mémoire, avec des substituts pour Auth et Realtime.

```powershell
$script = (Resolve-Path tests/sql/verify.mjs).Path
$dossier = New-Item -ItemType Directory -Path (Join-Path ([System.IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString('N')))
pnpm --dir $dossier.FullName add --ignore-scripts @electric-sql/pglite@0.6.3
Push-Location -LiteralPath $dossier.FullName
try { node $script } finally { Pop-Location }
```

Ne pas transmettre les fixtures SQL au projet hébergé.

### Décisions et risques recensés à la fin de la phase 1

1. **Confirmer les réglages Auth** et le modèle OTP dans le Dashboard, puis définir la variable publique locale conformément au [guide](configuration-supabase.md). Le connecteur ne permet pas de vérifier ces réglages. Les identifiants Google et Apple, le retour PKCE et la persistance système des sessions restent à traiter.
2. **Valider le compte avec des identités de test approuvées** sur deux postes. Vérifier la confirmation, l’expiration, la révocation d’une session, la perte réseau, le retour de veille et la séparation des canaux privés. Mesurer les plans RLS dans ce contexte. Les écritures de coffre doivent rester fermées.
3. **Auditer le cycle de vie des clés avant de développer la synchronisation.** Une seule clé de secours active a été observée. Le kit ne suffit pas sans données et enveloppe concordantes. Le premier kit traverse la WebView et le jeton de l’extension est stocké localement en JSON. Traiter ces limites séparément avec accord explicite. Définir les cas de perte de tous les postes, de révocation et de rotation concurrente.
4. **Après audit, justification, étude de compatibilité et accord**, spécifier le format E2EE, les identités d’appareils, la protection des révisions et le traitement des conflits. Tester sur des données synthétiques avant toute nouvelle migration. La gestion des appareils, le transport d’instantanés, l’écoute Realtime, la récupération distante et la synchronisation automatique ne sont pas livrés.
