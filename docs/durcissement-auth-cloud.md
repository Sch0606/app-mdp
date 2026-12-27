# Clave Cloud — Sécurité de l’authentification

**21 décembre 2026 · Application de développement Windows · Supabase Auth v2.200.0**

## 1. Périmètre et état initial

Projet existant `app-mdpClave`, référence `bpedafhgfqaqunldmoxi`, région `eu-west-1`. Le [premier audit](validation-cloud-auth-2026-12-21.md) établit la réception de deux codes différents, une confirmation d’adresse, une connexion par mot de passe, un renouvellement après redémarrage et une déconnexion. Ces événements sont antérieurs aux corrections locales présentées ici.

Au début de cette seconde campagne, Supabase comptait deux comptes confirmés et aucune inscription en attente. Les tableaux de bord indiquaient Supabase Free et Workers Free. L’inscription et la confirmation obligatoire étaient actives, les connexions anonymes désactivées. Le modèle d’inscription utilise `{{ .Token }}`, sur six chiffres, avec une validité de 3 600 s. Les modèles de récupération et de lien magique utilisent `{{ .ConfirmationURL }}` et leurs textes sont encore en anglais.

## 2. Faiblesses confirmées

| Priorité | Constat initial | Conséquence |
| --- | --- | --- |
| Avant extension des essais | Minimum Supabase à 6 et minimum de Clave à 12 | Un client différent peut choisir un mot de passe plus court tant que le serveur accepte 6. |
| Avant extension des essais | React utilisait la longueur UTF-16 du champ. Rust limitait les saisies à 4 096 octets, même à la création. | Certains caractères étaient comptés deux fois par React. Une longue saisie pouvait atteindre Auth puis produire une erreur peu explicite. |
| Avant extension des essais | Inscriptions publiques, aucun CAPTCHA, aucune sélection des testeurs par Auth | Une adresse autorisée par le transport SMTP ne contrôle pas les personnes pouvant appeler Auth. |
| Avant ouverture publique | Adresse de retour locale et aucun parcours de récupération Cloud dans Clave | Un courriel de réinitialisation peut conduire à un service local absent ou sans rapport avec Clave. |
| À décider | Aucun plafond de durée de session ou d’inactivité, détection des mots de passe compromis indisponible sur Free | Une session régulièrement renouvelée peut durer indéfiniment. Le minimum de longueur ne détecte pas un mot de passe déjà divulgué. |

## 3. Modifications locales

| Fichier | Modification |
| --- | --- |
| [cloudPassword.js](../src/lib/cloudPassword.js) | Validation des chaînes, du nombre de points de code et de la taille UTF-8. |
| [CloudAccount.jsx](../src/components/cloud/CloudAccount.jsx) | Erreurs en français avant l’appel natif, refus explicite d’un collage multiligne, avertissement de robustesse compatible avec la connexion. Consigne de confirmation conditionnelle, identique pour une adresse nouvelle ou déjà confirmée. |
| [cloud/mod.rs](../src-tauri/src/cloud/mod.rs) | Validation native indépendante de React. La réponse de connexion peut signaler un mot de passe faible sans transmettre les détails à la WebView. |
| [cloud/transport.rs](../src-tauri/src/cloud/transport.rs) | Distinction entre mot de passe refusé, CAPTCHA en échec, quota dépassé et panne du service. |
| [Tests Rust](../src-tauri/src/cloud/tests.rs), [tests JS](../tests/unit/cloudPassword.test.js) et [tests Playwright](../tests/e2e/cloud.spec.js) | Cas limites, conservation des caractères, anciens comptes, collage et absence d’appel réseau pour les inscriptions rejetées. |

Le compte Cloud et le coffre gardent des commandes et des secrets distincts. Aucune modification du mot de passe maître, des clés, d’AES-256-GCM, d’Argon2id, des formats, de l’unique code de secours de 160 bits, de son PDF ou de la synchronisation. Aucune dépendance ajoutée ni nouvelle version publiée.

## 4. Paramètres distants et décisions

