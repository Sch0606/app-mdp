# Clave Cloud — Campagne de confirmation à six chiffres

**20 décembre 2026 · Windows · Parcours de test local**

La [campagne du 21 décembre](validation-cloud-auth-2026-12-21.md) complète ces simulations avec les courriels réellement reçus, la confirmation Supabase, la reprise de session Windows et les restrictions de Cloudflare Free. Les [essais réels après passage à Resend](durcissement-auth-cloud.md#10-vérifications-réelles-des-codes) documentent la livraison hors liste Cloudflare, le renvoi, l’usage unique et l’expiration après une heure.

**Bilan.** Les treize scénarios ont réussi dans le périmètre local. Le bouton de renvoi perdait son délai en quittant l’écran ou le partageait entre deux comptes. Ces deux cas sont corrigés et couverts par des tests de régression. L’envoi et les règles réelles du service restent à valider avant une ouverture publique.

Aucun courriel envoyé, aucun compte distant créé, aucune modification de Supabase ou de Cloudflare. Toutes les adresses utilisées pour les inscriptions appartiennent au domaine fictif `.invalid`. Aucun mot de passe personnel, jeton SMTP ou identifiant réel de session n’a été utilisé. Le code de récupération, le chiffrement et les formats du coffre sont inchangés. La synchronisation reste désactivée.

## Ce qui a réellement été exécuté

- **React et Chromium.** La [suite Playwright](../tests/e2e/cloud.spec.js) exécute l’interface compilée. Le pont Tauri simule des comptes par adresse, la consommation et le remplacement des codes, les refus et les coupures réseau. Les requêtes web de ces scénarios sont limitées à l’hôte local. L’horloge est pilotée pour contrôler les délais sans attendre une heure.
- **Rust.** Les [tests du module Cloud](../src-tauri/src/cloud/tests.rs) utilisent la logique de production de validation, de gestion des sessions et de reprise. Le transport renvoie des réponses synthétiques. Des tests distincts du [traitement des réponses HTTP](../src-tauri/src/cloud/transport.rs) vérifient la traduction des codes d’erreur. Le trousseau est simulé pour provoquer des pannes de lecture, d’écriture ou de suppression.
- **Windows natif.** Le [test de redémarrage](../src-tauri/src/cloud/tests/windows_otp.rs) lance deux processus Tauri successifs avec WebView2 et un profil temporaire. Une page locale appelle les commandes réelles de Clave. Le gestionnaire d’identifiants Windows conserve une entrée synthétique isolée entre les deux processus. Le premier mémorise la session après confirmation. Le second la renouvelle, se déconnecte, reçoit un refus de réutilisation, puis se reconnecte avec le mot de passe fictif. Le test vérifie la disparition des marqueurs et nettoie l’entrée temporaire. L’instance personnelle de Clave reste indépendante de cet essai.

Le contrôle natif utilise un programme de test qui intègre les commandes Cloud du projet. Il ne valide ni le programme d’installation ni un redémarrage complet du poste. La partie React et les commandes natives sont exercées séparément. La génération des codes, leur durée, les refus, la validité des jetons et la révocation distante sont simulés dans tous les cas.

## Résultats des treize scénarios

| N° | Scénario | Résultat observé |
| --- | --- | --- |
| 1 | Création du compte fictif | L’inscription affiche la confirmation. Pas de session avant validation. Une réponse d’inscription qui ouvre directement une session est refusée par Rust. |
| 2 | Format | Seuls six chiffres ASCII parviennent à la vérification. React normalise deux groupes de trois séparés par un espace. Aucun code trop long n’est tronqué. |
| 3 | Zéros initiaux | Les chaînes de test commençant par plusieurs zéros et celle composée de six zéros sont acceptées sans conversion en nombre. Le corps envoyé au transport local est contrôlé. |
| 4 | Saisie incomplète ou incorrecte | Champ vide, cinq chiffres, sept chiffres ou plus, lettres et chiffres non ASCII refusés avant le transport. Six chiffres erronés donnent un message générique, effacent la saisie et laissent le coffre fermé. |
| 5 | Expiration | Le simulateur accepte le code à 3 599,999 s et le refuse à 3 600 s. Un nouveau code permet ensuite la confirmation. |
| 6 | Usage unique | Après confirmation et déconnexion, le simulateur rejette le code consommé. Les réponses de refus ne créent aucune session. |
| 7 | Remplacement | Deux renvois successifs produisent chacun un nouveau code de test. Chaque ancien code est refusé. Un code associé à une autre adresse échoue également. |
| 8 | Limitation | Dans le modèle local de 30 vérifications par fenêtre de cinq minutes, la 31ᵉ est refusée même avec le bon code. Aucun nouvel essai automatique. Une action manuelle réussit après cinq minutes. Rust traite les réponses 429 de l’inscription, du renvoi et de la vérification. |
| 9 | Délai de renvoi | Après inscription, puis après renvoi, le bouton reste désactivé à 59,999 s et devient utilisable à 60 s. Une sortie et un retour à mi-parcours conservent le temps restant. Deux adresses ont des échéances distinctes. |
| 10 | Réseau | Coupures simulées avant inscription, renvoi, vérification, connexion, renouvellement et déconnexion. Les erreurs ne créent pas de session, ne déclenchent pas de renvoi automatique et n’empêchent pas l’accès local. Les réponses 408 et 5xx sont traitées comme indisponibles pour les demandes OTP. |
| 11 | Persistance et renouvellement | La mémorisation nécessite une action explicite. La rotation remplace les jetons. Aucun jeton d’accès dans l’enregistrement persistant. Une identité substituée, une réponse incomplète ou un compte anonyme ne donnent pas accès à la session. |
| 12 | Déconnexion et reconnexion | Après déconnexion le mot de passe Cloud fictif permet une nouvelle connexion. Hors ligne, la déconnexion locale ne prétend pas avoir révoqué la session distante. Le coffre reste indépendant. |
| 13 | Redémarrage | Reprise après validation de la session mémorisée dans un second processus Windows. Sans mémorisation, une nouvelle instance du module Rust démarre déconnectée. Les cas de trousseau verrouillé, de rotation interrompue et de reprise hors ligne sont simulés séparément. |

## Anomalies et corrections

1. **Délai perdu en quittant l’écran.** Trente secondes après l’inscription, un retour au coffre suivi d’une connexion au même compte non confirmé rendait le bouton actif trop tôt.
2. **Délai partagé entre comptes.** Après avoir demandé un deuxième code pour une autre adresse, le premier compte affichait encore 30 secondes d’attente alors que sa propre minute était écoulée.

Les deux tests ont échoué avant correction, puis réussi. [CloudAccount.jsx](../src/components/cloud/CloudAccount.jsx) consulte désormais une [échéance en mémoire par adresse](../src/lib/cloudResend.js), sans stocker le code. L’entrée est supprimée par minuterie après une minute. Les différences de casse et les espaces extérieurs ne réinitialisent pas ce délai. Les [tests unitaires](../tests/unit/cloudResend.test.js) vérifient également qu’une ancienne minuterie n’annule pas une échéance plus récente.

Le décompte est une aide à la saisie. Il ne survit pas à la fermeture de l’application et ne constitue pas un contrôle de sécurité côté serveur. Les refus simulés ne prouvent ni le débit exact autorisé en production ni un plafond par code.

## Bilan des exécutions

Les totaux des suites incluent les tests Cloud. Les contrôles natifs sont comptés séparément des tests ignorés par défaut.

| Commande ou contrôle | Résultat final |
| --- | --- |
| `pnpm test:unit` | 108 réussites, dont les 2 tests du délai de renvoi |
| `pnpm web:build` | Compilation réussie. Vite signale deux fichiers JavaScript de plus de 500 ko après minification. |
| `pnpm test:e2e --workers=3 --reporter=list` | 154 réussites, dont 21 scénarios Cloud sous Chromium |
| `pnpm check --locked --offline -- --test-threads=4` | 219 réussites, dont 22 tests Cloud, et 5 tests natifs ignorés par défaut |
| Tests natifs lancés séparément | 3 réussites sur 3. Écriture, rotation et suppression dans le trousseau, redémarrage après OTP, isolation des commandes entre les fenêtres Tauri. Les deux autres tests ignorés concernent Windows Hello et le presse-papiers, hors périmètre. |
| `python -B tests/test_tauri_static_app.py` | 9 contrôles statiques réussis |

Le premier lancement Playwright ciblé s’est bloqué à l’arrêt du serveur local. Les deux anomalies ont été reproduites séparément, puis la suite complète s’est terminée normalement après correction. Le premier essai Windows en environnement isolé a échoué à l’étape de mémorisation. Avec accès au trousseau Windows dans le profil temporaire de test, les deux processus ont terminé avec succès. Aucun droit du système n’a été modifié.

### Reproduire les essais ciblés

Le test de redémarrage nécessite Windows, WebView2 et un trousseau accessible. Le serveur de la page de test écoute seulement sur l’interface de boucle locale. Le transport Auth est remplacé par un simulateur compilé uniquement pour les tests. Les commandes suivantes ne nécessitent ni domaine, ni SMTP, ni clé d’administration.

```powershell
pnpm test:e2e tests/e2e/cloud.spec.js
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib -- cloud::tests:: cloud::transport::tests::
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib -- cloud::tests::windows_otp::restart_after_confirmation cloud::storage::tests::native_round_trip --exact --ignored --test-threads=1
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib -- native_validation::windows_ipc --exact --ignored --test-threads=1
```

## Validation ultérieure avec le domaine et Cloudflare Email Sending

Ces essais restent à effectuer après configuration et autorisation. La [configuration Supabase de référence](configuration-supabase.md#confirmation-e-mail-à-six-chiffres) mentionne le modèle par lien et la longueur de huit chiffres constatés lors de l’audit précédent. Aucun paramètre distant n’a été relu ni modifié pendant cette campagne.

1. Valider le domaine, la réception SMTP, SPF, DKIM et DMARC sur une boîte de test autorisée. Vérifier également l’absence de code dans les journaux et les aperçus conservés.
2. Contrôler que Supabase génère réellement six chiffres, que le modèle de confirmation les restitue sans lien et que la durée enregistrée reste de 3 600 secondes.
3. Vérifier le refus d’un code erroné, remplacé, déjà consommé ou expiré, puis le succès du dernier code valide. Vérifier les délais de renvoi et les limites effectives dans un cadre contrôlé, sans rafale sur le projet.
4. Confirmer la reprise, la rotation et la révocation d’une session réelle de test sur la version distribuée. Vérifier la déconnexion hors ligne et le maintien du verrouillage local. Contrôler séparément les autres systèmes d’exploitation pris en charge.

**État de préparation.** Le client est prêt pour les essais d’intégration. Les résultats locaux ne permettent pas de conclure à la livraison des messages, à l’application des quotas distants ou à la disponibilité du parcours pour le public.
