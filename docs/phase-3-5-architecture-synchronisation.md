# Clave Cloud 3.5 — Synchronisation de l’état v6

## Audit préalable et décision

Le projet app-mdpClave (bpedafhgfqaqunldmoxi, eu-west-1, PostgreSQL 17.12) contenait quatre migrations, une passerelle v1 avec vérification JWT, un compte confirmé, une origine et un Admin actif à la génération 1. Le contrôle SQL a recomposé l’engagement d’inscription et vérifié la concordance entre l’entrée Create, la tête, les clés publiques et le destinataire du lot. Aucun coffre distant. Les neuf tables avaient RLS activée et forcée. Ce contrôle ne lit aucune clé privée du poste.

Le fichier local `Bundle` contient un en-tête authentifié dans son intégralité et un champ payload en base64, avec nonce aléatoire de 96 bits, chiffré AES-256-GCM et étiquette de 128 bits. La clé de données du poste est enveloppée séparément pour le maître (Argon2id v19, 65 536 Kio, 3 passes, parallélisme 4), le secours et éventuellement la biométrie. Les compatibilités héritées restent locales. Le numéro de génération de cet en-tête ne désigne ni l’époque du registre ni l’espace causal.

L’expérience `rotation/archive.rs` enveloppe de nouveau le Bundle. Elle nécessite la même génération locale à la restauration. Envoyer le Bundle seul exposerait les emplacements du maître et du kit à la copie et ne donnerait aucune capacité de lecture à un poste disposant seulement de son enveloppe Cloud. Aucun de ces chemins ne convient. Le transport de synchronisation sérialise directement le même VaultState v6 validé. Il contient les catégories, les fiches, les étiquettes et couleurs, l’historique, la corbeille et ses groupes, le registre causal, les purges et les groupes retirés. Il ne contient aucun en-tête de déverrouillage local. Le poste récepteur conserve ses propres emplacements et son propre auteur. La migration, le kit de 160 bits, les paramètres des primitives et la restauration locale restent inchangés.

## Flux et risques

1. Le travailleur Auth exige un coffre ouvert et une session vérifiée par mot de passe et TOTP. Il vérifie la chaîne d’appareils depuis la tête épinglée, le rôle, l’époque et l’empreinte du lot signé. Il ouvre uniquement son enveloppe ML-KEM-768, HKDF-SHA-256 et AES-256-GCM en Rust.
2. Le client lit la ligne du propriétaire par la passerelle. La table public.clave_vaults a une ligne par owner_id, une révision bigint positive et un bytea. La politique de lecture directe du chiffré reste limitée au propriétaire non anonyme. Aucune clé de lecture ne découle d’Auth. La révision 0 représente uniquement une absence.
3. Rust vérifie le contexte, la taille, l’empreinte, la monotonie et l’authenticité avant la désérialisation. Sous verrou local il relit le dernier état, valide les deux frontières et applique Ledger::merge. Un espace étranger non vierge est refusé. Une suppression ou une purge garde ses marqueurs. Une restauration est une modification causale qui exige une nouvelle révision.
4. Si la fusion apporte des changements locaux, le client prépare la révision suivante, chiffre et signe. Le verrou du coffre est libéré avant tout accès réseau. Une concurrence au serveur déclenche une nouvelle lecture et une nouvelle fusion. Une perte d’accusé impose également une lecture. Une interruption locale conserve le dernier fichier publié atomiquement.
5. Le serveur ne peut vérifier que la structure et l’intégrité du chiffré. Un membre autorisé malveillant peut soumettre un document indéchiffrable. Un serveur hostile peut retenir une mise à jour. Une première observation ne prouve pas la fraîcheur globale. Une rotation de la clé du poste ne modifie pas le secret de synchronisation.

## Contrat binaire de synchronisation

| Octets | Contenu |
|---|---|
| 0 à 3 | ASCII `CLS6`, distinct de l’essai d’archive `CLV6` |
| 4 à 11 | Époque positive sur 8 octets, ordre réseau |
| 12 à 19 | Révision positive sur 8 octets, ordre réseau |
| 20 à 51 | Sel aléatoire de 32 octets propre à cette tentative |
| 52 à 63 | Nonce GCM aléatoire de 12 octets |
| 64 à la fin | JSON v6 chiffré suivi du tag de 16 octets |

