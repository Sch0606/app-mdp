# Clave · Audit Supabase du 26 décembre 2026

> Document historique. Le [rapport de reprise et d’audit de la passerelle](phase-3-3b-reprise-et-audit-passerelle.md) précise les versions effectivement appliquées et celles à écarter. Les liens ci-dessous suivent les fichiers déplacés.

**Supabase gère déjà les comptes Clave Cloud. Aucun coffre n’y est stocké et le client ne synchronise aucun mot de passe.** Une connexion Cloud sur un autre ordinateur ne permet donc pas de retrouver le coffre. Réinitialiser le mot de passe Cloud laisse le mot de passe maître et le kit de secours inchangés.

État vérifié sur [app-mdpClave](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi), branche principale de production, et dans le dossier de travail de Clave à partir de `b4253f9`, modifications locales incluses. Le relevé du projet prime sur les rapports des phases antérieures. Les mentions « local » et « proposé » identifient les travaux sans service distant correspondant.

| Question | Réponse au moment du contrôle |
|---|---|
| Combien de comptes et de coffres ? | 1 compte e-mail confirmé ayant déjà eu une connexion, 1 facteur TOTP vérifié, 0 compte anonyme et 0 coffre. |
| Que peut faire un utilisateur ? | Créer et confirmer son compte, se connecter, utiliser une application d’authentification, gérer ses facteurs, mémoriser sa session et se déconnecter dans le client configuré. La récupération dépend de la compilation. |
| Où sont les mots de passe enregistrés dans Clave ? | Dans le coffre local. Aucun transfert de son contenu vers Supabase identifié dans le client examiné. Le mot de passe **du compte Cloud** est soumis à Auth par HTTPS. |
| Que peut faire la base ? | Réserver une ligne par compte, en autoriser la lecture au propriétaire et émettre un signal privé lors d’une écriture autorisée. Les rôles applicatifs n’ont aucun droit d’écriture. |
| Le multi-appareil est-il en service ? | Non. Les « appareils » du compte sont des facteurs TOTP. Le registre d’ordinateurs autorisés, les enveloppes de clés et le transport de coffre sont absents du serveur. |
| Une perte du poste est-elle couverte ? | Aucune copie du coffre dans ce projet. Aucun point de restauration de la base proposé sur l’offre actuelle. Une sauvegarde locale compatible reste indispensable. |

## 1. Parcours des données

```text
Écran « Compte Cloud » → commandes Tauri → client Rust → Supabase Auth
                                              │              │
                                              │              └─ SMTP Resend → e-mail
                                              └─ mémoire ou trousseau du poste

Coffre local ↔ moteur Rust local ↔ fichier chiffré sur le poste

Infrastructure déployée, sans client de synchronisation
public.clave_vaults (vide) → déclencheur SQL → Broadcast privé (message vide)
```

Le compte est accessible depuis l’[écran de verrouillage](../src/components/auth/LockScreen.jsx). Le verrouillage du coffre et la fermeture de la session Cloud sont deux opérations indépendantes. Le code examiné de l’extension, du site vitrine, du serveur de partage et du Worker Cloudflare ne contient pas d’intégration directe à Supabase. L’envoi des e-mails passe par Resend. Cloudflare est documenté comme hébergeur DNS du domaine.

## 2. Infrastructure en production

