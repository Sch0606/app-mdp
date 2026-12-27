# Récupération du mot de passe Clave Cloud

**Audit du 21 décembre 2026 · Proposition soumise à décision**

## Décision proposée

Réserver le kit de secours au coffre local. Pour un compte Cloud déjà protégé, demander successivement le code e-mail de Supabase acheminé par Resend, un code temporaire généré par une application d’authentification préalablement associée au compte, puis le nouveau mot de passe Cloud.

Le service de récupération ne doit jamais demander de PDF, de code du coffre, de mot de passe maître ni de valeur dérivée de ces secrets. La récupération Cloud doit fonctionner depuis une installation vierge, coffre fermé ou absent. Le coffre doit rester utilisable hors ligne, même si le compte Cloud est inaccessible.

## Ce que prouve le kit existant

| Constat dans le code | Conséquence |
| --- | --- |
| [Création du coffre](../src-tauri/src/store.rs#L521) et [génération du code](../src-tauri/src/store.rs#L1802) | Le générateur système fournit 20 octets aléatoires, soit 160 bits, encodés en 32 caractères Base32. Les huit groupes et les deux lignes du [PDF initial](../src/lib/emergencyKit.js) représentent un seul secret. |
| [Enveloppe de récupération](../src-tauri/src/store.rs#L1760) et [lecture de la clé](../src-tauri/src/store/rotation.rs#L213) | Sur le format courant, Argon2id dérive une clé à partir du code normalisé et d’un sel local. Cette clé permet de retrouver la clé de données du coffre via une enveloppe authentifiée. La vérification dépend des données locales correspondantes. |
| [Remplacement du kit](../src-tauri/src/store/rotation/kit.rs) | Le numéro imprimé dérive des dix premiers octets d’une empreinte du code. C’est une référence visible, impropre à l’authentification. L’activation exige le document exact préparé pour cette rotation et une vérification locale. |
| [Récupération locale](../src-tauri/src/store/rotation.rs#L323) et [commande Tauri](../src-tauri/src/lib.rs#L768) | La récupération renouvelle la clé de données, change le mot de passe maître et prépare l’ouverture du coffre. Ce chemin a des effets incompatibles avec une simple vérification d’identité Cloud. |
| [Authentification Cloud](../src-tauri/src/cloud/mod.rs#L370) et [transport](../src-tauri/src/cloud/transport.rs#L89) | La confirmation utilise le type `signup`. Le client installe la session lorsqu’une réponse valide est reçue. Le transport actuel n’implémente pas le parcours de récupération Cloud. |

Un utilisateur peut créer son compte avant son coffre, posséder plusieurs coffres ou remplacer son kit hors ligne. Un autre coffre peut donc avoir un kit parfaitement valide sans lien avec le compte demandé. Même une vérification locale correcte ne permet pas à Supabase de savoir quel kit correspond à ce compte. Enregistrer une empreinte statique ou transmettre le résultat d’un contrôle local ne résoudrait pas cette absence de preuve. Une association préalable, sa révocation et ses mises à jour lors de chaque remplacement deviendraient nécessaires. Cela couplerait les mécanismes que Clave doit garder indépendants.

## Contrôles sur le projet existant

Relecture du tableau de bord et de métadonnées agrégées. Aucun secret, fichier de coffre ou PDF personnel consulté. Aucune modification distante.

- Quatre comptes, dont trois confirmés. Aucun compte avec un facteur vérifié. Le projet autorise déjà les applications TOTP et affiche un maximum de dix facteurs par utilisateur. La limitation à quinze minutes des sessions de premier niveau en attente du second facteur est activée.
- Le modèle de récupération contient `{{ .ConfirmationURL }}` et ne contient pas `{{ .Token }}`. Le modèle d’inscription à six chiffres reste distinct. La [validation antérieure de Resend](durcissement-auth-cloud.md#10-vérifications-réelles-des-codes) portait sur l’inscription.
- Les métadonnées de `clave_vaults` indiquent un propriétaire, une révision et un contenu chiffré. Aucune association au kit dans le schéma applicatif observé. Les deux politiques de lecture Clave contrôlent le propriétaire et le statut non anonyme, sans exigence de niveau `aal2`. La synchronisation reste désactivée. Aucune lecture des contenus.
- Le [serveur Auth v2.200.0 observé pendant l’audit](https://github.com/supabase/auth/blob/v2.200.0/internal/api/verify.go#L230-L272) peut émettre une session dès la confirmation du code de récupération. Le [contrôle de modification du mot de passe](https://github.com/supabase/auth/blob/v2.200.0/internal/api/user.go#L98-L102) exige une session de niveau `aal2` pour un utilisateur protégé par la MFA. Une vérification ajoutée seulement dans React ou Rust laisserait le service Auth sans preuve obligatoire du kit.

## Parcours proposé et garanties à vérifier

1. **Avant toute perte de mot de passe.** Associer un premier facteur TOTP dans une session de confiance, avec confirmation récente du mot de passe Cloud. Demander la validation effective du facteur. Proposer un second appareil indépendant comme solution de secours. Éviter de conserver l’unique facteur dans le coffre à récupérer. Ne jamais associer le premier facteur sur la seule foi d’un e-mail de récupération.
2. **Demande.** Depuis « Mot de passe Cloud oublié ? », envoyer l’adresse à Supabase Auth pour une récupération. Même message pour les adresses inconnues ou connues. Limiter les demandes, conserver le délai de renvoi et utiliser le modèle de récupération en français. Aucun mot de passe, lien sensible ou code dans les journaux.
3. **Code e-mail.** Saisir six chiffres, zéros initiaux compris. Rust soumet le code à Supabase avec le type `recovery`. Isoler la session obtenue en mémoire Rust, sans activer la session normale, la persistance, le renouvellement automatique ou l’accès aux données. Annuler et tenter de révoquer cette session sur abandon ou expiration. L’isolation locale complète les contrôles du serveur.
4. **Second facteur.** Utiliser exclusivement un facteur déjà vérifié du même utilisateur. Faire vérifier le défi TOTP par Supabase et vérifier l’identité et le niveau `aal2` de la session résultante. Refuser toute incohérence d’identité, absence de facteur, preuve périmée ou erreur réseau. Aucun retour automatique à la récupération par e-mail seul.
5. **Nouveau mot de passe Cloud.** Appliquer la politique du client à la nouvelle saisie, de 12 points de code Unicode à 72 octets UTF-8, sans troncature. Supabase doit accepter la mise à jour. Demander la révocation des sessions Cloud, supprimer la reprise locale correspondante et exiger une nouvelle connexion. Distinguer une mise à jour réussie d’une révocation incertaine en cas de panne. Un [jeton d’accès déjà émis](https://supabase.com/docs/guides/auth/signout) peut rester utilisable jusqu’à son expiration. Pour les opérations sensibles, vérifier aussi la validité de la session côté serveur.

**Limite de portée.** Le niveau `aal2` atteste une authentification renforcée. Il ne prouve pas à lui seul qu’un code de récupération e-mail vient d’être validé pour cette opération précise. La proposition protège le parcours « mot de passe oublié » des comptes déjà équipés. Une exigence d’ordre et de fraîcheur pour toute modification de mot de passe, y compris depuis une session déjà authentifiée, demanderait des contrôles serveur supplémentaires. Aucune garantie de cette nature n’est revendiquée.

## Conditions de déploiement

| Sujet | État actuel | Décision nécessaire et effet |
| --- | --- | --- |
| Kit et coffre | Secours local unique | Conserver intégralement le code, le PDF, AES-256-GCM, Argon2id et les formats. Aucun changement demandé. |
| MFA | TOTP disponible, aucun facteur vérifié | Préparer connexion, reprise, ajout et retrait des facteurs avant toute inscription réelle. L’activation individuelle modifie aussi les connexions normales. Prévoir une transition pour les anciens clients et la perte d’appareil. |
| Comptes sans facteur | Tous les comptes au moment de l’audit | L’e-mail seul peut encore suffire au serveur. Bloquer uniquement un écran dans Clave ne garantit rien hors de ce client. Avant ouverture générale, démontrer une protection côté serveur dès l’inscription et pour les comptes existants, y compris lors de l’ajout ou du retrait du dernier facteur. À défaut, limiter la qualification aux comptes déjà protégés. |
| Modèle de récupération | Lien `{{ .ConfirmationURL }}` | Après accord séparé, remplacer le lien de ce seul modèle par `{{ .Token }}`. Le changement concernerait tous les clients du projet et supprimerait leur lien de récupération actuel. Ne pas modifier le modèle d’inscription, la durée de 3 600 s ni les quotas. |
| Politiques d’accès | Propriété sans exigence MFA | Avant toute donnée distante, vérifier que les politiques refusent les sessions insuffisantes en plus des autres restrictions. Toute modification réelle nécessiterait un accord et une analyse de compatibilité. |
| Minimum serveur | 6 caractères, maintenu sur décision du propriétaire | Conserver ce réglage à ce stade. Le minimum de 12 imposé par Clave ne garantit pas la même règle pour les autres clients. |

En cas de perte de tous les facteurs, aucune réinitialisation automatique par e-mail seul ou par le kit local. Sans solution de secours indépendante préenregistrée, le compte Cloud pourrait rester inaccessible. Le coffre local conserve son propre parcours de secours.

## Preuves et essais

| Vérification réalisée | Résultat et périmètre |
| --- | --- |
| Tests Rust ciblés hors ligne | 41 réussites, 0 échec, 1 essai Windows ignoré. Coffres synthétiques, incompatibilité de deux coffres, code incomplet ou incorrect, récupération sur profil vierge avec données correspondantes, remplacement et interruption de kit, séparation des commandes et reprise Cloud simulée. |
| Tests JavaScript ciblés | 10 réussites sur les suites du PDF et des étiquettes, ainsi que de la politique du mot de passe Cloud. Données fictives. |
| Supabase réel | Lecture des réglages, du modèle et de métadonnées. Aucun envoi de récupération, aucun enrôlement et aucune réinitialisation de compte. |

Après accord, tester d’abord en local les deux ordres de saisie, les mélanges de comptes, les refus et expirations de chaque code, les abandons, les pannes et l’absence de persistance. Vérifier la connexion normale et la reprise avec MFA, le maintien de l’accès hors ligne et l’intégrité du coffre. Ensuite, sur un compte dédié et après accord pour la configuration distante, prouver le refus du changement de mot de passe avec la seule session e-mail, puis son succès avec le facteur associé, la révocation et la reconnexion. Vérifier également l’absence de régression pour une inscription classique.

Références complémentaires avec les [modèles de courriel Supabase](https://supabase.com/docs/guides/auth/auth-email-templates), la [gestion des facteurs et les règles d’accès](https://supabase.com/docs/guides/auth/auth-mfa) et les [contrôles d’ajout de facteur](https://github.com/supabase/auth/blob/v2.200.0/internal/api/mfa.go#L100-L123).
