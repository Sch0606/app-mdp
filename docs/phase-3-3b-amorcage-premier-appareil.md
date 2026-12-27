# Clave Cloud 3.3B — Premier ordinateur administrateur

**État du 26 décembre 2026. Implémentation testée localement. Inscription de recette à différer.** L’[audit du déploiement suspendu](phase-3-3b-deploiement-supabase.md) précise les objets réellement installés. Sans le déclencheur d’origine, un nouvel utilisateur ne pourrait pas être associé rétroactivement par le client.

## Inscription et confiance

1. Après validation locale de l’adresse et du mot de passe Cloud, le [transport Rust](../src-tauri/src/cloud/transport.rs) demande la préparation de l’identité v1. Le verrou de fichier, le marqueur public signé et la relecture du trousseau permettent de reprendre la même installation. Une identité marquée dont les secrets ont disparu bloque l’inscription. Aucun repli en clair. Le témoin local d’inscription dans le stockage natif sert uniquement à distinguer une tentative de création d’une connexion ordinaire.
2. Le [module d’amorçage](../src-tauri/src/cloud/devices/bootstrap.rs) calcule l’empreinte SHA-256 du domaine `signup` de la suite v1 et de la structure publique ordonnée. Elle lie l’identifiant aléatoire sur 16 octets, la clé de signature P-256 et la clé d’encapsulation ML-KEM-768. Seule cette empreinte hexadécimale complète le corps normal d’inscription dans `data.clave_device_v1`.
3. Le déclencheur AFTER INSERT prévu sur `auth.users` capture la première empreinte valide dans `clave_internal.device_origins` et crée un identifiant de coffre logique. La clé primaire est le propriétaire. Une modification ultérieure des métadonnées n’a aucun effet. Une inscription sans empreinte valide reste sans origine et le premier appel ultérieur ne peut pas la compléter. L’immutabilité s’entend pour les clients et les rôles du registre, sous contrôle de l’administrateur de base. Voir la [gestion des utilisateurs Supabase](https://supabase.com/docs/guides/auth/managing-user-data).
4. L’utilisateur confirme son adresse par le code e-mail puis configure le TOTP existant. Cette configuration requiert déjà le mot de passe Cloud. Le compte Auth connecté et le registre activé sont deux états distincts. Aucune session temporaire de récupération n’est utilisée pour signer la création.
5. Le serveur prévu vérifie le jeton via Auth, le compte non anonyme, l’adresse confirmée, le facteur TOTP vérifié, l’émetteur, l’audience, l’expiration, les méthodes mot de passe et TOTP et la session AAL2 en base. Il délivre un défi valable 60 secondes uniquement pour l’empreinte enregistrée. Un nouveau défi remplace celui de la même session.
6. Le client crée la première entrée Create de rôle Admin, séquence et génération 1, parent nul. Il génère un secret de synchronisation de 256 bits et une unique enveloppe pour lui-même avec ML-KEM-768, HKDF-SHA-256 et AES-256-GCM. Il vérifie son ouverture, conserve localement la proposition chiffrée et signe séparément l’entrée puis la requête liée à la session, à l’opération, au projet, au compte, au coffre et au défi. Le jeton, les clés privées et le secret en clair ne font pas partie du journal.
7. La [passerelle](../supabase/functions/clave-gateway/protocol.js) vérifie les deux signatures, l’identité et le lot. La fonction SQL prévue prend un verrou transactionnel par compte, vérifie l’origine immuable, consomme le défi, recontrôle la session et inscrit ensemble tête, administrateur, entrée signée et enveloppe. L’original du coffre ne participe pas à cette transaction.

## Interruptions et cycle de vie

Un échec avant validation annule les écritures. Après validation avec réponse perdue, un nouveau défi lié à la même identité permet de confirmer la même entrée sans réattribuer le rôle. Une proposition différente et un appareil révoqué sont refusés. La tête locale n’est épinglée qu’après concordance avec l’accusé. Le travailleur sérialisé retente les erreurs de transport identifiées comme transitoires après environ une minute. Un refus définitif appelle une nouvelle connexion. La perte du journal local en attente ou des clés n’est pas assimilée à une simple coupure.

Les appareils suivants devront utiliser Request puis Grant ou Refuse. Seul un appareil autorisé avec une preuve fraîche peut obtenir le lot chiffré. Plusieurs administrateurs sont possibles. Un administrateur ne peut pas se révoquer lui-même, ce qui empêche le dernier de se retirer par cette transition. Perdre le dernier administrateur peut bloquer tout nouvel enrôlement. La récupération du compte ne récupère pas le secret de synchronisation. Aucun changement au kit de secours de 160 bits.

## Essais et recette différée

Les [tests Rust](../src-tauri/src/cloud/devices/tests/bootstrap_flow.rs) couvrent le redémarrage, la disparition des clés, une connexion sans inscription, un accusé perdu et une fausse tête. Le [banc SQL](../tests/sql/bootstrap.mjs) réutilise deux identités synthétiques signées. Il teste métadonnées modifiées, autre signataire, autre compte, AAL1, défi périmé, rejeu, erreur à la dernière insertion, reprise et cascade. Deux connexions PostgreSQL concurrentes ont produit une seule création. Les sessions Auth et les valeurs aléatoires de défi sont simulées dans ce banc. Aucun compte réel validé.

**Uniquement après déploiement vérifié de la passerelle et du déclencheur** contrôler Authentication → Users. Le décompte est actuellement nul. S’il existe un ancien utilisateur, distinguer son identité et ses dépendances avant toute suppression manuelle. Ne pas supprimer un utilisateur apparu entre-temps. Dans Clave, choisir « Se déconnecter sur cet appareil », quitter complètement, puis relancer avec `pnpm tauri dev`. Sur l’ordinateur à désigner, choisir « Créer un compte Cloud », confirmer le code e-mail, puis « Sécurité du compte » et « Associer un appareil ». Valider le TOTP sous « Activer l’appareil ». L’amorçage suit automatiquement. Aucun autre appairage.

Cette lecture, limitée à l’entrée initiale, est utilisable avec les tables déjà créées. Une ligne Admin actif pour le compte attendu est exigée juste après l’inscription. Zéro ligne signifie qu’aucune racine n’est constatée. Vérifier alors le déploiement, la confirmation, le TOTP, la connexion et la reprise sur le poste initial. Ne pas créer manuellement de ligne Admin.

```sql
select d.owner_id as compte, d.device_id as appareil, d.device_role as role,
       case when d.revoked_at is not null then 'révoqué'
            when d.authorized_at is not null then 'actif' else 'en attente' end as etat,
       d.registered_at as date_enregistrement
from clave_internal.device_entries e
join clave_internal.devices d
  on d.owner_id = e.owner_id and d.vault_id = e.vault_id and d.device_id = e.actor
where e.seq = 1 and e.action = 'Create';
```