| Élément contrôlé | État observé |
|---|---|
| Organisation et projet | **Clave**, offre Free. Un seul projet visible via le connecteur, `app-mdpClave` (`bpedafhgfqaqunldmoxi`), créé le 20 décembre 2026. État `ACTIVE_HEALTHY`. |
| Environnement | `main` en production, région `eu-west-1` en Irlande. Aucune branche de développement recensée. Aucun autre projet de recette visible. |
| [Base et calcul](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/settings/infrastructure) | Une base primaire, aucun réplica de lecture. Instance Nano partagée, jusqu’à 0,5 Go de mémoire. Disque SSD gp3 de 2 Go, environ 0,30 Go occupé, journaux de transactions et système inclus. |
| [Versions](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/settings/general) | PostgreSQL 17.12, distribution Supabase `17.12.0.010`. Mise à jour `17.12.0.012` proposée. Auth `2.200.0`, PostgREST `17.2`. |
| [Connexions PostgreSQL](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/database/settings) | Pool de 15 connexions par couple utilisateur/base, plafond de 200 clients du pool. Toutes les adresses IP sont admises au niveau réseau. Le réglage imposant SSL aux connexions PostgreSQL est désactivé. L’authentification reste requise. |
| [Sauvegardes](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/database/backups/scheduled) | Le tableau de bord exclut les sauvegardes de projet de l’offre Free. Aucune restauration à un instant donné disponible constatée. Les éventuelles copies externes ne sont pas vérifiées. |
| [Intégrations](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/settings/integrations) | GitHub connecté, répertoire de travail `.`. Déploiement automatique en production et branches automatiques désactivés. Aucune intégration Vercel ni connexion PrivateLink observée. |
| Exécution et supervision | 0 Edge Function, 0 notebook. Service Compute applicatif inaccessible sur ce projet. Journaux Supabase disponibles, aucun export continu configuré via Log Drains. |
| Storage | 0 bucket classique, analytique ou vectoriel, 0 objet, 0 index vectoriel et 0 politique Storage. Aucun stockage de pièces jointes ou de sauvegardes Clave observé. |

Le tableau de bord liste **Data API** et **Vault** comme intégrations installées. L’extension Supabase Vault est un outil de gestion de secrets PostgreSQL distinct du coffre Clave. Son contenu n’a pas été consulté.

Le catalogue confirme cinq extensions installées, `plpgsql` 1.0, `pgcrypto` 1.3, `uuid-ossp` 1.1, `supabase_vault` 0.3.2 et `pg_stat_statements` 1.11. Aucun `pg_cron`, `pg_net`, `pgmq`, `vector` ou `pg_graphql` installé. Aucun serveur de données externe PostgreSQL recensé. La présence d’un schéma `graphql_public` ne suffit donc pas à établir l’existence d’une API GraphQL Clave.

## 3. Compte, e-mails et sessions

### Réglages vérifiés dans Supabase

| Domaine | Configuration actuelle |
|---|---|
| [Inscription et fournisseurs](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/providers) | Inscriptions ouvertes et confirmation e-mail obligatoire. Seul le fournisseur e-mail est actif. Connexions anonymes, liaison manuelle, téléphone, Apple, Google, GitHub, SAML et autres fournisseurs intégrés désactivés. Aucun fournisseur personnalisé ou tiers constaté. Serveur OAuth Supabase désactivé. |
| [Modèle d’inscription](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/templates/confirm-sign-up) | « Votre code de confirmation Clave Cloud ». Message français utilisant `{{ .Token }}`. Code à 6 chiffres, valable 3 600 secondes. |
| [Modèle de récupération](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/templates/reset-password) | « Votre code de récupération Clave Cloud ». Le modèle hébergé utilise bien `{{ .Token }}` et mentionne le TOTP. L’ancien modèle par lien décrit dans le [rapport du 21 décembre](recuperation-cloud-mfa.md) a été remplacé. |
| Connexion par lien | L’option « Magic links and email OTP » reste activée côté Auth. Le [modèle de connexion](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/templates/magic-link-or-otp) est en anglais et utilise `{{ .ConfirmationURL }}`. Ce parcours n’est pas proposé par le client Clave examiné. |
| [Redirections](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/url-configuration) | Adresse principale `http://localhost:3000`, aucune URL de redirection additionnelle. À revoir avant de proposer un parcours par lien. |
| [MFA](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/mfa) | TOTP activé, SMS désactivé, maximum de 10 facteurs par utilisateur. Limite de 15 minutes pour compléter une connexion de niveau initial AAL1 nécessitant un second facteur. Le compte existant possède un seul facteur vérifié. |
| [Sessions](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/sessions) | Jeton d’accès valable 3 600 s. Détection et révocation en cas de réutilisation suspecte du jeton de renouvellement activées, fenêtre de tolérance de 10 s. Plusieurs sessions possibles. Aucune durée absolue ou limite d’inactivité configurée. |
| [Protection](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/protection) | CAPTCHA et filtrage des mots de passe compromis désactivés. Changement sécurisé d’adresse activé. Les options de changement sécurisé du mot de passe et d’exigence du mot de passe actuel sont désactivées. Aucun hook Auth personnalisé visible. |
| [Notifications de sécurité](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/templates) | Les sept notifications facultatives sont désactivées, y compris les alertes de modification du mot de passe, de changement d’adresse ou de téléphone, de liaison ou retrait d’une méthode de connexion, d’ajout ou retrait d’un facteur. Les messages de confirmation et de récupération restent configurés. |