Les données associées sont la concaténation exacte de l’ASCII `clave/cloud/sync/v1`, des trois identifiants binaires de 16 octets (projet de protocole, compte, coffre) et des 52 premiers octets. HKDF-SHA-256 reçoit le secret d’époque de 256 bits, le sel de publication et ces données comme information de contexte. Les 32 octets dérivés servent uniquement à cette opération AES-256-GCM. Deux auteurs proposant la même révision tirent indépendamment un sel et un nonce système. Leur unicité est probabiliste. Un rejeu ne conduit pas à réutiliser une paire clé et nonce pour chiffrer un contenu différent. L’empreinte SHA-256 couvre la totalité des octets, avant base64. Le plafond de 4 Mio s’applique au document Cloud. Un coffre local plus grand reste exploitable hors ligne.

## Signature et transaction

Les requêtes `pull` et `publish` emploient la preuve `transport` v1 ECDSA P-256/SHA-256. L’ordre signé est POST, chemin /clave-gateway, périmètre projet-compte-coffre, UUID de session, appareil, nonce du défi, tête numérotée avec empreinte, opération et données. Le défi SQL aléatoire à usage unique porte déjà le délai de 60 secondes. La lecture signe l’époque. La publication signe aussi la base, la révision proposée et l’empreinte hexadécimale. Les deux révisions sont des chaînes décimales canoniques entre 0 et 9223372036854775807. Le document joint est comparé à l’engagement signé par la passerelle puis par SQL. Le type application/vnd.clave.sync+json réserve la taille étendue aux publications et aux rotations.

La passerelle vérifie le JWT auprès d’Auth, la confirmation du compte, le TOTP, AAL2 et l’absence de récupération. Elle inspecte le défi puis vérifie la signature avec la clé projetée par SQL. Dans la même transaction, `sync_vault` verrouille la session, la tête, le défi, le membre et la ligne de coffre. Elle recoupe compte, coffre, clé, rôle, révocation, tête et époque. Le verrou de tête sérialise aussi deux créations. Une base égale à la révision courante autorise exclusivement son successeur. Sinon la transaction consomme le défi et retourne un conflit HTTP 409, sans modifier le coffre. Aucune réponse positive ne précède COMMIT. Le déclencheur de notification existant reste en place.

La révocation d’un appareil quand le coffre existe requiert une transition `append` portant `Revoke` et `replacement`. Rust ouvre le dernier document, conserve exactement son état causal et le rechiffre avec la nouvelle clé indépendante. Le serveur vérifie la signature du lot et les métadonnées de remplacement ensemble. La fonction prépare la publication, puis `complete_challenge` effectue le retrait et consomme le défi. Un déclencheur refuse une rotation qui laisserait l’ancien document. Une contrainte différée refuse le document de la nouvelle époque sans sa transition. Toute erreur annule l’ensemble. Une copie antérieure déjà détenue par un appareil retiré reste lisible par celui-ci. Le chemin de rotation est exercé par le banc Rust. La gestion interactive de cette phase porte sur la demande, le refus et l’admission.

Le SQL s’exécute dans le schéma interne à chemin de recherche vide, avec propriétaire privilégié pour les tables protégées et le déclencheur Realtime. Seul le vérificateur reçoit EXECUTE sur la fonction métier. Les fonctions de déclencheur restent privées. Aucun droit direct supplémentaire sur les tables. Les signatures sont vérifiées dans la passerelle et les revendications SQL sont installées par elle. Une compromission du vérificateur reste donc une menace pour l’intégrité et la disponibilité. Une revue indépendante de ce nouveau transport reste nécessaire avant usage personnel.

## Rôle de connexion

La fonction utilise la connexion TLS de plateforme puis SET LOCAL ROLE clave_verifier. Le contrôle des droits limite le chemin de requête normal. Un code serveur compromis pourrait rétablir les droits initiaux. Prévoir, après audit des propriétaires et du pool, un LOGIN dédié sans héritage, sans création, réplication, élévation ni contournement de RLS, avec CONNECT et uniquement la possibilité de prendre le rôle clave_verifier. Isoler et renouveler le secret côté serveur. Vérifier les droits effectifs de PUBLIC, le mode de pool, les délais et le refus d’accès après RESET ROLE. Aucun compte de connexion créé.

Références de conception — [verrous PostgreSQL 17](https://www.postgresql.org/docs/17/explicit-locking.html), [RLS Supabase](https://supabase.com/docs/guides/database/postgres/row-level-security), [données associées et nonces AEAD](https://www.rfc-editor.org/rfc/rfc5116.html).
