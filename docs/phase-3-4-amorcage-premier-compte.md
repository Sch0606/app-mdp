# Clave Cloud 3.4 — Premier compte et premier ordinateur

**Prêt pour la première inscription manuelle depuis ce poste.** Le 26 décembre 2026, la migration `20261226195830_clave_gateway_atomic` est déjà appliquée sur `bpedafhgfqaqunldmoxi`. La passerelle `clave-gateway` est active en version 1 avec vérification JWT. Le [bilan des essais 3.4](phase-3-4-validation-desktop.md) distingue les contrôles hébergés du parcours local avec Auth simulé. Aucun compte réel n’a été créé. Seule l’inscription par l’utilisateur permettra de confirmer l’attribution effective sur Supabase.

Cette procédure prend effet lorsque l’utilisateur décide de créer son compte depuis Clave. Seul l’`INSERT` initial dans Auth peut figer l’origine de l’ordinateur. Une connexion ultérieure ou une modification du profil ne répare pas une origine absente.

## 1. Conditions avant inscription

1. Recontrôler le projet `app-mdpClave`, la migration déjà enregistrée et le statut de la fonction dans le [rapport de déploiement](phase-3-3c-deploiement-edge-gateway.md). Ne rejouer aucune migration. En cas de changement, répéter la [sonde hébergée](phase-3-3c-tests-gateway-hebergee.md) avec la clé publiable dans `apikey` et sans JWT utilisateur. Attendre 204. Un 401 anonyme ne démontre pas la connexion SQL.
2. Refaire le [contrôle des résidus](phase-3-3c-nettoyage-compte-test.md) avec les trois nouvelles tables désormais présentes. Sur le projet de recette encore vide, les compteurs ci-dessous doivent tous être nuls. Si un compte ou des lignes sont apparus, identifier le changement avant de poursuivre. Ne rien supprimer.
3. La lecture des réglages Auth confirme l’inscription par e-mail, la confirmation obligatoire, l’OTP à six chiffres, SMTP personnalisé, l’enrôlement TOTP et sa vérification. Le corps du [modèle de confirmation](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/templates/confirm-sign-up) contient `{{ .Token }}`. Aucun e-mail n’a été déclenché par ces contrôles.

Les deux requêtes suivantes ont été exécutées sur Supabase après la recette HTTP. La première a renvoyé une ligne avec un déclencheur actif `O`, `AFTER INSERT`, `FOR EACH ROW`, sur la fonction `clave_internal.capture_device_origin()`. La seconde a donné onze compteurs nuls. Recontrôler ces résultats avant la création.

```sql
select t.tgenabled, pg_get_triggerdef(t.oid) as definition
from pg_trigger t
where t.tgrelid = 'auth.users'::regclass
  and t.tgname = 'clave_device_origin' and not t.tgisinternal
  and t.tgfoid = 'clave_internal.capture_device_origin()'::regprocedure;

select (select count(*) from auth.users) as comptes,
       (select count(*) from auth.sessions) as sessions,
       (select count(*) from public.clave_vaults) as coffres,
       (select count(*) from clave_internal.device_origins) as origines,
       (select count(*) from clave_internal.device_heads) as tetes,
       (select count(*) from clave_internal.devices) as appareils,
       (select count(*) from clave_internal.device_entries) as entrees,
       (select count(*) from clave_internal.device_requests) as demandes,
       (select count(*) from clave_internal.device_envelopes) as enveloppes,
       (select count(*) from clave_internal.origin_challenges) as defis_origine,
       (select count(*) from clave_internal.device_challenges) as defis_registre;
```

## 2. Inscription manuelle sur l’ordinateur choisi

