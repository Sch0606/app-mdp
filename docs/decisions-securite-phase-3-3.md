# Clave Cloud · Décisions de sécurité de la phase 3.3

26 décembre 2026 · Dossier de décision. Aucune option ci-dessous ne vaut accord.
Voir le [rapport technique](phase-3-3a-preparation-infrastructure-supabase.md) et le [dossier de revue](revue-cryptographique-phase-3-3.md).

## 1. Retrouver l’accès après perte de tous les ordinateurs

**Problème.** Le compte identifie le propriétaire. L’accès exige aussi un secret de synchronisation à jour, une autorité capable de rétablir les droits et, plus tard, une copie chiffrée compatible du coffre. Restaurer un seul de ces trois éléments ne garantit pas la récupération. Aucun instantané Cloud exploitable n’est produit aujourd’hui.

| Option | Utilité | Limite et risque principal |
| --- | --- | --- |
| Appareil administrateur existant | Approbation comparée et nouvelle enveloppe avec le protocole actuel | Insuffisant si tous les administrateurs sont perdus. Un membre restant peut encore détenir le secret sans pouvoir administrer. |
| Fichier chiffré contenant directement la génération courante | Sauvegarde hors ligne simple, utilisable même sans serveur de clés | À remplacer après chaque rotation. Une copie ancienne ne restaure pas le présent et peut encore exposer une archive. |
| Fichier chiffré contenant une identité de récupération indépendante | Un fichier stable peut ouvrir une enveloppe actualisée à chaque rotation | Autorité durable de grande valeur. Nécessite une preuve d’origine, un ancrage et une protection contre les versions anciennes. |
| Partage à seuil entre supports indépendants | Réduit le risque d’un support volé et tolère certaines pertes | Mise en place, remplacement et assistance plus délicats. Ne résout pas seul la fraîcheur de la génération. |
| Récupération par e-mail, TOTP ou intervention du support | Facile pour retrouver le compte | À exclure pour le déchiffrement ou la promotion. Confond identité de compte et possession cryptographique. |

**Recommandation à étudier.** Privilégier l’administrateur existant. En dernier recours, examiner le fichier stable, uniquement après revue du modèle d’autorité. Il s’agit d’un support Cloud facultatif, distinct du PDF. Aucun deuxième code de coffre. Le code unique de 160 bits, sa fonction locale et le PDF restent strictement inchangés.

### Parcours envisagé pour le fichier stable

1. Sur un poste déjà approuvé et déverrouillé, générer localement une identité de récupération distincte. Séparer la capacité d’ouvrir une enveloppe de celle de signer une reprise. Un administrateur inscrit les publiques et les conditions de reprise dans une transition signée. Conserver dans le fichier la racine de confiance, le périmètre, la version, les privées de récupération et un témoin. Aucune privée d’installation.
2. Chiffrer et authentifier le fichier en Rust avec une protection indépendante du compte, par exemple une phrase dédiée avec dérivation mémoire et sel aléatoire, ou une clé matérielle distincte. Choisir les paramètres après revue. Une phrase faible permet des essais hors ligne. Une clé matérielle perdue peut rendre le fichier inutilisable. Ne jamais téléverser ce fichier. Prévoir sauvegarde hors ligne et essai de restauration avant activation.
3. Chaque rotation publie atomiquement une enveloppe supplémentaire pour la publique de récupération encore valide. Cette opération changerait la liste v1 des destinataires. Elle est absente des migrations. La perte ou le vol du fichier exige retrait de la racine de reprise, rotation, renouvellement du support et invalidation vérifiable de l’ancien.
4. Sur le nouvel ordinateur, ouvrir une session Cloud, choisir « Aucun appareil disponible », charger le fichier et le déverrouiller localement. Un appareil hors ligne peut sembler perdu. Ni le délai ni cette sélection ne donnent de droits. Vérifier compte, coffre, racine, historique, génération et preuve indépendante de fraîcheur. En cas de divergence, suspendre la reprise.
5. Ouvrir localement l’enveloppe courante, créer une nouvelle identité d’installation et prouver sa possession. La capacité de reprise signe un défi frais lié au compte, à la tête, au nouvel appareil et aux anciens droits à retirer. Autoriser le remplacement sous verrou, avec rotation et lot complet. Réexaminer les autres appareils et le support de secours. Informer les sessions encore joignables sans leur transmettre de secret.
6. L’accès au contenu nécessite toujours la procédure locale de déverrouillage et une future copie compatible. Un serveur peut retenir la dernière version. Un fichier immuable et un serveur unique ne permettent pas à eux seuls de prouver qu’aucune version ultérieure n’existe. Étudier un témoin externe ou une sauvegarde de tête séparée. Ne jamais restaurer silencieusement une génération ancienne.

