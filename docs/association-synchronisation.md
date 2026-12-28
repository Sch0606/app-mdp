# Associer un ordinateur quand le premier est éteint

## Parcours

Quand le premier ordinateur est synchronisé, il peut être éteint. Clave publie automatiquement un accès chiffré à usage unique pendant la synchronisation habituelle. Il n’y a aucune invitation à créer ni de délai de sept jours.

1. Sur le nouvel ordinateur, se connecter au même compte Clave Cloud.
2. Ouvrir ou créer le coffre local avec le même mot de passe maître. Sur une installation neuve, enregistrer le kit de secours local.
3. La synchronisation démarre automatiquement. Saisir sur ce poste le nouveau code à six chiffres de l’application d’authentification. Si la connexion au compte a déjà consommé un code, attendre le suivant. La vérification expire après cinq minutes.

Clave utilise la clé dérivée à l’ouverture pour déchiffrer l’accès après vérification du code. Si le mot de passe local est différent, si le coffre a été déverrouillé par biométrie ou si la clé temporaire a expiré, le mot de passe maître du coffre d’origine est demandé sur le nouvel ordinateur. Les deux mots de passe restent inchangés. Les modifications non publiées avant l’arrêt du premier ordinateur seront récupérées à sa prochaine synchronisation.

## Déploiement et compatibilité

Appliquer la [migration d’association](../supabase/migrations/20261228164614_clave_enrollment.sql) après la migration du relais historique, avant de distribuer les nouveaux clients. La passerelle continue à traiter les opérations signées du registre existant. Les coffres, leurs formats et les liaisons déjà actives restent inchangés. Pour le nouveau parcours, les deux installations doivent être à jour. L’association manuelle par fichiers reste disponible.

Les anciennes versions ne publiaient pas cet accès. La première synchronisation du poste d’origine après mise à jour et ouverture par mot de passe le crée, même si les données du coffre sont déjà à jour. Si ce poste est indisponible avant cette première synchronisation, le compte et le code seuls ne peuvent pas déchiffrer l’ancienne copie distante.

## Contrôles et limites

- Le premier poste génère une paire de clés de signature et une paire de clés de réception dédiées au futur membre. Il dépose leur partie privée chiffrée avant de signer l’autorisation. Les clés de l’administrateur restent sur le premier poste.
- L’accès utilise Argon2id avec un sel propre au compte et au domaine d’association, puis AES-256-GCM. Les données authentifiées englobent le projet, le propriétaire, le coffre, l’identité et le témoin du registre. La robustesse du mot de passe maître protège la copie chiffrée présente sur le service. Auth vérifie le code à six chiffres. Ce code ne chiffre aucune clé.
- Le retrait vérifie la session de la demande, le propriétaire, le rôle de membre actif et une preuve TOTP plus récente que celle du début de la demande. Les horodatages proviennent des [déclarations du jeton Supabase](https://supabase.com/docs/guides/auth/jwt-fields). Après le premier retrait, une reprise exige le même identifiant d’installation et une nouvelle vérification.
- Le nouvel ordinateur vérifie la chaîne signée, l’origine, l’identité et l’ouverture de l’enveloppe avant de conserver la liaison. La confirmation suit l’enregistrement dans le trousseau et supprime le paquet. Chaque accès sert à un seul ordinateur. La prochaine synchronisation après ouverture par mot de passe sur le poste d’origine renouvelle automatiquement l’accès pour un autre ordinateur.
- En cas de changement du mot de passe maître sur le poste d’origine, sa prochaine synchronisation retire l’accès inutilisé et renouvelle les clés du registre avant de publier le nouvel accès. Cette opération ne révoque pas les ordinateurs déjà associés. Une modification hors ligne ne peut pas retirer une copie déjà récupérée.

## Recette locale

Reprendre le banc [Rust et SQL sur deux profils](phase-3-5-tests-synchronisation.md) avec `CLAVE_TEST_PAIRING=1` et `CLAVE_TEST_DESKTOP_SQL=pglite`. Le premier profil est verrouillé avant la demande du second. Le banc vérifie la reprise après une coupure du relais, la fusion des deux coffres, les conflits, la révocation et le renouvellement après changement du mot de passe maître. Les échanges Auth sont simulés. Le test ne contacte aucun compte hébergé.