### Acheminement et limites

Le [SMTP personnalisé](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/smtp) est actif sur `smtp.resend.com`, port 465, nom d’expéditeur **Clave**. Resend confirme que `auth.clave.fr` est vérifié en Irlande, avec envoi actif, réception désactivée, suivis des ouvertures et clics désactivés. Les quatre enregistrements de validation DKIM et SPF sont vérifiés par Resend. La région d’envoi ne permet pas de déduire le lieu de conservation de tous les journaux.

Les [limites Auth](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/rate-limits) affichent 60 s entre deux e-mails pour la même personne. Par adresse IP et par tranche de cinq minutes, le tableau indique 30 vérifications de jeton, 30 requêtes par route d’inscription, de connexion par code ou lien, de récupération, de renvoi ou de modification du profil, et 150 demandes pour les connexions par mot de passe, PKCE ou jeton d’identité et les renouvellements.

**Deux valeurs restent historiques.** Le [relevé du 21 décembre](durcissement-auth-cloud.md) indiquait un minimum serveur de 6 caractères et 30 e-mails par heure. Les champs numériques correspondants étaient masqués lors du présent contrôle. Clave impose bien 12 caractères minimum et 72 octets UTF-8 maximum pour un nouveau mot de passe Cloud. La valeur appliquée par Auth à d’autres clients reste à confirmer. Les essais de livraison et d’expiration consignés dans ce relevé concernent l’inscription. Aucun nouvel envoi réalisé.

### Ce que fait réellement l’application

Les [17 commandes Cloud](../src-tauri/src/lib.rs) de la fenêtre principale passent par une [file Rust](../src-tauri/src/cloud/mod.rs). Le [transport](../src-tauri/src/cloud/transport.rs) fixe l’hôte à celui de la production et limite les routes à `/auth/v1`. Il accepte une clé publiable. Le [client HTTPS](../src-tauri/src/safe_fetch.rs) ne suit pas les redirections. Aucun appel de synchronisation REST, Storage, Edge Functions ou WebSocket trouvé dans ce client.

| Parcours | Traitement observé dans le code local |
|---|---|
| Compte | [Création, confirmation et connexion](../src/components/cloud/CloudAccount.jsx) par `/signup`, `/verify`, `/resend` et `/token`. Décompte par adresse et gestion des erreurs ou de l’expiration. |
| Session | Statut, contrôle d’identité et des facteurs via `/user`, renouvellement automatique, reprise après veille, déconnexion locale via `/logout?scope=local`. Une session restaurée doit être renouvelée et validée. |
| Persistance | Mémoire Rust par défaut. Sur demande, conservation du jeton de renouvellement dans le [trousseau natif](../src-tauri/src/cloud/storage.rs) de Windows, macOS ou Linux. Les jetons de session ne sont pas transmis à React. |
| Double authentification | Défi TOTP à la connexion des comptes protégés. [Gestion des facteurs](../src-tauri/src/cloud/mfa/devices.rs) par `/factors`, code QR ou URI d’association sur demande, validation, liste et retrait. Clave redemande le mot de passe et, si nécessaire, un facteur existant. Le retrait exige un autre facteur conservé. |
| Récupération | [Demande par e-mail](../src-tauri/src/cloud/mfa/recovery.rs), vérification du code, TOTP d’un facteur déjà vérifié, contrôle du niveau AAL2, nouveau mot de passe via `PUT /user`, puis demande de révocation globale. Clave refuse la récupération sans facteur. Cette règle du client ne démontre pas une obligation identique pour tout autre client Auth. |

**Écart de diffusion.** Le bouton « Mot de passe Cloud oublié ? » est présent. Le [lanceur de développement](../tools/tauri.cjs) fixe `CLAVE_CLOUD_RECOVERY_OTP=1`. Le transport bloque `/recover` si la variable manque à la compilation. Le [workflow de publication local](../.github/workflows/release.yml) demande une clé publiable valide mais ne fixe pas ce drapeau. Une compilation standard sans autre configuration peut donc afficher le bouton puis refuser l’envoi. Aucun binaire distribué n’a été inspecté. Le mode développement vise le même projet de production.