1. Utiliser le profil Clave habituel du poste à désigner, avec son stockage natif disponible. Si une ancienne session est affichée, utiliser « Se déconnecter sur cet appareil », puis quitter complètement Clave. Ne pas réutiliser de jeton, recopier un profil ou effacer une identité. En développement, relancer avec `pnpm tauri dev`.
2. Dans Clave, choisir « Créer un compte Cloud ». Saisir l’adresse et le mot de passe Cloud. Le [client Rust](../src-tauri/src/cloud/transport.rs) prépare ou recharge l’identité locale **avant** l’inscription. La valeur transmise dans `data.clave_device_v1` est une empreinte de l’identifiant aléatoire et des deux clés publiques P-256 et ML-KEM-768. Les clés privées restent dans le stockage natif.
3. Confirmer l’adresse avec le dernier OTP e-mail à six chiffres. Sur le projet encore réservé à cet essai, contrôler dans la requête de compteurs qu’il existe exactement un compte et une origine. Si l’origine manque, arrêter la recette. Ne pas tenter d’en créer une à la main.
4. Ouvrir « Sécurité du compte » puis « Associer un appareil ». Suivre le parcours TOTP existant, confirmer le mot de passe Cloud et valider le TOTP via « Activer l’appareil ». Cette étape concerne le facteur d’authentification. Aucun appairage supplémentaire de l’ordinateur n’est prévu.
5. Laisser Clave ouvert sur ce poste. La session AAL2 obtenue par mot de passe et TOTP déclenche automatiquement l’[amorçage](../src-tauri/src/cloud/devices/bootstrap.rs). En développement, attendre dans le terminal « Clave Cloud — Première entrée administrateur confirmée et conservée. » Ce message apparaît uniquement après comparaison et relecture de la tête dans le trousseau. Il ne se répète pas à chaque connexion. L’état « connecté » de l’application indique seulement le succès d’Auth. Ne copier aucun jeton, code ou secret.

Le défi initial est valable 60 secondes. La proposition `Create` porte une entrée et un transport signés. Le poste crée le secret de synchronisation de 256 bits et vérifie sa propre enveloppe ML-KEM-768, HKDF-SHA-256 et AES-256-GCM. La passerelle recalcule l’empreinte, vérifie les signatures ECDSA P-256/SHA-256 et fait contrôler la correspondance avec l’origine sous verrou. Le rôle initial est `Admin`. Le serveur ne reçoit aucune clé de déchiffrement du coffre.

## 3. Contrôle du premier administrateur

Dans l’[éditeur SQL du projet](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/sql/new), exécuter [verifier_premier_administrateur.sql](../supabase/operations/verifier_premier_administrateur.sql). Ce fichier contient une seule requête de lecture. Elle recalcule l’engagement `signup` à partir de l’identifiant et des deux clés publiques enregistrées, le compare à l’origine et à l’identité de l’entrée `Create`, sans afficher ces valeurs. Elle ne s’appuie pas sur les métadonnées modifiables du profil.

| Rôle | État | Identité conforme | Racine complète | Appareils | Entrées | Enveloppes | Défis | Coffres |
|---|---|---|---|---:|---:|---:|---:|---:|
| Admin | actif | true | true | 1 | 1 | 1 | 0 | 0 |

Ce résultat est attendu juste après l’amorçage. Avant le TOTP, « en attente » avec une origine présente est normal. « Origine absente », une identité non conforme après création ou une racine incomplète imposent de suspendre la suite et de diagnostiquer l’écart. Une ligne de défi peut subsister si une autre tentative s’est interrompue. Ne pas l’effacer.

### Contrôle complémentaire des compteurs

Exécuter le contrôle suivant dans l’éditeur SQL du seul projet autorisé. Il ne renvoie aucune ligne si le projet ne possède pas exactement un compte. Ce comportement a été vérifié sur le projet vide. Le résultat positif a été testé uniquement sur une base locale avec une identité synthétique. Si le nombre de comptes diffère après inscription, vérifier le périmètre et limiter la consultation au compte de recette identifié dans Auth avant toute interprétation.