Les valeurs initiales ont été relevées dans le projet existant. Les propositions conditionnelles nécessitent une autorisation séparée avant toute écriture.

| Réglage | Valeur initiale | Proposition et conséquence |
| --- | --- | --- |
| Minimum password length | 6 | **Maintenu à 6 sur décision du propriétaire.** Le passage à 12 reste recommandé avant élargissement. Clave impose déjà 12 à l’inscription. |
| Secure password change | Désactivé | Activer après préparation de la réauthentification des sessions anciennes. Une simple mise à jour pourrait sinon être refusée. |
| Require current password when updating | Désactivé | Évaluer l’activation lors de l’ajout du changement de mot de passe. Tester séparément la récupération sans l’ancien mot de passe. |
| Prevent use of leaked passwords | Désactivé | Indisponible sur Free. Envisager l’activation seulement si une offre compatible est déjà autorisée. |
| Allow new users to sign up | Activé | Pour les essais privés, filtrer les nouveaux comptes avec un hook d’invitation avant création. Si les inscriptions doivent être arrêtées, passer à désactivé après accord. |
| CAPTCHA | Désactivé | Conserver désactivé jusqu’à validation d’un client compatible. Activer ensuite Turnstile sur autorisation. Les anciens clients sans preuve risquent de ne plus pouvoir se connecter. |
| E-mails, vérification, renvoi, renouvellement | 30 e-mails/h, 30 vérifications/5 min/IP, 60 s par destinataire, 150 demandes de jeton/5 min/IP | Conserver ces valeurs. Le quota d’envoi de 30 est corroboré par le premier relevé et le journal de configuration Auth. |
| OTP et confirmation | 6 chiffres, 3 600 s, confirmation obligatoire | Conserver ces trois valeurs. |
| JWT, détection de réutilisation, intervalle | 3 600 s, active, 10 s | Conserver ces trois valeurs. |
| Durée, inactivité, session unique | 0 h, 0 h, désactivée | Sur une offre compatible, étudier 720 h, 168 h et plusieurs sessions. Reconnexion à prévoir. |
| Site URL et Redirect URLs | `http://localhost:3000`, liste vide | Différer le changement jusqu’à la mise en service d’une destination dédiée et vérifiée. Voir section 9. |

## 5. Politique du mot de passe Cloud