**Décision demandée ultérieurement.** Retenir ou écarter le fichier stable, choisir sa protection et décider si son détenteur peut aussi désigner un nouvel administrateur. Définir le contrôle de fraîcheur et le comportement si la dernière enveloppe est indisponible. Sans facteur indépendant valide, conserver le refus d’accès. Aucun mécanisme de reprise ajouté.

## 2. Succession des administrateurs et premier appareil

**Problème.** Le propriétaire est le compte référencé par `auth.users`. L’ordinateur fondateur est un appareil administrateur révocable. La perte de son trousseau n’est pas une preuve de décès, d’abandon ou de transfert.

| Modèle | Bénéfice | Coût et risque |
| --- | --- | --- |
| Fondateur unique | Décisions simples | Perte de l’unique autorité, indisponibilité durable |
| Plusieurs administrateurs indépendants | Un autre administrateur peut agir en cas de panne. Compatible avec les simulations v1. | Un seul administrateur compromis peut exclure les autres. |
| Accord d’un quorum pour les actes critiques | Réduit le pouvoir d’un seul poste compromis | Un parc trop petit perd la capacité d’agir. Nouvelle forme de signature et de transaction à examiner. |
| Transfert explicite | Remplacer un ordinateur en conservant une autorité joignable | Si le remplacement n’a pas confirmé le déchiffrement, le retrait prématuré bloque l’utilisateur. |
| Racine de reprise indépendante | Seul recours étudié après perte totale | Risque de prise de contrôle par vol du support. Implique une politique de récupération séparée. |

**Recommandation.** Pour un usage personnel, évaluer deux administrateurs sur des supports distincts. Demander et confirmer explicitement le rôle sur les deux postes. Le modèle proposé accepte le rôle demandé dans une entrée signée puis validée par un administrateur. Il interdit l’auto-révocation et toute promotion directe. Pour transférer, faire accepter le nouveau poste, vérifier l’ouverture, puis retirer l’ancien depuis l’autre poste. La révocation du fondateur conserve le propriétaire du compte. Ni changement de propriétaire ni conversion en place d’un membre en administrateur dans v1.

Une révocation par un autre administrateur laisse au moins l’émetteur actif. Un administrateur enregistré peut être physiquement perdu. Si seuls des membres subsistent, préserver leur usage local et bloquer l’administration. Aucune succession par ancienneté, inactivité ou connexion Auth. Envisager le quorum si le risque d’administrateur compromis l’emporte sur le risque de blocage.

**Amorçage.** Une auto-signature de création prouve la possession de la clé proposée. Elle ne relie pas le titulaire au coffre local existant. Une première connexion compromise pourrait réserver la place. Prévoir une cérémonie sur un coffre déverrouillé, une preuve liée à une racine préalablement établie ou une confirmation indépendante, une création unique sans remplacement et un arrêt en cas de tête inconnue. Sans ancrage antérieur, documenter explicitement la confiance au premier usage. L’absence de ligne sur le serveur ne prouve pas une première installation. Le SQL livré ne permet pas l’amorçage par le vérificateur.