```sql
with compte as (
  select id from auth.users where (select count(*) from auth.users) = 1
)
select
  (select count(*) from clave_internal.device_origins o where o.owner_id = c.id) as origines,
  (select count(*) from clave_internal.device_heads h
     join clave_internal.device_origins o using (owner_id, vault_id)
     join clave_internal.device_entries e using (owner_id, vault_id)
     join clave_internal.devices d on d.owner_id = h.owner_id and d.vault_id = h.vault_id
       and d.device_id = e.actor
     join clave_internal.device_envelopes b on b.owner_id = d.owner_id and b.vault_id = d.vault_id
       and b.recipient = d.device_id and b.distribution_seq = h.distribution_seq
     where h.owner_id = c.id and h.project_id = '01a2b39c-5985-74e8-9d0f-1a50a5f3d79c'::uuid
       and h.seq = 1 and h.epoch = 1 and h.distribution_seq = 1
       and e.seq = 1 and e.action = 'Create' and e.head_hash = h.head_hash
       and d.device_role = 'Admin' and d.first_epoch = 1
       and d.authorized_at is not null and d.revoked_at is null) as racines_valides,
  (select count(*) from clave_internal.devices where owner_id = c.id) as appareils,
  (select count(*) from clave_internal.device_entries where owner_id = c.id) as entrees,
  (select count(*) from clave_internal.device_envelopes where owner_id = c.id) as enveloppes,
  (select count(*) from clave_internal.device_requests where owner_id = c.id) as demandes,
  (select count(*) from clave_internal.origin_challenges where owner_id = c.id) as defis_origine,
  (select count(*) from public.clave_vaults where owner_id = c.id) as coffres
from compte c;
```

Résultat attendu immédiatement après le premier succès, avant toute autre activité, dans l’ordre des colonnes **1, 1, 1, 1, 1, 0, 0, 0**. L’UUID de protocole utilisé dans la requête est celui du code Rust et de la migration. Il est distinct de la référence Supabase. Le contrôle vérifie la cohérence structurelle. Confirmer séparément que le poste a comparé le numéro et l’empreinte de l’accusé à sa proposition signée et conservé la tête attendue.

### Reprise après interruption

- Après une panne de transport, conserver l’application ouverte environ une minute. Après fermeture, relancer le même profil, reprendre avec la même adresse et valider le TOTP si nécessaire. Une session de récupération ne peut pas amorcer le registre.
- Si la réponse a été perdue après validation, le serveur peut déjà indiquer `Admin`. Le poste doit encore confirmer **la même proposition** avec un défi frais. Il conserve son journal, son enveloppe et la référence de la proposition dans le stockage natif. Une fois la tête confirmée, la reconnexion ne redemande aucun défi d’origine.
- Si le journal ou le trousseau est indisponible, si le coffre logique change ou si l’accusé diverge, préserver les fichiers et interrompre la recette. Après un refus définitif, contrôler l’origine, la session et l’état de la fonction avant une nouvelle connexion. Ne jamais attribuer le rôle en SQL, effacer les clés ou recréer le compte pour forcer la reprise.

## 4. Deuxième ordinateur, recette distincte

La [couche du registre](../src-tauri/src/cloud/devices.rs) et les essais de protocole existent. Le [transport du bureau](../src-tauri/src/cloud/transport.rs) raccorde actuellement l’amorçage à la passerelle. L’enrôlement complet d’un second ordinateur par l’application reste à raccorder et à vérifier. L’ajout d’un second facteur TOTP ne réalise pas cet enrôlement.

- Sur un deuxième poste, une connexion ordinaire ne doit créer ni deuxième racine ni droit de lecture des enveloppes. Contrôler que la racine et le nombre d’administrateurs restent inchangés.
- Lorsque le parcours sera disponible et autorisé, émettre une demande signée `Request` de rôle `Member`. Contrôler la demande ouverte et l’absence de droit. Vérifier le refus `Refuse` ou l’expiration, puis soumettre une nouvelle demande. Depuis le premier administrateur, vérifier la preuve du candidat avant `Grant`.
- Contrôler alors une seule entrée `Create`, un administrateur initial actif, un membre actif et les destinataires du lot courant. Vérifier localement l’ouverture de l’enveloppe du membre et le refus d’un rejeu. Réserver les essais de révocation à une recette autorisée.

Ne pas activer les écritures de coffre, la synchronisation, les sauvegardes ni la restauration pendant cet amorçage. La récupération de compte et le kit de secours de 160 bits restent inchangés.