## 4. Données, droits et notifications

### Schéma applicatif

Une seule [migration hébergée](../supabase/migrations/20261220193234_clave_cloud_vaults.sql), `20261220193234_clave_cloud_vaults`. Les schémas gérés par Supabase et celui de l’historique des migrations sont exclus du décompte métier. Le catalogue contient une table dans `public`, aucune vue ni fonction publique et une fonction de déclenchement dans `clave_internal`.

| Colonne de `public.clave_vaults` | Rôle et contrainte |
|---|---|
| `owner_id uuid` | Clé primaire, index B-tree unique et référence à `auth.users(id)`. Au plus une ligne par compte. Une suppression physique du compte entraîne celle de la ligne associée. |
| `revision bigint` | Entier obligatoire supérieur à zéro. Le schéma ne force aucune progression entre deux écritures. |
| `ciphertext bytea` | Bloc binaire obligatoire non vide, destiné au coffre chiffré. La base vérifie sa longueur, sans valider le chiffrement, la version ou l’auteur. |

Il n’existe aucune table Clave distincte pour les mots de passe, profils, notes, historiques, partages, fichiers, appareils ou sauvegardes. Aucun déclencheur applicatif sur `auth.users` ne crée de coffre à l’inscription.

### Droits effectifs

La [Data API](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/integrations/data_api/settings) inclut `public` et `graphql_public`. Le schéma `clave_internal` est exclu. Exposition automatique des nouvelles tables désactivée, maximum 1 000 lignes par réponse, chemin de recherche supplémentaire `public, extensions`. Le compteur affiche « 0 sur 1 » pour les tables. L’infobulle de `clave_vaults` précise qu’elle a des droits personnalisés. **Se fier aux privilèges SQL et à la politique de lignes pour évaluer la lecture.** Cocher la table dans cet écran remplacerait ces droits par les droits standard. Voir la [distinction entre privilèges et RLS](https://supabase.com/docs/guides/api/securing-your-api).

| Rôle PostgreSQL | Lecture de `clave_vaults` | Écriture directe | Accès au schéma interne et exécution directe de la fonction |
|---|---|---|---|
| `anon` | Non | Non | Non |
| `authenticated` | Sa propre ligne avec un jeton non anonyme | Non | Non |
| `service_role` | Non | Non | Non |
| `authenticator` en droits propres | Non | Non | Non |

La sécurité par ligne (RLS) est activée et forcée. La politique `clave_read_own_vault` impose `owner_id = auth.uid()` et une déclaration `is_anonymous` explicitement fausse. Aucun contrôle du niveau MFA, de la présence effective de la session, de l’appareil ou de sa révocation. Le rôle `service_role` possède l’attribut de contournement RLS mais ne dispose ici d’aucun droit direct sur la table. Le propriétaire SQL est `postgres`. Ce tableau ne décrit pas les pouvoirs administratifs.

### Realtime

Le [service Realtime](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/realtime/settings) est activé. Les canaux publics sont autorisés au niveau du projet. Les plafonds affichés sont de 200 clients simultanés, 100 événements par seconde, 20 événements de présence par seconde et 256 Ko par message. Les pools Realtime et Postgres Changes sont réglés à 2 chacun.

1. Après insertion ou mise à jour, le déclencheur actif `clave_vault_changed` appelle `clave_internal.notify_vault_change()` avec les droits de l’appelant et un chemin de recherche vide.
2. La fonction demande un Broadcast **privé** nommé `vault_changed` sur `clave:<owner_id>`. Le corps est `{}`. Aucune copie de la ligne ou du chiffré. Une suppression ne déclenche pas ce signal.
3. La politique `clave_receive_own_changes` de `realtime.messages` limite la réception au Broadcast du sujet du compte authentifié non anonyme. Elle ne distingue pas ses appareils. La publication `supabase_realtime` ne contient aucune table.

Le client ne s’abonne pas au canal. La livraison réelle n’a pas été testée. L’autorisation globale des canaux publics ne prouve aucune diffusion publique du signal privé. Supabase distingue ces réglages dans sa [documentation sur l’autorisation Realtime](https://supabase.com/docs/guides/realtime/authorization).

## 5. Travaux locaux en attente de raccordement

| État | Fichier ou composant | Fonction et limite |
|---|---|---|
| Déployé et suivi par Git | [20261220193234](../supabase/migrations/20261220193234_clave_cloud_vaults.sql) | Table des coffres, droits, RLS et signal privé décrits ci-dessus. |
| Local uniquement | [20261226144307 (version déployée)](../supabase/migrations/20261226184431_clave_device_registry.sql) | Retirerait la lecture directe du compte et désactiverait les deux politiques de lecture actuelles. Créerait deux rôles sans connexion, `clave_verifier` et `clave_registry_writer`, et cinq tables privées. |
| Local uniquement | [20261226144308 (archive refusée)](../supabase/archives/20261226144308_clave_device_transactions.sql) | Prépare les contrôles de format `device_bytes`, `device_fields` et les opérations `registry_history`, `registry_batch`, `registry_append`. Demande d’accès, autorisation, refus, renommage et révocation avec renouvellement des enveloppes. Aucune opération de création du premier administrateur par ce chemin. |
| Local uniquement | [Coffre v6](phase-3-1-migration-coffre-v6.md) et [fusion](phase-3-1-finalisation-fusion-persistante.md) | Identifiants stables, versions, suppressions, rapprochement hors ligne et conservation des conflits. Aucun envoi, téléchargement ou acquittement distant. |
| Local uniquement | [Identités d’installation](../src-tauri/src/cloud/devices.rs) et [contrat distant](../src-tauri/src/cloud/devices/remote.rs) | Préparation de l’identité après ouverture locale, clés dans le trousseau, registre et scénarios simulés. Le contrat de lecture et de soumission n’a aucune implémentation réseau. |

Les cinq tables proposées sont `device_heads` (dernière décision et génération), `devices` (identités publiques et rôles), `device_requests` (demandes et décisions), `device_entries` (journal ordonné) et `device_envelopes` (lot chiffré courant pour les destinataires autorisés). **Aucune des cinq tables ni aucun des deux rôles n’existe dans le projet contrôlé.**

Appliquer ces migrations seules fermerait les lectures actuelles sans livrer la synchronisation. Il manque notamment l’autorisation du premier poste, la passerelle de vérification des sessions et des preuves d’appareil, la publication atomique d’une nouvelle révision, le transfert des coffres, la reprise après interruption, les abonnements par appareil et la récupération après perte de tous les postes. Voir la [préparation de l’infrastructure](phase-3-3a-preparation-infrastructure-supabase.md) et les [décisions encore ouvertes](decisions-securite-phase-3-3.md).

Au moment du contrôle, Git ne suit encore ni ces deux propositions SQL, ni les répertoires client `src-tauri/src/cloud/` et `src/components/cloud/`, ni le modèle de récupération local. Les modifications de publication sont aussi dans le dossier de travail. Le comportement du poste ne permet donc pas de déduire le contenu d’une version distribuée. Les modèles et réglages distants ne sont pas intégralement reproductibles depuis le dépôt.

## 6. Risques et priorités

Les contrôles Supabase de sécurité, de performance et de santé se sont terminés. **Aucun constat critique, une alerte de sécurité et deux occurrences d’une alerte de performance.** Aucun constat de santé remonté. Les autres priorités ci-dessous résultent du rapprochement entre le projet et le code.

| Priorité | Constat et conséquence | Action recommandée |
|---|---|---|
| Dès maintenant | Un seul TOTP vérifié pour le compte existant. Perdre son unique moyen de générer les codes peut bloquer la connexion et la récupération dans Clave. | Associer un autre facteur sur un support indépendant et vérifier une reconnexion avant de retirer le premier. |
| Avant le premier coffre distant | Une session de propriétaire non anonyme suffit à la politique de lecture actuelle. Aucune vérification d’appareil, de révocation ou de niveau AAL2. Aucun contrôle atomique de progression de la révision. | Garder les écritures fermées. Définir les droits de lecture et d’écriture par appareil, y compris après révocation. Valider le protocole et la reprise sur deux postes avec des données synthétiques. |
| Avant le premier coffre distant | Pas de restauration pilotable sur Free. Une suppression physique du compte supprimerait sa ligne de coffre. | Définir la rétention, les sauvegardes hors site et éprouver une restauration isolée. Inclure les règles Auth et les modèles dans le plan de reprise. Voir les [sauvegardes Supabase](https://supabase.com/docs/guides/platform/backups). |
| Avant élargissement des essais | Toutes les IP peuvent joindre PostgreSQL et le chiffrement des connexions SQL n’est pas obligatoire. Les API HTTP de Supabase utilisent toujours HTTPS. | Recenser les accès administratifs et d’intégration, tester les certificats puis imposer [SSL](https://supabase.com/docs/guides/platform/ssl-enforcement) et limiter les [réseaux autorisés](https://supabase.com/docs/guides/platform/network-restrictions) sans bloquer l’administration. |
| Avant diffusion du compte | Inscriptions ouvertes, absence de CAPTCHA et minimum serveur à reconfirmer. L’alerte Supabase sur les mots de passe compromis est confirmée. | Aligner les règles du serveur et du client, préparer la [protection anti-robot](https://supabase.com/docs/guides/auth/auth-captcha) côté client avant activation. Le [filtrage des mots de passe compromis](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection) est réservé à Pro ou supérieur. |
| Avant publication | Récupération conditionnelle, lien magique encore actif avec une URL locale, notifications de sécurité désactivées et même projet en développement. | Séparer la recette, versionner les éléments validés, tester le binaire réellement distribué et faire correspondre l’interface aux parcours activés. Revoir les redirections, les moyens de connexion et les alertes de compte. |
| Avant utilisation de Realtime | Canaux publics possibles et sujet partagé par tous les appareils d’un compte. | Si Clave n’utilise que des canaux privés, les imposer après vérification des autres usages. Tester l’isolation, le réabonnement, la perte de connexion et le retrait d’un appareil. |
| Suivi | Avertissement [Auth RLS Initialization Plan](https://supabase.com/docs/guides/database/database-linter?lint=0003_auth_rls_initplan) sur les deux politiques. Les appels Auth utilisent déjà des sous-requêtes. | Le test local trouve des `InitPlan` sur les deux lectures. Mesurer sous les rôles et conditions réels avant de réécrire les politiques. Planifier séparément la mise à jour PostgreSQL proposée. |

## 7. Preuves et limites du contrôle

- **Projet hébergé en lecture seule.** Inventaire via le connecteur Supabase, requêtes de catalogue PostgreSQL, décomptes agrégés Auth et Storage, nombre de lignes de la table des coffres, diagnostics et lecture des réglages dans le tableau de bord. Contrôle du statut du domaine via Resend. Aucun contenu de coffre, secret ou identifiant individuel extrait.
- **Activité observée.** Entre le 25 décembre à 15 h 35 UTC et le 26 décembre à 15 h 35 UTC, les journaux de passerelle renvoient 28 requêtes. Les 15 requêtes Auth sont en succès HTTP, dont 2 sur des routes MFA. Aucune route REST, Storage ou Realtime identifiée dans cet échantillon. Deux réponses 404 hors Auth restent non attribuées. Ces compteurs incluent potentiellement des appels techniques et ne mesurent pas le nombre de connexions humaines.
- **Tests exécutés pendant cet audit.** 16 tests Node réussis pour les mots de passe Cloud, le renvoi, la récupération, le modèle de conflits, l’identité et le lanceur. Le [banc SQL](../tests/sql/verify.mjs) de la migration déployée a réussi en mémoire sous PGlite 0.6.3, avec deux comptes fictifs, privilèges, refus d’écriture, isolation RLS, notifications simulées, plans de lecture et suppression en cascade. Aucun jeu de test chargé sur le projet.
- **Limites.** Aucune création de compte, connexion de test, modification de mot de passe, émission d’e-mail ou manipulation de facteur. Aucun essai REST authentifié, WebSocket ou de restauration en production. Les bancs du futur registre et les suites Rust et Playwright n’ont pas été rejoués pour cet inventaire. Les essais antérieurs sont décrits dans le [rapport de phase 3.3A](phase-3-3a-preparation-infrastructure-supabase.md). Aucun changement de configuration, migration, déploiement ou modification du code applicatif.