Le serveur observé dans les journaux utilise Auth v2.200.0. Son [contrôle de robustesse](https://github.com/supabase/auth/blob/v2.200.0/internal/api/password.go#L26-L69) applique le minimum en points de code Unicode et un maximum de 72 **octets**. Le contrôle est appelé à [l’inscription](https://github.com/supabase/auth/blob/v2.200.0/internal/api/signup.go#L35) et lors de la [mise à jour du mot de passe](https://github.com/supabase/auth/blob/v2.200.0/internal/api/user.go#L51), y compris à l’issue d’une récupération.

La nouvelle validation d’inscription accepte exactement 12 points de code et exactement 72 octets. Les espaces de début et de fin sont conservés. Une chaîne composée uniquement d’espaces est refusée par Clave. Les deux représentations possibles d’une lettre accentuée restent distinctes. Un accent combinant compte pour un point de code supplémentaire. Aucun raccourcissement, remplacement ou changement de casse. Le rejet du collage multiligne évite la suppression silencieuse de retours à la ligne par le champ HTML. L’exclusion des mots de passe entièrement blancs est une précaution locale supplémentaire.

La connexion conserve la limite de transport existante de 4 096 octets et accepte les anciens mots de passe courts. Selon la [documentation Supabase](https://supabase.com/docs/guides/auth/password-security) et le [traitement de la connexion](https://github.com/supabase/auth/blob/v2.200.0/internal/api/token.go#L126-L134), Auth peut renvoyer une session valide avec un avertissement `weak_password`. Clave accepte cette session uniquement si les contrôles d’identité et de confirmation réussissent. Une erreur HTTP reste un échec. Aucun inventaire des longueurs individuelles, aucune migration de mot de passe et aucune réinitialisation forcée.

Le client actuel ne propose ni modification ni réinitialisation du mot de passe **Cloud**. La récupération par kit concerne exclusivement le coffre local. Les deux parcours Cloud futurs devront réutiliser les contrôles à la création et s’appuyer sur la validation serveur avant tout enregistrement.

## 6. Inscription, envoi et prévention des abus

### Distribution à des destinataires libres

L’objectif est qu’une personne puisse saisir son adresse dans Clave et recevoir le code sans intervention préalable de l’administrateur. [Cloudflare Workers Free](https://developers.cloudflare.com/email-service/platform/limits/) autorise seulement les adresses vérifiées individuellement. Une destination était vérifiée au contrôle. La capacité de 30 e-mails par heure est un plafond indépendant du projet Supabase. Elle ne donne aucun droit de livraison supplémentaire.

Le propriétaire a retenu Resend pour les inscriptions ouvertes. [Resend permet d’envoyer à des tiers après validation du domaine d’envoi](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain). L’offre [transactionnelle gratuite](https://resend.com/pricing?product=transactional) affiche 100 envois par jour et 3 000 par mois. Tous les e-mails Auth se partagent les plafonds. Une adresse invalide, un rebond, une suppression, un contrôle anti-abus ou un quota atteint peuvent toujours empêcher une livraison.

**Domaine d’envoi.** Le 21 décembre, création de `auth.clave.fr` dans le compte Resend du propriétaire en Irlande (`eu-west-1`). Envoi activé, réception et suivi des ouvertures et clics désactivés. TLS obligatoire, vérifié dans le tableau de bord. Un serveur destinataire incapable de négocier TLS ne recevra donc pas de code. Le connecteur indique 100 messages par jour et 3 000 par mois, aucun consommé au contrôle initial.

**Confidentialité.** [Resend précise](https://resend.com/security/gdpr) que la région concerne l’acheminement. Le contenu des messages, qui peut inclure un code encore valide, et les journaux sont stockés aux États-Unis pendant 30 jours sur l’offre gratuite. Limiter les accès au tableau de bord et aux intégrations, protéger les comptes administrateurs et documenter le traitement des données avant diffusion. Pour l’audit, relever uniquement les statuts et horaires utiles.

**DNS publiés après accord.** Les trois noms demandés par Resend étaient libres. La zone Cloudflare est passée de 13 à 17 entrées. Les résolveurs publics 1.1.1.1 et 8.8.8.8 ont renvoyé les quatre valeurs attendues, y compris la clé publique DKIM exacte. Les enregistrements de `cf-bounce.auth.clave.fr`, `cf-bounce._domainkey.auth.clave.fr` et la politique DMARC `p=reject` sur `_dmarc.auth.clave.fr` sont toujours présents. Aucun MX de réception modifié.

| Nom dans la zone `clave.fr` | Type | Valeur contrôlée |
| --- | --- | --- |
| `resend._domainkey.auth` | TXT | Clé publique DKIM du domaine Resend |
| `send.auth` | MX | `feedback-smtp.eu-west-1.amazonses.com`, priorité 10 |
| `send.auth` | TXT | `v=spf1 include:amazonses.com ~all` |
| `rsend.auth` | CNAME | `send.forge.rmta.net`, sans proxy |

**Domaine vérifié.** Le tableau de bord et le connecteur Resend confirment le statut `verified` du domaine et de chacune des quatre entrées. Le propriétaire a autorisé la bascule SMTP, avec une clé d’envoi limitée à ce sous-domaine. Cette autorisation exclut toute autre modification Auth.

| Paramètre | Avant bascule | Configuration après enregistrement |
| --- | --- | --- |
| SMTP personnalisé | Activé | Activé |
| Serveur | `smtp.mx.cloudflare.net` | `smtp.resend.com` |
| Port | 465, TLS implicite | 465, TLS implicite |
| Expéditeur | Clave, `noreply@auth.clave.fr` | Identique |
| Authentification | Identifiants Cloudflare non consultés | Identifiant public `resend`. Le propriétaire a saisi la clé lui-même dans Supabase. |
| Modèle, OTP et quotas Supabase | `{{ .Token }}`, 6 chiffres, 3 600 s, 60 s entre envois, 30 e-mails/h | Identiques |

1. Utiliser uniquement le sous-domaine d’envoi du compte gratuit du propriétaire. Vérifier les conditions de conservation du contenu des messages, limiter les accès au tableau de bord et désactiver le suivi des clics et des ouvertures.
2. Suivre le [guide DNS de Resend pour Cloudflare](https://resend.com/docs/guides/dns/cloudflare). Utiliser exclusivement les enregistrements d’envoi fournis pour ce domaine. Préserver les MX du domaine principal, les enregistrements Cloudflare de `cf-bounce` et la politique DMARC `p=reject`. Ne pas publier deux politiques SPF au même nom. Ne pas activer la réception de courrier.
3. Après validation DNS, contrôler la signature DKIM et l’alignement DMARC sur une boîte autorisée de test. Vérifier que le propriétaire peut rétablir les identifiants Cloudflare si nécessaire. Conserver l’ancienne intégration disponible jusqu’à validation de la nouvelle.
4. Après accord pour modifier le SMTP de Supabase, appliquer les seuls champs nécessaires selon la [procédure officielle](https://resend.com/docs/send-with-supabase-smtp). La bascule touche tous les e-mails Auth du projet. Si les premières vérifications échouent, suspendre l’ouverture et rétablir le SMTP précédent avec le propriétaire. Aucun secret dans le dépôt, les captures, la console ou la conversation.
5. Refaire le parcours avec deux adresses dédiées à l’essai, dont au moins une n’est pas dans la liste Cloudflare. Confirmer SPF, DKIM et DMARC chez le destinataire, le sujet français, la longueur, les délais de livraison, le remplacement du code et la session serveur. Une acceptation SMTP ne suffit pas à démontrer la réception.

### Limitation des abus

- **Essais privés.** Le hook [Before User Created](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook) est [disponible sur Free](https://supabase.com/docs/guides/auth/auth-hooks). Le préparer avec des invitations à durée limitée, dans un espace non exposé par l’API publique. Le serveur doit décider à partir de la destination réellement demandée et retourner un message générique. Vérifier le refus hors liste, les comptes existants et la procédure de désactivation avant toute activation. Un tel filtre limite volontairement les inscriptions pendant la phase privée.
- **Bêta ouverte.** Retirer ce filtre seulement lorsque les protections publiques sont prêtes. Conserver les [limites Auth](https://supabase.com/docs/guides/auth/rate-limits). Les demandes de création, de récupération et de renvoi partagent une catégorie à 30 par IP sur cinq minutes. La vérification a son propre seuil de 30. Selon la documentation, `/token` couvre aussi les connexions par mot de passe au sein du seuil de 150 par IP sur cinq minutes. Le libellé de la console est plus étroit. Ces seuils ne prouvent aucun verrouillage par compte ou par code. Le contrôle par tentatives de mot de passe via un hook dédié requiert une offre supérieure.
- **Suivi.** Mesurer les taux agrégés d’échec, de renvoi, de 429 et de rejet SMTP, sans corps de requête, mot de passe, adresse complète, OTP ni jeton. Alerter sur l’approche des plafonds. Éviter les essais automatiques de mot de passe et les renvois en boucle. Le décompte React reste une aide à la saisie.

### CAPTCHA

Les [deux fournisseurs pris en charge](https://supabase.com/docs/guides/auth/auth-captcha) sont Turnstile et hCaptcha. Privilégier Turnstile en mode géré, avec une interaction limitée aux cas nécessaires. hCaptcha constitue une alternative compatible avec Supabase mais impose lui aussi un widget distant, un jeton et une validation serveur. Il ne résout pas la contrainte d’origine du client natif.

La [CSP actuelle](../src-tauri/tauri.conf.json) refuse scripts externes et cadres distants. La WebView principale possède le pont Tauri vers le coffre. Ne pas y autoriser un script CAPTCHA tiers. Une [WebView](https://developers.cloudflare.com/turnstile/get-started/mobile-implementation/) nécessite JavaScript, stockage, cookies et accès au service. La compatibilité avec les trois moteurs de bureau reste à tester.

Proposition technique pour une recette isolée, sans activation actuelle.

1. Héberger une page HTTPS dédiée sans accès au coffre ni au pont IPC. Préférer le navigateur système et un retour local fortement corrélé à la demande. N’y transmettre ni adresse, ni mot de passe, ni jeton de session. Interdire les redirections libres, les journaux de corps et les jetons dans les URL.
2. Dans React, afficher l’état de vérification, une action d’annulation et une relance accessible au clavier. Vérifier le lecteur d’écran, les thèmes, la navigation de retour et les messages en français. Dans Rust, associer la preuve à une seule demande et la détruire après utilisation, abandon ou expiration.
3. Envoyer la preuve dans `gotrue_meta_security.captcha_token` à Supabase. Le secret du fournisseur reste sur le serveur. Le [routage Auth](https://github.com/supabase/auth/blob/v2.200.0/internal/api/api.go#L213-L250) couvre notamment inscription, renvoi, récupération et connexion par mot de passe. Le [renouvellement](https://github.com/supabase/auth/blob/v2.200.0/internal/api/middleware.go#L263-L280) est exempté. Ne pas valider deux fois le même jeton.
4. Tester succès, absence, expiration, réutilisation, plusieurs fenêtres, perte réseau et fournisseur indisponible. Turnstile prévoit [300 secondes et un seul usage](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/). Obtenir une preuve neuve à chaque tentative. En panne, laisser l’action Cloud échouer proprement et conserver le retour au coffre hors ligne. N’activer le réglage distant qu’après des essais sur tous les clients concernés.

## 7. Mots de passe compromis

Le panneau Email indique que la protection native est réservée à [Supabase Pro ou supérieur](https://supabase.com/docs/guides/auth/password-security). Elle complète la longueur minimale à la création et lors de l’écriture d’un nouveau mot de passe, y compris après récupération. Demander l’e-mail de récupération ne soumet pas encore le futur mot de passe. Une connexion existante peut générer un avertissement. La nouvelle logique sait le présenter sans rendre le message serveur.

Sur Free, encourager un mot de passe aléatoire et unique, proposer le minimum serveur de 12 avant élargissement et surveiller les échecs. Ces mesures n’assurent pas la détection des fuites. Aucune interrogation d’un service externe avec un mot de passe en clair, aucune API maison et aucun achat.

## 8. Sessions

Le jeton d’accès reste en mémoire Rust. Le trousseau natif n’est utilisé qu’après choix explicite. Le marqueur de reprise est suspendu pendant la rotation. La session ne redevient active qu’après une réponse valide pour la même identité. Une panne temporaire entraîne une nouvelle tentative de renouvellement après 60 secondes. Une réponse ambiguë ou un refus définitif peut imposer une reconnexion. La déconnexion supprime la reprise locale et vise la session courante. Une panne réseau laisse la révocation distante incertaine.

Conserver 3 600 secondes pour le JWT, la rotation active et 10 secondes de tolérance. D’après [Supabase](https://supabase.com/docs/guides/auth/sessions), le jeton de renouvellement n’a pas de durée fixe indépendante. Il est remplacé lors des échanges, avec des exceptions prévues pour les reprises. Un [JWT déjà émis peut rester valable jusqu’à son échéance](https://supabase.com/docs/guides/auth/signout). Les futures actions sensibles nécessitant une révocation immédiate devront vérifier la session côté serveur.

**Politique proposée si l’offre évolue.** Limite absolue de 30 jours et inactivité de 7 jours depuis le dernier renouvellement. Ce compromis préserve les relances quotidiennes, oblige à se reconnecter après une longue absence et borne la persistance même pour un appareil en ligne. L’inactivité ne mesure pas le clavier ou la souris. Une application ouverte qui renouvelle en arrière-plan reste active. L’application des limites intervient au renouvellement, avec un délai possible lié au JWT. Ces limites sont réservées à Pro ou supérieur et sont désactivées sur ce projet. Aucun raccourcissement local arbitraire.

## 9. URL et récupération

Le site vitrine ne contient aucun gestionnaire de retour Auth et Clave ne déclare pas de protocole de lien profond. Le serveur Vite écoute sur `127.0.0.1:1420`, tandis que le [repli Supabase](https://supabase.com/docs/guides/auth/redirect-urls) est `http://localhost:3000`. Aucun des deux ne constitue actuellement une destination de production. L’OTP d’inscription fonctionne sans retour par lien.

| Parcours | Architecture recommandée |
| --- | --- |
| Développement | Conserver le fonctionnement par code. Tester tout futur retour sur une origine de recette distincte ou en boucle locale, sans autoriser de joker général sur le projet existant. |
| Windows et Linux | Navigateur système, flux [PKCE](https://supabase.com/docs/guides/auth/sessions/pkce-flow), écoute temporaire exclusivement en boucle locale sur un port accepté par Supabase et un chemin dédié. Tester la collision de port, le second lancement et le refus d’une requête étrangère. |
| macOS | Même flux en boucle locale. Si un lien applicatif est ensuite retenu, prévoir son enregistrement au moment de la compilation et les droits du paquet signé. |
| Réinitialisation Cloud | Préférer un code de récupération Supabase de type `recovery` et un écran Cloud dédié. Réponse générique à la demande, vérification, nouvelle saisie validée, mise à jour serveur, puis déconnexion de la session de récupération. Ne jamais utiliser le kit ou le mot de passe maître. |
| OAuth futur | Distinguer le retour fournisseur vers Supabase du retour Supabase vers Clave. Vérifier la corrélation de la demande, échanger le code une seule fois dans Rust, expirer le vérificateur et refuser les retours inattendus. |

Suivre les recommandations [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) et [Tauri](https://v2.tauri.app/plugin/deep-linking/). Avant toute bascule de Site URL, déployer et contrôler une page dédiée sans suivi, par exemple `https://clave.fr/auth/retour` **à créer**. Y gérer explicitement les liens concernés ou les erreurs sans transmettre de secrets. Vérifier le domaine canonique, les journaux et les redirections. N’autoriser que les destinations exactes réellement disponibles. Aucun changement de Site URL ou de liste de redirections dans cette campagne.

## 10. Vérifications réelles des codes

**Supabase.** L’adresse de test initiale est confirmée. Avant le premier essai Resend, aucun des deux alias n’était inscrit. Après enregistrement par le propriétaire, relecture dans une nouvelle page du projet. SMTP personnalisé actif sur `smtp.resend.com:465`, utilisateur `resend`, nom et adresse d’expédition inchangés. Confirmation obligatoire, modèle `{{ .Token }}` sans lien de confirmation, 6 chiffres, 3 600 s, 30 e-mails/h et minimum de 6 caractères confirmés. Les limites affichées par IP sur cinq minutes restent à 30 pour les vérifications, 30 pour les inscriptions et connexions et 150 pour les renouvellements.

**Cloudflare.** Le premier audit détaille les deux courriels d’inscription livrés parmi les trois envois enregistrés. La restriction aux adresses vérifiées s’applique toujours au service d’envoi Cloudflare. Supabase n’utilise plus ce transport. Cloudflare continue d’héberger la zone DNS.

**Resend et Gmail.** Domaine validé le 21 décembre. Formulaire de création de clé préparé avec le droit d’envoi sur `auth.clave.fr` uniquement. Utilisation de la clé dédiée constatée après l’inscription. Les heures ci-dessous sont celles de Paris (UTC+1). Les adresses de test correspondent à des alias distincts de la même boîte Gmail, sans ajout à la liste de destinations Cloudflare.

- **Essai 1, renvoi.** Émissions Supabase à 18 h 37 min 43 s puis 18 h 38 min 45 s, soit un intervalle de 62,17 s. Le renvoi a obtenu HTTP 200. Les deux courriels sont livrés selon Resend et le testeur. Gmail indique zéro seconde pour chacun, à la précision de son affichage. SPF, DKIM et DMARC réussis sur les deux courriels. Les deux codes à six chiffres sont distincts. Aucune tentative d’envoi avant 60 s au serveur. Le blocage anticipé reste couvert par les tests locaux.
- **Essai 1, confirmation.** Le testeur a présenté le premier code intact après le renvoi. À 18 h 39 min 25 s, Supabase a renvoyé HTTP 403 `otp_expired`. Le compte était encore non confirmé, sans session. Le second code a ouvert une session et Clave a affiché « Compte Cloud connecté ». La base indique une confirmation à 18 h 40 min 06 s et une session.
- **Essai 1, usage unique.** Déconnexion à 18 h 40 min 46 s (HTTP 204). Pour retrouver le champ du code, nouvelle demande d’inscription à la même adresse à 18 h 41 min 02 s. Supabase a consigné `user_repeated_signup` sans modifier la date d’émission. Aucun autre courriel dans Resend. Le testeur a présenté une seule fois le code déjà consommé. À 18 h 41 min 38 s, HTTP 403 `otp_expired`, confirmation inchangée et aucune session. Cette tentative précède largement l’échéance d’une heure.
- **Essai 1, reconnexion.** Connexion par mot de passe à 18 h 47 min 23 s, HTTP 200 sur `/token`. Clave indique un compte connecté. Une session observée dans Supabase et aucun nouveau courriel dans Resend.
- **Essai 2, émission.** Supabase a accepté l’inscription (HTTP 200) et enregistré l’émission à 18 h 34 min 23 s. Resend a enregistré le message à 18 h 34 min 24 s et indique sa livraison. Le testeur confirme la réception. Gmail indique un délai d’une seconde, SPF, DKIM et DMARC réussis et la signature de `auth.clave.fr`. Contrôle de format sans afficher le code, six chiffres. Le compte est alors non confirmé et sans session.
- **Essai 2, expiration réelle.** Échéance calculée à 19 h 34 min 23 s et 469 ms. À 19 h 35, aucune confirmation, aucun renvoi et aucune session. À 19 h 43 min 12 s, la connexion par mot de passe a renvoyé HTTP 400 `email_not_confirmed`. Le testeur a présenté le code initial inutilisé. À 19 h 43 min 37 s et 988 ms, soit 4 154,52 s après l’émission, Supabase a renvoyé HTTP 403 `otp_expired` sur `/verify`. Même date d’émission avant et après l’essai, compte toujours non confirmé, aucune session. Le refus après une heure est vérifié. La seconde précise du basculement n’a été testée qu’en simulation.

Au dernier relevé, Resend a comptabilisé trois envois sur les 100 du jour et les 3 000 du mois. Les trois messages contenaient des codes distincts. Aucune session restante sur les deux comptes d’essai, tous deux conservés.

La [réponse générique à une inscription répétée](https://github.com/supabase/auth/blob/v2.200.0/internal/api/signup.go#L269-L285) protège la confidentialité de l’existence du compte. Clave indiquait à tort qu’un e-mail avait nécessairement été envoyé. L’écran donne désormais la même consigne conditionnelle pour les deux cas et propose de revenir à la connexion. Après un renvoi, il précise que seul le dernier code reçu doit être utilisé. Le correctif ne change ni les requêtes ni les réponses serveur.

| Épreuve | Preuve requise | Résultat actuel |
| --- | --- | --- |
| Remplacement | Après au moins 60 s, nouvelle émission puis refus du premier code avant validation du second | Vérifié sur Supabase et dans Clave |
| Usage unique | Après confirmation et déconnexion, nouvelle présentation du code consommé, refus et absence de nouvelle session | Vérifié sur Supabase et dans Clave |
| Expiration | Présenter le code d’un autre compte non confirmé sans renvoi après 3 600 s mesurées depuis `confirmation_sent_at`. Confirmer le refus et l’état inchangé. | Vérifié sur Supabase et dans Clave après 69 min 14,52 s |

Conserver uniquement le type d’essai, l’heure, le statut HTTP et l’état de confirmation. Un refus `otp_expired` isolé est ambigu. Le code correct doit être rattaché à l’action par le testeur, hors des journaux. Ne pas supprimer un compte existant pour le remettre en attente.

## 11. Résultats des tests locaux

| Exécution finale | Résultat |
| --- | --- |
| `pnpm test:unit` | 111 réussites, dont trois nouveaux tests de politique Cloud |
| `pnpm web:build` | Compilation réussie, deux fichiers JavaScript de plus de 500 ko après minification |
| `pnpm check --locked --offline -- --test-threads=4` | 224 réussites, dont 27 tests Cloud. Cinq essais ignorés par défaut. Avertissement de copie du cache incrémental. |
| `pnpm test:e2e --workers=3 --reporter=list` | 159 réussites sous Chromium, dont 26 scénarios Cloud, en 4,3 minutes |
| Windows, trois tests ignorés exécutés explicitement | 3 réussites. Trousseau, reprise entre processus WebView2 et isolation des commandes. Windows Hello et presse-papiers hors périmètre. |
| `python -B tests/test_tauri_static_app.py` | 9 réussites |

**506 contrôles réussis**, en ne comptant qu’une fois les essais ciblés. Avant correction, le test Rust de refus avant réseau et deux scénarios Playwright ont échoué. Les mêmes cas passent après correction. Le collage multiligne a fait l’objet d’un test complémentaire. Les contrôles de format Rust ciblés sont passés.

Après la bascule, le test de réutilisation couvre également le texte présenté lors d’une inscription répétée. Cette assertion a échoué avant correction et réussi ensuite. Les 111 tests JavaScript, la compilation de l’interface et les 159 tests Playwright ont été relancés. Les résultats Rust, Windows natif et Python proviennent de la phase de durcissement précédente. Aucun changement de code natif lors de la bascule.

L’interface est exercée avec un pont simulé. Le trousseau Windows et les processus natifs des trois essais supplémentaires sont réels, leurs identifiants sont fictifs et le transport Auth est simulé. Succès de la récupération du coffre local, de la conservation du secours après changement du mot de passe maître, de la déconnexion hors ligne et du retour au coffre après expiration Cloud simulée. La réception des OTP réels précédents et la lecture des tableaux de bord n’entrent pas dans ce total.

## 12. Limites restantes

Aucune clé SMTP consultée. La livraison sur Gmail ne garantit pas la réception chez tous les opérateurs. La réinitialisation Cloud et le CAPTCHA de bout en bout restent à valider. Aucun essai de saturation du service. Le cas d’un ancien compte faible a été vérifié avec une réponse synthétique. Le minimum serveur reste à 6. Les versions distribuées et les trousseaux macOS et Linux restent à qualifier.

## 13. Décision de diffusion

1. **Privé, Windows.** Poursuite possible avec des testeurs identifiés, sans vérification préalable des destinataires chez Cloudflare. Les inscriptions restent techniquement publiques. Surveiller les quotas. L’accès local hors ligne reste disponible.
2. **Bêta élargie.** Réexaminer le minimum serveur, valider une protection anti-abus et un parcours de récupération Cloud. Vérifier la livraison chez d’autres fournisseurs et dimensionner les quotas en tenant compte des renvois.
3. **Production publique.** Reporter jusqu’à validation de la récupération et des URL sur chaque plateforme, qualification des sessions prolongées et de la révocation, protection des inscriptions ouvertes et supervision des quotas, erreurs et rebonds. Prévoir un retour au transport précédent en cas d’incident. La synchronisation du coffre reste un chantier distinct.
