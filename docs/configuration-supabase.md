# Clave Cloud — Configuration Supabase

**Sécurité et diffusion.** Le [rapport de durcissement](durcissement-auth-cloud.md) précise les règles locales et le maintien du minimum serveur à 6 caractères sur décision du propriétaire. Le 21 décembre, Resend a validé `auth.clave.fr` et les quatre entrées DNS d’envoi. Le SMTP personnalisé enregistré et relu dans Supabase est désormais `smtp.resend.com` sur le port 465, utilisateur `resend`, expéditeur Clave `noreply@auth.clave.fr`. La clé reste côté serveur. Les destinataires n’ont plus à être enregistrés dans Cloudflare. Les limites de 30 courriels par heure dans Supabase, 100 par jour et 3 000 par mois dans Resend se cumulent.

**Validation du 21 décembre 2026.** Le [premier audit](validation-cloud-auth-2026-12-21.md) porte sur Cloudflare avant la bascule. [Les essais avec Resend](durcissement-auth-cloud.md#10-vérifications-réelles-des-codes) confirment la réception de trois messages et le refus des codes remplacé, déjà consommé et expiré. Le modèle utilise `{{ .Token }}`, six chiffres, une validité de 3 600 secondes et un délai de renvoi de 60 secondes. Les constats du 20 décembre sur le modèle par lien, les huit chiffres et le SMTP intégré sont historiques. Ne pas réappliquer les propositions ci-dessous sans vérifier les réglages actuels.

## Contrôle de phase 2 en lecture seule

Le 20 décembre 2026, `get_project` confirme la référence **bpedafhgfqaqunldmoxi**, le nom affiché **app-mdpClave**, le statut **ACTIVE_HEALTHY**, la région **eu-west-1** et PostgreSQL **17.12**. Une seule migration enregistrée, `20261220193234 clave_cloud_vaults`. Aucune opération de migration ou de configuration pour cette phase.

Les catalogues confirment les trois colonnes obligatoires, les deux contraintes de contenu, la clé primaire, la cascade, la RLS forcée du coffre et les deux politiques de lecture décrites plus bas. Sur les trois rôles contrôlés, seul `authenticated` peut lire la table. Aucune écriture directe ni accès à `clave_internal`. `service_role` possède BYPASSRLS. Le déclencheur actif émet un Broadcast privé vide après insertion ou modification. Aucune publication du coffre. Aucune ligne de compte ou de coffre lue.

Le GET de `/auth/v1/settings` avec la clé publiable a renvoyé HTTP 200. Valeurs constatées, `disable_signup=false`, `external.email=true`, `mailer_autoconfirm=false`, `external.anonymous_users=false`. La confirmation est attendue. Cette lecture ne prouve ni le contenu du modèle de confirmation, ni l’arrivée du courriel, ni l’autorisation des sessions simultanées. Aucun POST Auth exécuté. Les contrôles privés et les tests à deux postes sont décrits dans le [rapport](phase-2-cloud-report.md#validation-manuelle-sur-deux-ordinateurs).

**Limite avant toute synchronisation.** Une politique de lecture par propriétaire ne vérifie ni l’appareil, ni sa révocation, ni la validité courante de la session. Le sujet Realtime actuel est commun au compte. La politique vérifie le sujet et le type Broadcast, sans condition directe sur la colonne `private`. L’émission privée, le paramètre de jonction et la désactivation des canaux publics sont trois contrôles distincts. Aucune écriture de coffre à ouvrir avec ce schéma.

## Inventaire initial vérifié avant migration le 20 décembre 2026

Le seul projet listé par le connecteur a été confirmé par le propriétaire puis vérifié par `get_project`. Son nom exact est **app-mdpClave**, référence **bpedafhgfqaqunldmoxi**, région **eu-west-1**, statut **ACTIVE_HEALTHY**. [Ouvrir ce projet](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi). URL publique vérifiée `https://bpedafhgfqaqunldmoxi.supabase.co`.

La phase d’inventaire a utilisé uniquement des lectures. La seule modification effectuée ensuite est la migration approuvée [décrite ci-dessous](#migration-appliquée-après-accord-explicite). Aucun nouveau projet, aucune branche, aucun compte ni aucune donnée de coffre. La présence d’une clé publiable active de format accepté a été vérifiée sans afficher sa valeur ni la copier dans le dépôt.

| Vérification | Résultat |
| --- | --- |
| PostgreSQL | 17.12. Schéma public sans table, fonction ni politique. Aucune migration enregistrée. |
| Auth | `auth.users`, `auth.sessions`, `auth.uid()`, `auth.jwt()` présents. Aucune ligne de compte consultée. |
| Autorisations | `anon` et `authenticated` ont USAGE sur public, sans CREATE ni BYPASSRLS. `service_role` contourne RLS. Les droits par défaut varient selon le rôle créateur. |
| Realtime | Publication `supabase_realtime` sans table ni schéma. RLS actif sur `realtime.messages`, aucune politique. Colonnes `extension`, `topic` et `private` présentes. Fonctions `realtime.send(jsonb,text,text,boolean)` et `realtime.topic()` disponibles. |
| Ressources | Aucun bucket Storage, aucune Edge Function. Extensions pg_stat_statements, pgcrypto, plpgsql, supabase_vault et uuid-ossp. Aucun besoin de Supabase Vault pour les clés des utilisateurs. |
| Diagnostics | `get_issues` sans constat pour sécurité, performances et santé au moment de la lecture. Ce contrôle ne valide pas les paramètres Auth. |

Le connecteur permet de lister projets, organisations, tables, extensions, migrations, fonctions Edge, branches et notebooks, d’inspecter URL, clés publiables, diagnostics et journaux, de chercher la documentation et de générer des types. Il expose aussi SQL, application de migrations, déploiement de fonctions et gestion de ressources. Ces capacités d’écriture ne constituent pas une autorisation. Il n’expose pas dans cette session d’outil de configuration des fournisseurs Auth, des modèles de courriel, de SMTP, des durées de session ou des options du service Realtime. Aucun contournement par API d’administration.

## Client de bureau

Le client utilise uniquement **CLAVE_SUPABASE_PUBLISHABLE_KEY** du projet `bpedafhgfqaqunldmoxi`. L’origine HTTPS est fixée dans [transport.rs](../src-tauri/src/cloud/transport.rs). Aucune variable d’URL ni configuration Vite requise. Une [clé publiable Supabase](https://supabase.com/docs/guides/getting-started/api-keys) est accessible aux destinataires du binaire. Les autorisations reposent sur Auth et RLS. Ne jamais utiliser de clé secrète, de clé `service_role` ou de chaîne de connexion PostgreSQL.

### Développement local

Sur le poste configuré, quitter complètement Clave puis lancer `pnpm dev`. Le fichier local `.cargo/config.toml`, ignoré par Git, fournit la valeur à [Cargo](https://doc.rust-lang.org/cargo/reference/config.html#env) uniquement pour ce projet. Une variable de processus déjà définie a priorité.

Sur un autre poste de développement, ajouter à la section `[env]` du fichier Cargo à la racine du dépôt la valeur **Publishable** de **Project Settings → API Keys**, en remplaçant le texte entre guillemets.

```toml
[env]
CLAVE_SUPABASE_PUBLISHABLE_KEY = "clé publiable du projet Clave"
```

### Versions distribuées

La [variable de dépôt GitHub Actions](https://github.com/Sch0606/app-mdp/settings/variables/actions) `CLAVE_SUPABASE_PUBLISHABLE_KEY` est transmise à l’étape Tauri de [release.yml](../.github/workflows/release.yml) pour Windows et macOS. Le [script de construction Rust](../src-tauri/build.rs) contrôle le préfixe, la longueur et les caractères avant toute incorporation. Avec `CLAVE_REQUIRE_CLOUD=1`, une valeur absente ou invalide bloque la publication. Le format seul ne garantit pas le projet. La valeur initiale a été vérifiée sur le point d’accès public Auth puis comparée à celle de GitHub.

L’application installée utilise la valeur compilée si aucune variable de processus n’est définie. Une surcharge explicite vide ou invalide désactive Auth. Le coffre fonctionne hors ligne. La configuration ne touche ni au trousseau, ni à la signature des mises à jour, ni aux droits de la base.

Pour renouveler la clé, vérifier la nouvelle valeur sur le même projet, mettre à jour le fichier local et la variable GitHub, puis reconstruire et distribuer les applications avant de retirer l’ancienne valeur. Une modification dans GitHub ne change pas les binaires déjà installés. Aucun déploiement n’est déclenché par le seul enregistrement de la variable.

### Reprise facultative sur le poste

Après connexion, choisir **Rester connecté sur cet appareil**, puis quitter complètement Clave. Relancer avec la même configuration publique et le même profil système. Clave tente le renouvellement dans Rust. Sans ce choix, quitter impose une nouvelle connexion. Chaque profil doit disposer de son propre Gestionnaire d’identifiants, trousseau de protection des données ou service Secret Service. Aucun secret serveur à configurer. [Détails et limites](securite-cloud.md#persistance-native-facultative).

Sans clé publiable utilisable, le module Auth reste désactivé et ne supprime pas une session antérieure du trousseau. Relancer avec la configuration du même projet pour accéder à la déconnexion. Une panne réseau avec la configuration présente permet toujours de demander la déconnexion locale. En cas d’alerte sur le nettoyage, rétablir les droits du profil et l’accès au trousseau, puis réessayer. Ne pas supprimer manuellement le marqueur pour simuler une déconnexion.

## Confirmation e-mail à six chiffres

**État vérifié le 20 décembre 2026, sans modification distante.** Sur `bpedafhgfqaqunldmoxi`, la confirmation est obligatoire. Le [fournisseur Email](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/providers) indique 8 chiffres et 3 600 secondes. Le [modèle Confirm sign up](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/templates/confirm-sign-up) envoie uniquement un lien `{{ .ConfirmationURL }}`. Le service intégré actuel verrouille le modèle et limite les envois aux adresses de l’équipe, à raison de deux courriels par heure pour le projet. Un lien déjà utilisé ne peut pas être validé à nouveau. Une fois l’adresse confirmée, revenir dans Clave et choisir **J’ai déjà un compte**.

**Client préparé, envoi à six chiffres en attente.** Le formulaire accepte six chiffres, y compris les zéros initiaux. Il reconnaît aussi deux groupes de trois séparés par un espace. Rust valide strictement six chiffres ASCII avant le POST `/verify` de type `signup`. Le client ne génère ni ne tronque le code. L’interface temporise le renvoi pendant 60 secondes après une demande d’inscription ou de renvoi acceptée. Une réponse de renvoi réussie ne garantit pas la livraison. Le [quota de vérification](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/rate-limits) est de 30 requêtes par adresse IP sur cinq minutes. Il ne garantit pas un plafond par code. Voir les [limites Supabase](https://supabase.com/docs/guides/auth/rate-limits).

**Validation après autorisation et activation.** Sur un compte de test neuf, contrôler la réception de six chiffres, puis demander un renvoi après le délai. Vérifier le refus du premier code après émission du nouveau, le succès du dernier et le maintien du verrouillage local. Se déconnecter et se reconnecter avec le mot de passe Cloud. Vérifier le redémarrage avec et sans mémorisation. Tester l’expiration avec un autre code laissé inutilisé au-delà de sa durée de validité. Ne consigner ni code, ni lien complet, ni jeton.

## Réglages proposés avant activation

**Proposition uniquement.** Aucun de ces réglages n’a été modifié. Valider chaque changement dans le projet confirmé. Ils s’appliquent à l’ensemble de ses clients.

1. Dans **Authentication → Sign In / Providers**, vérifier Email, les inscriptions et **Confirm email**. Activer ces trois options pour l’essai approuvé. Laisser les accès anonymes désactivés. L’application attend une vérification d’adresse et refuse une session automatique lors de l’inscription. Conserver les protections anti-abus. Si un CAPTCHA est obligatoire, développer son intégration avant d’ouvrir les inscriptions.
2. Après accord, configurer d’abord un SMTP personnalisé avec un expéditeur vérifié. Dans **Sign In / Providers → Email**, régler **Email OTP length** de 8 à 6. Ce réglage concerne tous les OTP e-mail du projet. Examiner les autres clients avant la bascule. Conserver **Email OTP expiration** à 3 600 secondes et vérifier les quotas après le changement de SMTP. Dans **Emails → Confirm sign up** uniquement, remplacer le lien par le code `{{ .Token }}`. Exemple de corps HTML.

```html
<h2>Confirmez votre compte Clave Cloud</h2>
<p>Saisissez ce code à 6 chiffres dans Clave pour confirmer votre adresse.</p>
<p><strong>{{ .Token }}</strong></p>
<p>Ce code ne déverrouille pas votre coffre. Ne le partagez avec personne.</p>
```

La [génération par Supabase Auth](https://github.com/supabase/auth/blob/v2.200.0/internal/api/mail.go#L304-L338) dépend de la longueur configurée. Le [modèle de courriel](https://supabase.com/docs/guides/auth/auth-email-templates) affiche le code produit sans le transformer. Le passage de huit à six chiffres réduit le nombre de combinaisons par un facteur 100. Une durée de 600 secondes limiterait le temps de validité mais pourrait pénaliser les réceptions tardives. Cette réduction nécessite une décision séparée.

3. Dans les réglages Email, aligner la longueur minimale du mot de passe Cloud sur les 12 caractères proposés dans le client à l’inscription. Vérifier les règles de robustesse et de mots de passe compromis disponibles. La politique du mot de passe maître local est indépendante. Dans **Authentication → Sessions**, conserver rotation et détection de réutilisation, autoriser plusieurs sessions simultanées et vérifier l’expiration du JWT. Tester par exemple 15 minutes en environnement de validation. Réduire la durée augmente les renouvellements. Ne pas interrompre des sessions existantes sans accord.
4. Le [service SMTP par défaut](https://supabase.com/docs/guides/auth/auth-smtp) limite les destinataires aux membres de l’équipe et impose des quotas. Pour d’autres adresses, configurer **Authentication → SMTP Settings** avec un domaine vérifié et des identifiants saisis exclusivement dans le Dashboard. Ne pas inscrire d’utilisateur réel pendant cette phase.
5. Pour la future diffusion, vérifier dans les paramètres Realtime que les canaux privés sont utilisables. Proposer de désactiver l’accès public après inventaire des autres clients. Ce changement global peut les interrompre. La migration ne modifie aucun paramètre global ni la publication Postgres Changes.

## Migration appliquée après accord explicite

[SQL exécuté](../supabase/migrations/20261220193234_clave_cloud_vaults.sql). La CLI 3.7.0 a produit le fichier local par `supabase migration new clave_cloud_vaults`. Après relecture de la référence et des prérequis, le connecteur a appliqué le SQL approuvé avec `apply_migration`. L’historique distant contient une seule migration, `20261220193234 clave_cloud_vaults`. Le préfixe local a été aligné sur cette version en conservant le contenu exact. Ne pas la rejouer sur ce projet.

| Objet | Effet et risque |
| --- | --- |
| `public.clave_vaults` | Un instantané par UUID Auth, révision positive, octets non vides. Un effacement du compte supprimera sa ligne par cascade. La taille, la présence et la révision restent observables. Le type bytea ne prouve aucun chiffrement. |
| `clave_read_own_vault` | RLS activée et forcée. Retrait des droits par défaut sur cette nouvelle table. SELECT seul pour un JWT authenticated avec le bon `sub` et `is_anonymous=false`. L’absence de ce champ refuse la lecture. Aucun INSERT, UPDATE, DELETE ou TRUNCATE client. |
| `clave_internal.notify_vault_change()`, `clave_vault_changed` | Schéma dédié sans accès API client, fonction exécutée avec les droits de l’appelant et chemin de recherche vide. Après insertion ou mise à jour, émettre `vault_changed` avec `{}` sur le canal privé `clave:<uuid>`. Ni copie de ligne, ni envoi de clé. |
| `clave_receive_own_changes` | Politique SELECT sur `realtime.messages`, limitée au Broadcast du sujet demandé et lié à l’UUID d’un compte non anonyme. Aucun droit d’émission client ajouté. Les futures politiques permissives pourraient élargir cet accès. |

La révision positive ne garantit pas à elle seule une progression. Il faudra définir la comparaison atomique et le contrôle des appareils avant d’autoriser une première écriture. Le futur chemin d’écriture devra pouvoir émettre le signal avec ses droits réels. Ne pas créer de fonction privilégiée pour contourner RLS. L’autorisation du canal est évaluée à l’abonnement et doit être retestée à chaque renouvellement. Voir [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security), [privilèges de l’API](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically), [Broadcast](https://supabase.com/docs/guides/realtime/broadcast) et [autorisations Realtime](https://supabase.com/docs/guides/realtime/authorization).

**Contrôles distants après application.** Table vide, RLS activée et forcée, deux politiques SELECT conformes, déclencheur actif, fonction sans élévation de privilèges et chemin de recherche vide. Le rôle authenticated a uniquement la lecture de la table. Aucune lecture pour anon ou service_role, aucune écriture directe ni accès au schéma interne pour ces trois rôles. Aucune publication de la table. Les diagnostics de santé et de sécurité ne signalent rien.

Le diagnostic de performance [Auth RLS Initialization Plan](https://supabase.com/docs/guides/database/database-linter?lint=0003_auth_rls_initplan) signale les deux politiques. Les fonctions sont déjà placées dans des sous-requêtes. Les EXPLAIN distants des prédicats reproduits en lecture seule indiquent deux InitPlan et un accès par la clé primaire pour le coffre, quatre InitPlan avec filtre constant faux hors canal pour Realtime. Ces contrôles ne reproduisent pas une connexion WebSocket authentifiée. Recontrôler sous les rôles et les charges réelles avant optimisation. Aucune modification supplémentaire effectuée.

**Validation restante après autorisation dédiée.** Tester deux identités synthétiques autorisées, les refus d’écriture, le sujet privé d’un tiers et le réabonnement. Ne jamais tester avec une clé qui contourne RLS. En cas d’incident après publication, suspendre les accès via une migration corrective approuvée, préserver les lignes et examiner les dépendances avant tout retrait de schéma.

## Google et Apple, phase préparatoire

L’état des fournisseurs dans le Dashboard reste à vérifier. Cette étape ne les a ni configurés ni activés. Après accord, créer les identifiants OAuth du service chez [Google](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) et l’identifiant Services chez [Apple](https://supabase.com/docs/guides/auth/social-sign-in/auth-apple). Déclarer chez eux le retour HTTPS `https://bpedafhgfqaqunldmoxi.supabase.co/auth/v1/callback`. Saisir les identifiants et secrets fournisseur uniquement dans les écrans de configuration sécurisés. Planifier le renouvellement du secret Apple au plus tard tous les six mois. Conserver le fichier de signature Apple séparément.

Pour le retour de Supabase vers Clave, sélectionner et auditer une URI d’application enregistrée ou un retour loopback sur port dynamique. Restreindre la liste de redirections aux destinations nécessaires. Ouvrir le navigateur système, employer [Authorization Code avec PKCE](https://supabase.com/docs/guides/auth/sessions/pkce-flow), associer chaque opération à une tentative unique, vérifier le retour, le délai et la corrélation, échanger le code dans Rust. Garder le vérificateur uniquement en mémoire et consommer le retour une fois. Le client actuel n’enregistre aucune URI, ne lance pas cette connexion et ne conserve aucun jeton de fournisseur.
