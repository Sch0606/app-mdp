# Récupération du compte Clave Cloud

État du 21 décembre 2026. Implémentation locale, déploiement en attente. L’[audit initial](audit-recuperation-compte-cloud.md) reste le relevé de la situation avant ces changements.

## Décision de déploiement

**Ne pas ouvrir la récupération au public à ce stade.** La lecture agrégée du projet `app-mdpClave` compte quatre comptes, trois adresses confirmées et aucun TOTP vérifié. Le [tableau MFA](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/mfa) autorise déjà TOTP, dix facteurs par personne et quinze minutes pour terminer une connexion AAL1 nécessitant la MFA. Aucun compte n’a été modifié.

Dans Clave, un compte sans application vérifiée peut encore se connecter avec son mot de passe Cloud. Il ne peut pas récupérer ce mot de passe par e-mail seul. Cette dernière restriction a une portée limitée au client tant que le compte n’est pas protégé chez Supabase. Dans [Auth v2.200.0](https://github.com/supabase/auth/blob/v2.200.0/internal/api/user.go#L98-L103), l’obligation AAL2 pour modifier le mot de passe dépend de la présence de la MFA sur le compte. Un autre client peut utiliser directement Auth. Une politique RLS sur les données du coffre ne contrôle pas les routes Auth.

### Migration proposée, à approuver séparément

1. **Préparer les clients.** Vérifier les versions de bureau en circulation et valider le parcours sur un compte dédié. Prévenir les quatre titulaires, y compris celui dont l’adresse reste à confirmer. Conserver la confirmation d’adresse et les identifiants actuels. Expliquer qu’une application sera nécessaire pour la connexion après l’association et pour récupérer le compte. Ne déclencher ni inscription ni déconnexion collective.
2. **Proposer l’association après connexion.** Chaque titulaire peut revenir au coffre sans s’inscrire à la MFA. Demander de vérifier le premier appareil, puis de créer une seconde association sur un appareil indépendant. Tester une reconnexion avec chacun avant d’abandonner l’ancien appareil. Ne jamais partager le même QR entre les deux appareils. Suivre uniquement les nombres de comptes équipés de zéro, un ou plusieurs facteurs vérifiés.
3. **Vérifier la protection serveur.** Avant ouverture générale, vérifier avec un client indépendant le refus d’une modification par e-mail seul pour les comptes protégés. Examiner aussi l’inscription, le premier facteur, la suppression du dernier, les suppressions simultanées et les autres méthodes de connexion existantes. Démontrer une protection côté serveur pour les comptes sans facteur et les nouvelles inscriptions, ou maintenir la récupération générale fermée. Évaluer les règles d’accès AAL2 pour les données avant toute future synchronisation. Aucune règle distante appliquée.
4. **Décider de l’obligation.** Soumettre les résultats et le traitement des retardataires au propriétaire. Ne rendre la MFA obligatoire qu’après accord explicite et vérification de la capacité de chaque titulaire à se reconnecter. En cas d’incident, suspendre les nouveaux envois côté client et conserver la vérification des appareils existants. Ne jamais désactiver la MFA pour résoudre une panne de messagerie.

## Parcours côté Clave

### Connexion et association

Depuis l’écran du coffre fermé, ouvrir **Compte Cloud**. Le serveur vérifie le mot de passe. Quand le profil inclut un facteur vérifié, la connexion reste en attente d’un code TOTP. Une collection de facteurs absente de la réponse entraîne une lecture de `GET /user`. Un type vérifié sans application TOTP utilisable bloque la connexion dans cette version. Une reprise avec un niveau insuffisant est écartée. La mémorisation reste volontaire.

Dans **Sécurité du compte**, consulter les appareils vérifiés avec `GET /user`. Pour associer un appareil, saisir un nom distinct et le mot de passe Cloud actuel. Clave effectue une nouvelle connexion du même compte avec `POST /token?grant_type=password`. En présence d’un facteur vérifié, fournir aussi le code d’un appareil déjà associé. Supabase doit valider cette seconde preuve avant l’ajout.

- `POST /factors` demande un facteur `totp` avec le nom choisi et l’émetteur Clave Cloud. Le QR SVG fourni par Supabase est affiché comme image locale. L’adresse secrète `otpauth://` est révélée seulement sur demande. Le champ secret séparé est ignoré. Aucun service de génération de QR, enregistrement sur disque ou copie automatique.
- Scanner le QR avec Google Authenticator, Microsoft Authenticator ou Aegis. Valider le premier code. L’appareil est considéré actif après le défi natif, la vérification AAL2 et la relecture du profil. La session issue de la nouvelle authentification remplace la précédente, en conservant la préférence de mémorisation. Supabase peut invalider les sessions d’un niveau inférieur.
- En cas d’abandon, Clave tente d’effacer uniquement son facteur encore non vérifié et de fermer la session temporaire. Une coupure peut laisser un facteur en attente. Après une réponse perdue, relire la liste avant de recommencer avec un nom distinct.
- Un retrait nécessite une nouvelle authentification par mot de passe et un code d’un **autre appareil que l’utilisateur conserve**. Clave vérifie la présence des deux facteurs avant `DELETE /factors/{id}`. Le dernier appareil est protégé dans Clave. Cette vérification n’est pas une garantie atomique entre clients indépendants.

### Mot de passe oublié

| Étape | Appel Supabase et vérification |
| --- | --- |
| Demande | `POST /recover` avec la seule adresse. La file Rust répond à l’interface avant d’attendre la livraison SMTP. La réponse ne dépend pas de l’existence du destinataire. Une erreur de configuration ou de résolution locale reste explicite. Le serveur conserve ses quotas. |
| E-mail | `POST /verify` avec `type=recovery`, l’adresse conservée par Rust et les six chiffres, zéros initiaux compris. Le type `signup` reste réservé à l’inscription. La durée maximale est de 3 600 secondes et le délai de renvoi de 60 secondes. Les contrôles d’expiration et d’usage unique appartiennent à Auth. |
| Application | Sélectionner un TOTP déjà vérifié du compte. Clave demande un défi neuf avec `POST /factors/{id}/challenge`, puis envoie `challenge_id` et `code` à `POST /factors/{id}/verify`. Vérification du type, de l’échéance, de l’émetteur, du sujet, de la continuité de session et du niveau `aal2`. Le profil renvoyé par `GET /user` doit correspondre et inclure l’appareil vérifié. |
| Nouveau mot de passe | Vérifier les deux saisies. La règle existante de Clave reste de 12 points de code minimum et 72 octets UTF-8 maximum sans troncature. Le mot de passe est envoyé seul par `PUT /user` avec la session AAL2. Le minimum Supabase relevé dans l’audit est de six caractères, inchangé. Les autres clients ne sont pas soumis au minimum de Clave. |
| Fin | `POST /logout?scope=global` demande la révocation des sessions, y compris celle de récupération. Toute réponse ambiguë est distinguée d’une modification confirmée. Aucune nouvelle tentative automatique de changement. Se reconnecter avec le nouveau mot de passe et un facteur. |

L’état de récupération existe uniquement en mémoire dans la file Rust. Il n’est accessible ni au renouvellement, ni au trousseau, ni aux commandes du coffre. Une reprise ou une session Cloud active doit d’abord être fermée. Les jetons de renouvellement de récupération sont effacés dès l’échange traité. L’application accorde dix minutes pour le second facteur ou l’association et cinq minutes pour choisir le mot de passe après AAL2. Ces bornes locales peuvent être raccourcies par les échéances serveur. L’abandon et l’expiration déclenchent une tentative de fermeture de la session concernée. L’arrêt forcé du processus ou une panne réseau peuvent empêcher cette fermeture distante.

La lecture des claims du JWT reçu directement sur HTTPS sert à vérifier la cohérence. Supabase vérifie le jeton et prend la décision d’autorisation. Le niveau AAL2 ne garantit pas à lui seul l’ordre des preuves dans un autre client. Les JWT déjà délivrés peuvent fonctionner jusqu’à leur échéance après la [révocation globale](https://supabase.com/docs/guides/auth/signout). Les jetons, corps d’erreur bruts et identifiants de défi ne sont pas transmis à React. Les codes saisis passent par IPC sans journalisation. Le QR et l’adresse d’association contiennent un secret. Ne pas les capturer, même dans un dossier de support.

### Perte de tous les appareils

Utiliser le second appareil déjà vérifié pour se connecter, associer un remplaçant puis retirer l’appareil perdu. Sans aucun appareil utilisable, aucune dérogation par e-mail, kit de secours ou assistance. Même une session mémorisée ne permet pas de remplacer les facteurs sans nouvelle preuve. Le compte Cloud peut rester définitivement inaccessible. La création éventuelle d’un autre compte ne donne aucun droit sur l’ancien.

Le kit de secours, son code unique de 160 bits, son PDF, le mot de passe maître, Argon2id, AES-256-GCM, les clés et les formats du coffre restent indépendants. L’accès local hors ligne reste disponible. La synchronisation reste désactivée.

## Configuration restante

Le [modèle de récupération](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/templates/reset-password) relu pendant cette intervention utilise un lien `{{ .ConfirmationURL }}`. Le SMTP personnalisé pointe vers `smtp.resend.com`, port 465. Le nom affiché est Clave. L’adresse est masquée dans la lecture actuelle et le [dernier relevé SMTP](durcissement-auth-cloud.md) indique `noreply@auth.clave.fr`.

Après autorisation séparée, sur le périmètre de recette approuvé, conserver Resend, l’expéditeur, la confirmation d’inscription, le délai de 60 secondes, les six chiffres, les 3 600 secondes et les plafonds existants. Remplacer uniquement le modèle de récupération par [le HTML proposé](../supabase/templates/recovery.html) et le sujet « Votre code de récupération Clave Cloud ». Le modèle utilise `{{ .Token }}` sans lien. Cette modification affecterait tous les clients du projet. Aucune modification du modèle d’inscription.

Le transport réel refuse les demandes si `CLAVE_CLOUD_RECOVERY_OTP` ne vaut pas `1` **à la compilation**. Cette variable non secrète permet de préparer une compilation de recette après configuration et accord. Elle ne modifie aucun réglage Supabase et ne bloque pas les appels d’autres clients. L’origine Auth reste celle du projet fixée dans Rust. Vérifier la cible avant tout essai. Aucun déploiement ni publication automatique.

## Fichiers de cette intervention

| Domaine | Fichiers |
| --- | --- |
| Session et transport Auth | [mod.rs](../src-tauri/src/cloud/mod.rs), [transport.rs](../src-tauri/src/cloud/transport.rs), [safe_fetch.rs](../src-tauri/src/safe_fetch.rs) pour la précision du commentaire sur les méthodes HTTP |
| Vérifications et gestion des appareils | [mfa.rs](../src-tauri/src/cloud/mfa.rs), [devices.rs](../src-tauri/src/cloud/mfa/devices.rs), [recovery.rs](../src-tauri/src/cloud/mfa/recovery.rs) |
| Commandes de la fenêtre principale | [lib.rs](../src-tauri/src/lib.rs) et [clave.json](../src-tauri/permissions/clave.json) |
| Interface | [CloudAccount.jsx](../src/components/cloud/CloudAccount.jsx), [CloudVerification.jsx](../src/components/cloud/CloudVerification.jsx), [CloudSecurity.jsx](../src/components/cloud/CloudSecurity.jsx), [CloudCode.jsx](../src/components/cloud/CloudCode.jsx), [CloudPasswordField.jsx](../src/components/cloud/CloudPasswordField.jsx) et [style.css](../src/style.css) |
| Essais | [tests.rs](../src-tauri/src/cloud/tests.rs), [mfa_flow.rs](../src-tauri/src/cloud/tests/mfa_flow.rs), [cloudRecovery.spec.js](../tests/e2e/cloudRecovery.spec.js) et [cloudRecovery.test.js](../tests/unit/cloudRecovery.test.js) |
| Déploiement | [Proposition locale du courriel](../supabase/templates/recovery.html) et le présent document |

## Validation

Les tests [Rust](../src-tauri/src/cloud/tests/mfa_flow.rs) utilisent un faux transport, les tests [Playwright](../tests/e2e/cloudRecovery.spec.js) un pont Tauri simulé, des codes fictifs et une image SVG de test. Les [tests JS](../tests/unit/cloudRecovery.test.js) vérifient le modèle et la portée des commandes. Ces vérifications sont locales. Le contrôle distant s’est limité à une lecture agrégée et aux réglages visibles du projet.

| Contrôle local | Résultat du 21 décembre 2026 |
| --- | --- |
| `pnpm test:unit` | 113 réussites, zéro échec. |
| `pnpm check` | 236 réussites, zéro échec. Cinq essais Windows sur le trousseau, WebView2, le presse-papiers et Windows Hello sont ignorés par défaut. |
| `pnpm web:build` | Compilation réussie. Vite signale des blocs JavaScript de plus de 500 ko. |
| `pnpm test:e2e --workers=3` | 161 réussites sur 165. Quatre scénarios Cloud ont dépassé le délai de 30 secondes pendant l’exécution simultanée de la suite Rust. |
| `pnpm test:e2e tests/e2e/cloud --workers=2` | 32 réussites sur 32, dont les quatre scénarios concernés. Le délai des deux parcours longs a été étendu dans les tests. Les 165 scénarios ont donc tous réussi sur l’ensemble des deux passages. |

### Recette réelle après accord explicite

1. Utiliser uniquement un compte dédié et deux appareils indépendants, sans coffre personnel. Vérifier l’inscription classique, la connexion avant association et le refus de récupération dans Clave sans TOTP.
2. Associer le premier appareil, tester un code erroné, l’annulation et la validation. Vérifier la connexion normale et la reprise avec MFA. Associer le second après réauthentification. Contrôler sa capacité à se connecter séparément.
3. Déclencher une récupération. Vérifier l’expéditeur, le modèle, le renvoi, l’expiration et l’invalidation d’un code utilisé. Éviter les rafales, les captures de secrets et les journaux de corps de requête.
4. Vérifier sur le compte dédié que Supabase refuse le changement en AAL1. Tester un défi expiré ou consommé, puis terminer avec le second appareil. Vérifier l’échec de l’ancien mot de passe et du renouvellement d’une seconde session préexistante. Vérifier le succès du nouveau mot de passe suivi du TOTP.
5. Contrôler la suppression d’un appareil après preuve par l’autre, puis l’impossibilité de retirer le dernier dans Clave. Exercer l’accès hors ligne avec un coffre de test. Vérifier qu’aucune récupération ne l’a ouvert ni modifié.

### Références techniques

[Modèles d’e-mail](https://supabase.com/docs/guides/auth/auth-email-templates), [gestion des mots de passe](https://supabase.com/docs/guides/auth/passwords), [API MFA](https://supabase.com/docs/guides/auth/auth-mfa), [routes Auth](https://github.com/supabase/auth/blob/v2.200.0/internal/api/api.go#L235-L305), [vérification de récupération](https://github.com/supabase/auth/blob/v2.200.0/internal/api/verify.go#L230-L272), [défis TOTP](https://github.com/supabase/auth/blob/v2.200.0/internal/api/mfa.go#L590-L762) et [rotation de session](https://github.com/supabase/auth/blob/v2.200.0/internal/api/token.go#L347-L443).
