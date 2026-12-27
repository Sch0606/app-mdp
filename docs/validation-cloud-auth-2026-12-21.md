# Clave Cloud — Validation de l’authentification du 21 décembre 2026

**Décision — essais privés sur Windows, avec des destinataires déjà vérifiés.** Le compte de test a été confirmé par Supabase puis utilisé pour une connexion par mot de passe, une reprise après redémarrage et une déconnexion. Une bêta en libre inscription et une publication publique restent prématurées. Cloudflare limite les destinataires et la politique de mot de passe du serveur est moins stricte que celle de Clave.

Périmètre de l’audit — application de développement Windows, projet Supabase `app-mdpClave`, domaine `auth.clave.fr` et boîte Gmail de test. Heures de Paris, UTC+1. L’inscription et la confirmation avaient déjà eu lieu au début du contrôle. Leur reconstitution repose sur les messages reçus, les journaux Auth et HTTP, les métadonnées du compte et les manipulations décrites par le testeur. Le testeur a ensuite utilisé Clave pour la reconnexion et la déconnexion. La relance en développement et le contrôle de la rotation ont eu lieu pendant l’audit.

## 1. Envois Cloudflare et réception réelle

Le tableau de bord Email Sending indique un domaine actif, des enregistrements DNS configurés et une réputation saine. Sur les sept derniers jours, trois messages envoyés et trois livrés, dont un essai SMTP antérieur et deux confirmations. Aucun rebond ni signalement de spam affiché. Cet échantillon ne mesure pas la délivrabilité à grande échelle.

| Vérification | Premier envoi | Renvoi |
| --- | --- | --- |
| Date du message | 17 h 17 min 33 s | 17 h 19 min 23 s |
| Délai de réception indiqué par Gmail | 6 s | 2 s |
| Expéditeur observé | Clave, `noreply@auth.clave.fr` | Identique |
| Format dans le corps du message | 6 chiffres | 6 chiffres, valeur différente |
| SPF, DKIM et DMARC selon Gmail | Trois succès | Trois succès |

SPF est publié sur `cf-bounce.auth.clave.fr` avec `include:_spf.mx.cloudflare.net`. Le sélecteur DKIM est `cf-bounce` et le domaine de signature est `auth.clave.fr`. La politique de `_dmarc.auth.clave.fr` est `p=reject`. Les en-têtes indiquent une soumission authentifiée et chiffrée (ESMTPSA). Les dates à la seconde correspondent aux demandes de confirmation Supabase. L’adresse de destination est vérifiée dans Cloudflare. Les deux messages ont été trouvés dans la boîte de réception.

## 2. Contrôles sur Supabase réel

### Chronologie du compte de test

| Heure de Paris | Preuve observée | Conclusion |
| --- | --- | --- |
| 17 h 17 min 33 s | Création dans `auth.users`, POST `/signup` 200 et demande de confirmation | Inscription reçue |
| 17 h 19 min 23 s | POST `/resend` 200, nouvel événement de confirmation et second courriel | Renvoi accepté environ 110 s après l’inscription |
| 17 h 20 min 13 s et 17 h 21 min 15 s | Deux POST `/verify` 403 avec `otp_expired` | Le testeur rapporte avoir changé le dernier chiffre du second code. Les journaux ne distinguent pas les valeurs refusées. |
| 17 h 21 min 42 s | POST `/verify` 200, événement `user_signedup`, `email_confirmed_at` et première connexion renseignés | Adresse réellement confirmée. Aucune confirmation en attente au contrôle. |
| 17 h 21 min 44 s | POST `/logout?scope=local` 204 | Première session fermée |
| 17 h 24 min 54 s | POST `/verify` 403 avec `otp_expired` | Refus postérieur à la confirmation. Le journal ne permet pas d’attribuer cet essai à un code particulier. |
| 17 h 35 min 13 s | POST `/token` 200 avec `grant_type=password`, nouvelle session du même compte | Connexion distincte de celle créée par la confirmation |
| 17 h 38 min 26 s | Après relance par `pnpm dev`, POST `/token` 200 avec `grant_type=refresh_token` | La même session créée à 17 h 35 a été renouvelée. Un jeton de renouvellement révoqué et un actif, comptés sans lire leurs valeurs. |
| 17 h 39 min 17 s | POST `/logout?scope=local` 204, événement `logout` | Retour au formulaire constaté par le testeur. Aucune session restante pour ce compte au contrôle de 17 h 42. |