**Décision à approuver.** Choisir la racine initiale, les actes nécessitant plusieurs signatures, le transfert et la reprise en l’absence du dernier administrateur. Les essais SQL injectent une racine synthétique réservée au banc.

## 3. Portée réelle de la protection contre le clonage

**Problème.** Copier le marqueur public ne suffit pas. Copier aussi les deux privées et les témoins peut rendre deux installations logiquement identiques. Aujourd’hui les adaptateurs restituent des octets à Rust. Une application malveillante dans une session déverrouillée peut aussi solliciter une clé non exportable.

| Plateforme | Situation vérifiée dans le code | Renforcement à étudier et limites |
| --- | --- | --- |
| Windows | Gestionnaire d’identifiants, `CRED_TYPE_GENERIC` et `CRED_PERSIST_LOCAL_MACHINE`. Persistance locale, octets relus par `CredReadW`. | Générer une nouvelle clé P-256 non exportable avec CNG et le fournisseur TPM quand la courbe est disponible. Vérifier le fournisseur et la politique d’export. Une attestation ajoute des contraintes de confidentialité. Le [TPM Windows](https://learn.microsoft.com/en-us/windows/security/hardware-security/tpm/how-windows-uses-the-tpm) ne convertit pas automatiquement le blob actuel en clé matérielle. |
| macOS | Trousseau de protection des données, élément générique non synchronisable, `WhenUnlockedThisDeviceOnly`. | Créer une clé P-256 dans la [Secure Enclave](https://developer.apple.com/documentation/security/protecting-keys-with-the-secure-enclave) lorsqu’elle est disponible. Imposer une présence utilisateur selon l’action. Contrôler l’encodage des signatures. Une privée logicielle préexistante ne devient pas matérielle par simple copie. |
| Linux | Secret Service, échange de session DH et collection du fournisseur. Les [attributs de recherche](https://specifications.freedesktop.org/secret-service/latest/lookup-attributes.html) sont potentiellement publics. | TPM 2.0 via fournisseur adapté ou clé scellée selon la [politique de la machine](https://docs.kernel.org/security/keys/trusted-encrypted.html). Une mise à jour du démarrage peut bloquer le déscellement. Les garanties des services de bureau varient. |

**Niveaux proposés.** Sans trousseau utilisable, bloquer l’identité Cloud et conserver le coffre local. Avec trousseau logiciel, annoncer une protection au repos. Avec P-256 non exportable vérifiée, annoncer la liaison matérielle de la signature uniquement. Si la clé de réception est en plus scellée, préciser qu’elle peut encore être présente dans la mémoire du processus. Ne présumer aucune prise en charge matérielle de ML-KEM-768. Les deux privées sont actuellement réunies dans un enregistrement logiciel. Leur séparation demanderait une migration ou une nouvelle identité.

**Recommandation et décision.** Offrir ces niveaux selon les capacités mesurées, sans identifiant matériel stable transmis au serveur. Choisir le niveau minimum, le consentement local, les règles de repli et la politique d’attestation. En cas de perte de clé, distinguer panne temporaire et perte définitive, puis imposer une nouvelle identité et un nouvel enrôlement. Révoquer l’identité perdue et renouveler le secret. Ne jamais recycler l’ancien identifiant.

## 4. Appairage physique par QR code

**Problème.** Un QR public peut être photographié, remplacé ou relayé. Un nom familier n’authentifie personne.

- Une saisie manuelle de l’empreinte sur un canal indépendant reste possible sans caméra. Elle augmente le risque d’erreur de lecture.
- Un QR de rendez-vous suivi d’une comparaison sur les deux écrans facilite le parcours. La caméra et la proximité apparente ne prouvent pas le contrôle des clés.
- Une approbation au seul scan ou depuis une notification est à écarter.

**Parcours recommandé à valider.**

1. A, administrateur déverrouillé, transmet à B une référence publique du périmètre et la tête à comparer indépendamment. B vérifie l’historique avant de signer la demande. Ce premier échange peut utiliser un affichage manuel ou un premier QR.
2. B affiche un QR compact à usage unique, avec version, référence opaque du rendez-vous, empreinte du périmètre, empreinte des deux publiques, rôle demandé, nonce et échéance. Aucun jeton de session, lien arbitraire, e-mail, clé privée, contenu du coffre, secret ou réponse au défi. Le nonce est un identifiant public, sans pouvoir d’accès.
3. A relit la demande et la tête auprès du service fixé, vérifie signature, compte, rôle et délai de 300 secondes. A émet le défi signé existant. B contrôle A, ouvre le défi et signe la réponse. A vérifie la réponse et compare son résultat attendu en temps constant.
4. Les deux écrans calculent l’empreinte de comparaison liée au défi et à la tête qui engage la demande. L’utilisateur vérifie le rôle et la concordance sur les appareils physiques. Ne jamais dériver la confirmation du seul message relayé. Une représentation courte nécessiterait une analyse séparée de sa longueur et du nombre d’essais.
5. A confirme, signe et publie le lot. Une expiration, une révocation ou un changement de tête impose de reprendre avec un défi neuf. B contrôle la nouvelle chaîne et ouvre son enveloppe avant de déclarer l’appairage terminé.

**Décision à approuver.** Choisir les canaux, la représentation de l’empreinte, la réauthentification locale, le budget d’essais et le comportement sans caméra. Aucune capture ni interface QR livrée.

## 5. Revue indépendante

**Problème.** Les tests de conformité internes ne qualifient ni les choix de protocole ni le modèle de menace. Une revue de spécification seule coûte moins cher mais ne vérifie pas les adaptateurs. Une revue du code seul risque d’ignorer des hypothèses erronées.

**Recommandation et décision.** Faire examiner la [spécification et les essais reproductibles](revue-cryptographique-phase-3-3.md) par un tiers, puis contrôler la future intégration et les corrections. Valider le périmètre, le réviseur, les critères bloquants et les conditions de partage de sources expurgées. Aucun audit indépendant réalisé, aucun document transmis à un tiers.

## 6. Validation physique des adaptateurs

**Problème.** La simulation ne reproduit ni les politiques d’accès du système ni les migrations de profil. Une compilation croisée détecte des écarts d’API. Une machine virtuelle couvre certains parcours. Seules des machines équipées permettent de qualifier le matériel et la restauration.

| Essai à mener avec des identités jetables | Résultat requis |
| --- | --- |
| macOS signé, Apple Silicon et Mac sans enclave si pris en charge | Création, relecture après redémarrage, trousseau verrouillé, refus d’accès, signature de l’application modifiée, réinstallation et restauration sur un second Mac. Aucun remplacement silencieux. |
| Linux GNOME Keyring et environnement KDE avec fournisseur Secret Service identifié | Tester collection verrouillée, déverrouillage refusé, absence de bus ou service, doublons, veille, redémarrage et changement de session. Aucun stockage clair de repli. |
| TPM et enclave lorsqu’un fournisseur sera proposé | Vérifier origine et non-exportabilité de la clé, accès avec et sans présence, remplacement de carte, remise à zéro sur banc, mises à jour et reprise. Documenter séparément la protection de chaque clé. |
| Deux machines physiques et copie de profil de test | Vérifier comparaison, perte de réseau, collision de têtes, révocation pendant l’absence, refus de réutilisation et nouveau parcours après perte des privées. |

**Décision à approuver.** Fixer la matrice minimale de systèmes, les niveaux annoncés, les conduites en cas d’indisponibilité et les preuves exigées. Recommandation de limiter toute annonce aux combinaisons essayées. Aucun essai physique macOS ou Linux pendant cette phase. Les essais Windows du trousseau rapportés antérieurement n’ont pas été rejoués ici.
