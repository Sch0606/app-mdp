# Extension Clave pour Chrome et Edge

Cette extension propose les comptes du coffre Clave sur le site enregistré et sur les pages de connexion explicitement reconnues. Elle ne remplit jamais un compte sans clic et n’affiche pas le mot de passe.

Le code d’appairage est conservé dans le trousseau du système côté Clave. Au premier échange,
l’extension convertit l’ancien code en deux clés Web Crypto non exportables enregistrées dans
IndexedDB. Elle retire ensuite le code de son stockage local. Si le trousseau est verrouillé,
déverrouillez-le et redémarrez Clave. Un logiciel qui contrôle déjà la session du navigateur
peut encore tenter d’utiliser les clés sur cet ordinateur.

## Installation locale

La version 0.6.5 utilise le protocole local v2. Mettez à jour Clave et rechargez l’extension ensemble. Le code d’appairage existant reste utilisable. L’extension refuse les réponses de l’ancien protocole.

L’application et l’extension s’authentifient avec HMAC-SHA-256. Pour chaque défi à usage unique, HKDF-SHA-256 dérive deux clés distinctes. AES-256-GCM protège le contenu des requêtes et des réponses réussies. Les routes et les codes d’erreur restent visibles sur la boucle locale.

1. Lancez Clave puis ouvrez **Paramètres → Remplissage**.
2. Activez **Autoriser l’extension Clave** et copiez le code d’appairage.
3. Ouvrez `chrome://extensions` ou `edge://extensions`.
4. Activez le mode développeur, choisissez **Charger l’extension non empaquetée** et sélectionnez ce dossier `browser-extension`.
   Laissez le mode développeur activé : sans lui, le navigateur désactive l’extension.
5. Ouvrez les détails de l’extension, puis **Options de l’extension**. Collez le code et testez la connexion.

Sur un formulaire de connexion, cliquez sur le champ e-mail, identifiant ou mot de passe. Une suggestion Clave compacte apparaît sous le champ uniquement si au moins un compte enregistré correspond au site. Un simple focus clavier, la saisie dans le champ, un coffre verrouillé ou l’absence de compte correspondant n’affichent rien. Choisissez le compte à utiliser ; sur une connexion en plusieurs étapes, Clave peut d’abord remplir l’e-mail seul.

Avant de remplir ou d’enregistrer un compte, Clave vérifie votre identité : par déverrouillage rapide (Windows Hello, Touch ID ou mot de passe du Mac) s’il est activé, sinon avec le mot de passe maître, saisi uniquement dans la fenêtre de Clave. Si le déverrouillage rapide échoue ou est annulé, Clave propose le mot de passe maître. La vérification reste valable cinq minutes. Le verrouillage, la désactivation de l’extension ou le changement de code l’annulent. La liste des comptes du site s’affiche sans vérification, comme le contrôle d’un compte déjà enregistré.

L’enregistrement exige un appairage vérifié et un coffre ouvert. Chaque proposition est liée à l’onglet, à l’origine HTTPS, à la session et à une confirmation unique. Un compte déjà identique ne déclenche aucune proposition.

Pour une inscription directement sur [portail.clave.fr](https://portail.clave.fr/), déverrouillez le coffre avant de cliquer sur **Créer le compte**. Si vous ouvrez le formulaire depuis l’application, cochez **Enregistrer cet accès dans Clave**. Cette case fonctionne aussi sans extension.

Le mot de passe reste en mémoire dans le service worker pendant deux minutes au maximum en fonctionnement normal. La fermeture de l’onglet ou l’arrêt du worker annule la proposition. Clave révoque la session au verrouillage, à la désactivation ou au changement de code. Le worker vérifie son état toutes les deux secondes pendant une proposition et avant validation. Après une interruption, recommencez la connexion si nécessaire.

Les connexions en plusieurs écrans sont également prises en charge sur tous les sites compatibles : l’identifiant saisi à la première étape est conservé temporairement, puis associé au mot de passe uniquement si l’étape suivante appartient exactement au même domaine. La détection repose sur la structure des champs et des actions, pas sur le nom du site, le texte du bouton ou la langue. Les changements d’écran sans rechargement et les formulaires placés dans une iframe sont surveillés.

## Limites actuelles

- Chrome et Edge sur le même appareil que Clave.
- Pages HTTPS et cadres de même origine que la page principale.
- Le nom d’hôte et le port doivent correspondre. Le préfixe `www` est accepté pour un domaine principal hors hébergement partagé. Pour un sous-domaine distinct, enregistrez son adresse exacte. Certaines pages de connexion Google, Microsoft et Apple sont reconnues explicitement.
- La fenêtre Clave peut être fermée : le service reste disponible discrètement dans la zone de notification. Utilisez **Quitter Clave** depuis cette icône pour l’arrêter réellement.
- L’enregistrement est proposé uniquement pour les formulaires HTTPS comprenant un identifiant et un mot de passe.