La passerelle HTTP horodate le début de la requête, parfois une seconde avant l’événement Auth. Les heures de création, de confirmation et de renouvellement viennent des enregistrements Auth. Le refus générique `otp_expired` ne prouve à lui seul ni une expiration au bout d’une heure, ni une réutilisation, ni le rejet de l’ancien code après renvoi.

### Configuration lue dans le tableau de bord

| Paramètre | Valeur constatée |
| --- | --- |
| SMTP personnalisé | Activé, `smtp.mx.cloudflare.net`, port 465 avec TLS implicite, conforme au [service SMTP Cloudflare](https://developers.cloudflare.com/email-service/api/send-emails/smtp/) |
| Expéditeur | `Clave` et `noreply@auth.clave.fr`, identiques dans Supabase et les messages reçus |
| Modèle d’inscription | Sujet « Votre code de confirmation Clave Cloud ». Le corps source contient `{{ .Token }}` et indique une heure, sans lien de confirmation. |
| Origine du code | Aucun hook Auth personnalisé. [Le modèle Supabase](https://supabase.com/docs/guides/auth/auth-email-templates) insère le code généré par Auth. Les requêtes d’inscription et de renvoi de Clave ne fournissent aucun code. |
| Fournisseur e-mail | Actif, inscription autorisée, confirmation exigée, connexions anonymes désactivées. Les liens magiques et OTP par e-mail sont aussi activés. |
| OTP | 6 chiffres, expiration 3 600 s, intervalle minimal d’envoi de 60 s par utilisateur |
| Envois | 30 e-mails par heure pour le projet |
| Limites par IP sur 5 minutes | 30 vérifications, 30 demandes d’inscription ou connexion selon la catégorie du tableau de bord, 150 renouvellements |
| Sessions | Jeton d’accès valable 3 600 s. Détection de réutilisation active, tolérance de 10 s. Sessions multiples autorisées, durée absolue et inactivité à 0, donc sans coupure automatique configurée. |

**Historique des limites.** Le seul changement de débit visible dans les journaux Auth des dernières 24 heures est le passage de 2 à 30 e-mails par heure à 17 h 12 min 10 s, avant cet audit. C’est le [comportement documenté lors de l’activation du SMTP personnalisé](https://supabase.com/docs/guides/auth/auth-smtp). La limite de vérification est restée à 30 par IP sur cinq minutes par rapport au relevé du 20 décembre. Les [plafonds par IP](https://supabase.com/docs/guides/auth/rate-limits) ne démontrent pas un plafond par code. Aucune rafale n’a été envoyée et aucun réglage n’a été modifié.

### Ce que Clave contrôle

La [logique Rust](../src-tauri/src/cloud/mod.rs) exige une identité non anonyme, un champ `email_confirmed_at` non vide, deux jetons et une durée admissible. Le [transport](../src-tauri/src/cloud/transport.rs) vérifie une confirmation de type `signup`. Le renouvellement est programmé environ une minute avant l’échéance habituelle, ou dès la reprise d’une session mémorisée. Le testeur a constaté « Compte Cloud connecté », la reprise par le trousseau et la synchronisation désactivée. L’écran exact du premier succès OTP n’a pas été observé en direct pendant cet audit.

La mémorisation est facultative. Le jeton d’accès reste dans le processus Rust. Le [trousseau Windows](../src-tauri/src/cloud/storage/windows.rs) enregistre le jeton de renouvellement avec les références du compte, du projet et de l’emplacement. Le [fichier de reprise](../src-tauri/src/cloud/storage.rs) ne contient qu’un identifiant aléatoire. Le renouvellement contrôle l’identité et relit l’enregistrement avant de réautoriser la reprise. Les essais natifs portent sur des entrées synthétiques isolées. Aucune lecture des identifiants personnels du trousseau par l’auditeur.

## 3. Tests automatisés locaux

| Exécution | Résultat |
| --- | --- |
| `pnpm test:unit` | 108 réussites |
| `pnpm web:build` | Compilation réussie, avertissement sur deux fichiers JavaScript de plus de 500 ko après minification |
| `pnpm check --locked --offline -- --test-threads=4` | 219 réussites, dont 22 tests Cloud. Cinq tests ignorés par défaut. |
| Tests natifs Windows lancés séparément | 3 réussites parmi ces 5 tests. Trousseau, reprise entre deux processus WebView2 et isolation des commandes entre fenêtres. Les deux autres, Windows Hello et presse-papiers, sont hors périmètre. |
| `python -B tests/test_tauri_static_app.py` | 9 réussites |
| `pnpm test:e2e --workers=3 --reporter=list` | 156 réussites en 4,3 minutes, dont [23 scénarios Cloud](../tests/e2e/cloud.spec.js) avec les deux cas ajoutés pendant cet audit |

La première exécution de Playwright en environnement isolé a échoué et son serveur d’aperçu est resté bloqué sur le port 4173. Une tentative de relance a rencontré le verrou de Vite. Après arrêt de ce seul serveur de test, la suite complète sous Windows s’est terminée normalement, avec un code de sortie nul. Les totaux correspondent aux exécutions finales.

Les contrôles Windows utilisent le vrai Gestionnaire d’identifiants et deux processus de test successifs avec des identifiants fictifs. L’API Auth de ces processus est simulée. La reprise réelle du compte de test est documentée séparément en section 2. Aucun test sur un installateur, un redémarrage de Windows, macOS ou Linux.

## 4. Cas contrôlés et limites des preuves

| Scénario | Ce qui a été vérifié | Portée |
| --- | --- | --- |
| Code incomplet, lettres, chiffres non ASCII, longueur excessive | Blocage par React avant l’appel natif et par Rust avant le réseau. Zéros initiaux conservés. | Validations réelles du client sur des valeurs fictives |
| Mauvais code puis succès | Un chiffre modifié d’après le testeur, refus HTTP 403, puis succès HTTP 200 et compte confirmé | Supabase réel et simulation |
| Code déjà consommé | Le simulateur refuse la seconde présentation. L’état réel ne contient plus de confirmation en attente. | Réutilisation précise non établie sur le serveur |
| Remplacement | Les deux vrais codes sont distincts. Deux renvois simulés invalident les précédents. | Rejet du premier code avant confirmation à retester sur le serveur |
| Renvoi | Bouton inactif à 59,999 s et actif à 60 s. Échéance conservée par adresse pendant la navigation. | Horloge contrôlée. Serveur configuré à 60 s, renvoi réel après environ 110 s. Aucun essai distant anticipé. |
| Expiration OTP | Acceptation à 3 599,999 s et refus à 3 600 s dans le modèle | Durée lue sur le serveur, frontière temporelle simulée |
| Quotas | Refus de la 31ᵉ vérification dans le modèle et traitement d’une réponse 429 sans renvoi automatique | Simulation, sans test de charge distant |
| Messagerie indisponible | Envoi accepté sans code saisi, renvoi en erreur, compte maintenu en attente. Renvoi manuel après reprise puis connexion par mot de passe possible malgré une nouvelle panne d’envoi. | Pont Tauri simulé, sans interruption de Cloudflare |
| Supabase indisponible | Échecs à l’inscription, au renvoi, à la vérification, à la connexion et au renouvellement. Erreurs 408 et 5xx traduites. En cas de déconnexion hors ligne, oubli local et absence de promesse de révocation distante. | [Transport et réponses simulés](../src-tauri/src/cloud/tests.rs), déverrouillage local vérifié sur un coffre fictif |
| Session expirée ou révoquée | Refus de reprise si identité différente, réponse ambiguë ou renouvellement refusé. Retour au formulaire et possibilité d’ouvrir le coffre hors ligne. | Simulation. Rotation au redémarrage également validée en réel. Aucune attente d’une heure pour observer l’expiration naturelle d’un JWT. |

Une interruption du trousseau ou du réseau pendant une rotation peut imposer une reconnexion. La [gestion des sessions Supabase](https://supabase.com/docs/guides/auth/sessions) prévoit des exceptions à l’usage unique d’un jeton de renouvellement, notamment la fenêtre de tolérance. La rotation observée ne valide pas toutes les règles de réutilisation.

## 5. Points de sécurité à traiter

1. **Politique du mot de passe Cloud.** Minimum de 6 caractères dans Supabase et de 12 dans Clave. Un autre client peut appliquer le minimum du serveur. L’avis de sécurité Supabase signale aussi le contrôle des mots de passe compromis désactivé. Aligner la règle serveur sur 12 et évaluer la [protection des mots de passe](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection). Les options exigeant une authentification récente et le mot de passe actuel lors d’un changement sont désactivées.
2. **Accès aux inscriptions.** La création de comptes est ouverte et le CAPTCHA est désactivé. Les restrictions de livraison Cloudflare ne contrôlent pas l’accès au point d’inscription. Prévoir une restriction réelle des inscriptions pour un essai sur invitation et un contrôle anti-abus compatible avec le client avant ouverture. Surveiller envois refusés, 429 et échecs de confirmation.
3. **Révocation.** La déconnexion observée retire la session courante. Un [jeton d’accès déjà émis peut rester valable jusqu’à son échéance](https://supabase.com/docs/guides/auth/signout), ici jusqu’à une heure après émission. Exiger une vérification serveur de la session sur les futures opérations sensibles nécessitant une révocation immédiate. La mémorisation peut durer au-delà d’une heure car les sessions n’ont pas de limite de durée ou d’inactivité configurée.
4. **Parcours par lien.** L’URL du site est `http://localhost:3000` sans URL de redirection supplémentaire. Le code d’inscription testé ne nécessite aucune redirection. Prévoir des destinations de production contrôlées avant d’exposer les parcours par lien, notamment la réinitialisation du mot de passe.

## 6. Interventions effectuées

Relance de Clave avec `pnpm dev`, ajout des deux tests sur la panne de messagerie et l’expiration en cours de consultation, mise à jour des références de documentation. Le testeur a terminé la déconnexion. Aucune modification du code livré, des paramètres Supabase ou Cloudflare, des comptes, du chiffrement AES-256-GCM, d’Argon2id, des formats de coffre ou du code de récupération unique de 160 bits. Aucun achat, ajout de dépendance, envoi supplémentaire ou création de version. Synchronisation désactivée.

## 7. Limites de Cloudflare Free

Le compte utilise **Workers Free**. Le tableau de bord indique une adresse vérifiée et affiche 3 envois sur une capacité illimitée vers ces destinations pour la journée UTC. Le quota journalier pour d’autres destinataires est indisponible. Le domaine validé n’ouvre pas l’envoi à des adresses arbitraires.

La [tarification Cloudflare](https://developers.cloudflare.com/email-service/platform/pricing/) exclut les adresses vérifiées du quota mensuel. Les [limites Cloudflare](https://developers.cloudflare.com/email-service/platform/limits/) prévoient jusqu’à 200 adresses de destination partagées par le compte. Les envois vers ces adresses ne consomment pas le quota journalier, mais restent soumis aux limites de débit et de rafale par zone. Supabase applique toujours son propre plafond de 30 e-mails par heure. Un envoi à un destinataire quelconque avec Cloudflare nécessite Workers Paid et un domaine d’envoi configuré. Le quota journalier applicable dépend alors du compte et de sa réputation.

## 8. Conditions d’ouverture

- **Essai privé.** Possible aujourd’hui sur Windows, avec des comptes de test et des destinataires déjà vérifiés. L’accès hors ligne au coffre reste indépendant. Éviter de diffuser le parcours d’inscription tant que le périmètre des inscriptions n’est pas maîtrisé.
- **Bêta élargie.** Résoudre la distribution des courriels et les points de sécurité ci-dessus. Sur un nouveau compte de test autorisé, vérifier séparément le refus d’un renvoi avant 60 s, le rejet du premier code après renvoi avant validation du second, puis le refus du code consommé. Conserver uniquement les horodatages et résultats. Le seul destinataire vérifié est déjà confirmé. Aucun compte n’a été supprimé ou réinitialisé pour recommencer.
- **Public.** Dimensionner et superviser les quotas des deux services, valider la récupération de compte et les liens, éprouver les erreurs de livraison et le renouvellement prolongé sur environnement de recette, puis vérifier les versions distribuées et leurs trousseaux sur chaque système pris en charge. La synchronisation du coffre requiert une validation distincte.
