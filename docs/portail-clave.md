# Portail du compte Clave

Dans le coffre ouvert, « Mon profil » en haut à gauche ouvre un panneau centré. Les onglets
Profil et Compte se trouvent dans la barre latérale gauche. La croix, la touche Échap ou un
clic à l’extérieur ferment le panneau sans interrompre la saisie dans le coffre.
« Profil » permet de choisir, remplacer ou retirer une photo. Une fois connecté, Clave
enregistre sur le compte une miniature carrée de 256 pixels de côté au maximum.
Elle apparaît dans l’application et en haut à gauche du portail sur les autres ordinateurs
connectés au même compte, même si la synchronisation du coffre est en pause.
Pour récupérer une ancienne photo de compte, déverrouillez Clave sur le PC où vous l’aviez
choisie. La première miniature importée est conservée jusqu’au prochain changement explicite.
La photo du mode local reste indépendante et ne quitte jamais cet ordinateur.

« Compte » affiche l’adresse e-mail de la session et l’état de la synchronisation du coffre.
Cliquez sur « Se connecter dans le navigateur » ou « Gérer mon compte »
pour ouvrir le portail.

Le portail gère la connexion, la création et la confirmation du compte, la récupération du mot
de passe Cloud, l’application d’authentification et la déconnexion de l’ordinateur. Il s’ouvre
dans le navigateur par défaut, depuis Clave. Depuis [portail.clave.fr](https://portail.clave.fr/),
les onglets **Connexion** et **Inscription** sont disponibles sans lancer l’application.
La connexion, la confirmation de l’inscription et la reprise de session ouvrent la même vue
d’ensemble que **Gérer mon compte**. En accès direct, vous pouvez consulter le profil et l’état
de la validation en deux étapes. La liste signée des ordinateurs, les modifications de sécurité
et l’état local de la synchronisation nécessitent toujours une ouverture depuis Clave.

Le formulaire centré réunit les onglets Connexion et Inscription. Le rappel de sécurité apparaît
sous le formulaire. L’œil affiche le mot de passe Cloud pendant dix secondes au maximum.
Le champ se masque aussi au changement de fenêtre ou d’onglet du navigateur. Passer de Connexion
à Inscription conserve uniquement l’adresse e-mail. Si Clave ne peut pas vérifier l’état du compte
à l’ouverture du portail, le bouton Réessayer permet de reprendre cette vérification sans recharger le lien.

Le portail vérifie chaque code reçu par e-mail dès la saisie du sixième chiffre ou le
collage du code complet. Après confirmation de l’adresse, « Configurer maintenant » permet d’associer une application
d’authentification. Seul un premier code valide active la validation en deux étapes.
« Plus tard » laisse cette option disponible dans Sécurité du compte.

Depuis l’application, **Se connecter dans le navigateur** et **Compte Cloud** ouvrent
le formulaire intégré à Clave sur `127.0.0.1`. Aucune autorisation d’accès au réseau
local depuis le site public n’est nécessaire pour cette connexion.
Dans **Inscription**, « Enregistrer cet accès dans Clave » est facultatif et décoché par défaut.
Après confirmation de l’adresse, Clave crée une fiche « Clave » dans Personnel avec l’e-mail
confirmé et le mot de passe Cloud. Une fiche existante pour cette adresse est conservée.
Le mot de passe reste en mémoire dans le processus Clave pendant la confirmation, au maximum
dix minutes. Si le coffre est encore fermé lors de la confirmation, ouvrez-le ou créez-le dans
les dix minutes qui suivent, sans quitter Clave ni ouvrir un autre portail.

Sur le site ouvert directement, l’extension Clave peut proposer l’enregistrement si elle
est associée et que le coffre est ouvert. Sans extension, commencez l’inscription depuis
l’application pour bénéficier de la case d’enregistrement.

Une fois connecté, l’utilisateur retrouve son adresse e-mail sous « Mon compte » dans la barre
latérale gauche. Les quatre rubriques reprennent la présentation et l’indicateur de sélection
des paramètres de Clave. Leur contenu s’affiche à droite. Sur écran étroit, le compte et les onglets
passent au-dessus du contenu.

La vue d’ensemble indique comment la session sera renouvelée et distingue la connexion au compte
de la synchronisation du coffre sur cet ordinateur. Si une application d’authentification manque,
sa configuration apparaît en premier.
Une vérification indisponible ne permet pas de conclure que la protection est activée.

Sur la vue d’ensemble et la page Synchronisation, Actualiser relit l’état du compte et de la
synchronisation sans recharger le lien ni déclencher d’échange du coffre. Quitter la page Sécurité
abandonne une association en cours. Revenir à Clave ferme le portail sans déconnecter le compte.
« Se déconnecter » se trouve tout en bas de la barre latérale ou en fin de page sur écran étroit.
Ce bouton déconnecte le compte uniquement sur l’ordinateur en cours d’utilisation.

La page Appareils lit le registre signé, coffre ouvert. Elle reçoit le nom, le modèle, le système,
le rôle, la date de création et la dernière synchronisation connue. La place préparée pour un futur
ordinateur est masquée. Le navigateur reçoit une référence temporaire pour chaque action autorisée,
sans identifiant permanent ni clé. Un changement du registre exige une nouvelle confirmation.

Depuis un ordinateur administrateur avec la validation en deux étapes, ouvrez **Appareils**.
Mettez tous les postes à jour avant de changer un rôle. Le poste visé doit avoir synchronisé
son coffre depuis la mise à jour du serveur. Choisissez **Nommer administrateur** puis confirmez.
Sur le nouveau poste administrateur, synchronisez puis rouvrez le coffre avec le mot de passe maître.
Vérifiez que les commandes de gestion sont disponibles avant de retirer le rôle d’un autre poste.

**Retirer le rôle administrateur** conserve l’accès au coffre. **Révoquer l’accès** renouvelle
la clé de synchronisation et retire le poste du registre actif. L’ancienne copie locale reste
sur ce poste. Les copies Cloud protégées par la clé précédente ne sont plus restaurables.
En cas de vol, changez les mots de passe exposés. Un administrateur ne peut ni se révoquer
ni retirer son propre rôle. Les membres voient uniquement la liste.

Chaque ordinateur lit son modèle localement, sans collecter le nom réseau ni le numéro de série.
Si le nom du PC est générique, Windows et Linux peuvent fournir le modèle de la carte mère.
Dans ce cas, le libellé commence par « Carte mère ».
Après une synchronisation manuelle réussie, il complète son nom générique avec le système et le
modèle dans les métadonnées du registre signé, visibles du service Cloud. Le nom personnalisé
reste intact. Si le libellé dépasse la limite de 80 octets du registre ou si le système ne fournit
pas de modèle, le portail des autres postes indique « Modèle indisponible ».

## Sécurité du compte

L’adresse actuelle figure dans le premier réglage. Le bouton « Modifier » lance une demande
de changement d’adresse auprès de Supabase Auth. Le premier code se saisit pour l’adresse
actuelle et le second pour la nouvelle. Le portail actualise aussi la barre latérale après
confirmation. Quitter la rubrique abandonne le parcours local. Les codes déjà envoyés restent
soumis aux délais d’expiration de Supabase.

Avant le déploiement, vérifier que **Secure email change** et la confirmation de l’adresse
sont activés dans Supabase Auth. Utiliser le [modèle de changement d’adresse](../supabase/templates/email_change.html)
dans *Change email address* avec des codes de six chiffres. Le [modèle Supabase](https://supabase.com/docs/guides/auth/auth-email-templates)
doit fournir `{{ .Token }}` dans chaque message. Tester les deux boîtes sur un compte de recette.
Cette configuration est indépendante de la récupération et de la confirmation d’inscription.

Le changement de mot de passe demande le mot de passe Cloud actuel, le nouveau à deux reprises
et, si la validation en deux étapes est activée, le code de l’application. La session issue de
cette nouvelle authentification remplace la précédente. Les autres appareils peuvent demander
une reconnexion. Le mot de passe maître du coffre reste inchangé.

Une fois la modification confirmée, Clave actualise le champ correspondant dans la fiche
« Clave » du compte. Pour un changement d’adresse, l’application recherche la fiche à partir
de l’ancienne adresse. La réinitialisation du mot de passe actualise également cette fiche.
Si le coffre est fermé pendant la récupération, ouvrez-le dans les dix minutes sur ce même
ordinateur. La fermeture de Clave ou l’ouverture d’un autre portail annule l’attente.
L’application ne crée pas de fiche lors d’un changement. En cas de doublon ou de site
incompatible, elle laisse les accès intacts et signale le problème dans le coffre.

La validation en deux étapes affiche « Activée » ou « Désactivée » après lecture du profil.
Pour l’activer, confirmez le mot de passe Cloud puis choisissez « Obtenir le code QR et la clé ».
Scannez le code QR ou collez la clé dans une application externe accessible sans ouvrir le
coffre. Saisissez ensuite le premier code à six chiffres sur le portail.
Si le navigateur bloque la copie, le portail sélectionne la clé pour une copie manuelle.

La désactivation demande le mot de passe Cloud et un code de l’application encore associée.
Sa confirmation efface la clé de double vérification de la fiche Clave active.
Elle suspend l’accès à la synchronisation et à la récupération dans Clave. Le coffre local
reste accessible. Réactiver la validation nécessite une nouvelle association.

Les nouvelles associations utilisent le libellé « Application d’authentification ».
Les anciens noms sont conservés. Si Clave génère déjà les codes, utilisez le coffre de
l’ancien ordinateur pour désactiver la validation, puis réactivez-la avec une application
externe avant de changer d’ordinateur. Quand plusieurs applications sont déjà associées,
le titulaire peut retirer les applications en trop avec le mot de passe Cloud et un code d’une
application qu’il conserve. Clave ne propose plus d’ajout dès la première association validée.

La configuration et le déverrouillage du coffre, le kit de secours et la vérification d’un nouvel
ordinateur restent dans l’application. Se connecter au portail ne déverrouille jamais le coffre.

## Vérification du changement d’adresse avec un compte réel

Le 29 décembre 2026, le portail embarqué a été testé avec Supabase Auth et deux alias distincts
de la même boîte Gmail. Après le courriel d’inscription, les deux messages de changement
d’adresse sont arrivés en boîte de réception avec des codes différents. Le premier code a laissé
l’adresse initiale en place. Le second a actualisé le profil. Une nouvelle connexion avec la
nouvelle adresse a retrouvé le même identifiant de compte. Le compte de test a ensuite été
supprimé. Ce contrôle ne mesure pas la livraison chez deux fournisseurs différents.

Le [test Rust](../src-tauri/src/cloud/tests/real_email.rs) lance le [parcours Chromium](../tools/testEmailChange.mjs)
sur le portail local compilé. Il utilise un répertoire temporaire, un trousseau en mémoire et
les requêtes Auth réelles. Il ne consulte pas le coffre et ne lance pas la synchronisation.
Il est ignoré lors des tests ordinaires car il crée un compte sur le projet configuré et envoie
trois courriels.

Pour le rejouer sur Windows, préparer deux alias inédits contrôlés par la personne chargée
du test, de la forme `nom+clave-abcdefgh1@exemple.fr` et `nom+clave-abcdefgh2@exemple.fr`.
Utiliser la configuration publique Supabase habituelle de Clave et Chromium de Playwright.
Depuis la racine du dépôt, dans PowerShell, exécuter les commandes suivantes.

```powershell
pnpm portail:build
$env:CLAVE_RECETTE_EMAIL = 'oui'
try {
    cargo test --manifest-path src-tauri/Cargo.toml --lib cloud::tests::real_email::portal_change_address -- --exact --ignored --nocapture --test-threads=1
} finally {
    Remove-Item Env:CLAVE_RECETTE_EMAIL
}
```

Le terminal masque les saisies. Fournir dans l’ordre les deux adresses, le code d’inscription,
le code de l’adresse actuelle et celui de la nouvelle adresse. Le mot de passe aléatoire reste
en mémoire le temps du parcours. La fin du test déconnecte le compte sans le supprimer.
Vérifier séparément le nettoyage de ce seul compte après l’essai.

## Fonctionnement local

- `pnpm demo:connexion` ouvre l’inscription réelle depuis l’application de développement
  ou la démarre au besoin. Vite transmet uniquement la demande d’ouverture. La session
  Cloud d’essai reste en mémoire et ne remplace pas celle du bureau. La case facultative
  utilise le même mécanisme d’enregistrement dans le coffre que l’inscription ordinaire.
  Les e-mails et les modifications de compte sont réels. « Terminer l’essai » ferme
  cette session sans supprimer le compte.
- `pnpm dev` compile le site avant de lancer Clave. La configuration publique Supabase habituelle
  de l’application est nécessaire. Le portail ouvert depuis « Gérer mon compte » est intégré
  à l’exécutable Rust. Après une modification du portail, arrêter puis relancer `pnpm dev`
  et ouvrir un nouvel onglet depuis Clave. Une compilation web seule ne change pas le site
  servi par une application déjà ouverte.
- `pnpm web:dev` puis `/?demo` permet d’essayer la navigation avec des données fictives. Utiliser
  uniquement des valeurs factices. Le parcours de démonstration simule la connexion et la déconnexion.
- `pnpm web:build` produit le site indépendant dans `dist/portail`. Le binaire Tauri embarque ses
  ressources, limitées à l’icône, un script et une feuille de style qui inclut les polices.
  Le serveur HTTP temporaire écoute uniquement sur `127.0.0.1`, sur un port attribué
  par le système. Il ne sert aucun fichier du coffre ni le reste de l’application.

Le lien ouvert par Clave contient dans son fragment un ticket aléatoire valable 60 secondes.
Le site efface le fragment de l’historique puis échange le ticket contre un nouvel identifiant
temporaire conservé en mémoire. L’API vérifie l’hôte, l’origine, la méthode, le type et la taille
du corps, l’identifiant et la liste des opérations autorisées. Le lien cesse de fonctionner au
retour à Clave, après 15 minutes, à l’ouverture d’un autre portail ou au verrouillage suivant.

Depuis l’application, le formulaire transmet les identifiants Cloud au service local de Clave. Le client Rust existant
contacte Supabase, lie le premier ordinateur à l’inscription et renouvelle la session. Les jetons
Supabase restent dans ce client. L’interface de bureau reçoit les changements d’état du compte.
Le portail n’accepte ni chemin de fichier, ni commande générique du coffre, ni URL de destination.
Le client Rust détermine la fiche à partir de l’adresse du compte authentifié ou de l’adresse
vérifiée pendant la récupération. Aucune fiche du coffre ne transite par le navigateur.

## Vérification anti-robot

Avec une clé de site configurée, le portail demande une preuve Cloudflare Turnstile pour
l’inscription, la connexion, la récupération et le renvoi du code. Supabase vérifie aussi
les reconnexions nécessaires aux changements de mot de passe et de double authentification.
Un échec, une annulation ou une expiration impose une nouvelle tentative. La vérification
des codes déjà envoyés et le renouvellement des sessions restent indépendants.

Depuis Clave, le navigateur charge le widget dans un cadre sur `http://localhost`, à un port temporaire.
En accès direct, le cadre est servi par `https://verification.clave.fr/turnstile`.
Le formulaire reste sur `127.0.0.1` ou `portail.clave.fr`. Le serveur refuse les commandes du
portail sur l’hôte du widget. La page vérifie la fenêtre et l’origine de chaque réponse.
Le script tiers ne reçoit ni mot de passe, ni ticket du portail, ni jeton de session.
Pour l’envoi d’un code de synchronisation ou la suppression du compte depuis le bureau,
une page indépendante s’ouvre dans le navigateur par défaut.

### Déploiement

1. Utiliser le widget Turnstile géré pour `localhost` et `verification.clave.fr`.
   Garder le widget sur une origine distincte du formulaire. Pour préparer le Worker
   `clave-verification`, exécuter `node tools/preparePortalVerification.mjs` avec la clé de
   site publique `CLAVE_TURNSTILE_SITE_KEY`. Passer le chemin renvoyé à `wrangler deploy -c`
   lors de la publication du cadre. Vérifier que seul le portail peut intégrer ce cadre.
2. À la compilation, définir **CLAVE_TURNSTILE_SITE_KEY** avec la clé de site publique
   du widget. Le workflow de publication exige la variable GitHub du même nom. En local,
   une compilation sans clé conserve le protocole précédent pour les projets sans CAPTCHA.
   Utiliser `CLAVE_CLOUD_RECOVERY_OTP=1` lorsque le modèle de récupération envoie le code e-mail.
3. Vérifier les parcours sur le portail compilé et déployer la version compatible avant
   de rendre la protection obligatoire. Si le site public est utilisé, republier ses
   ressources et ses en-têtes en même temps. Une ancienne application sans prise en charge
   de Turnstile ne pourra plus se connecter après activation.
4. Saisir la clé secrète du widget uniquement dans [Authentication › Attack Protection](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/auth/protection)
   avec le fournisseur Turnstile. Ne jamais la copier dans le dépôt, le client, le workflow
   ou une variable publique. [Supabase Auth](https://supabase.com/docs/guides/auth/auth-captcha)
   valide la preuve à usage unique. Ne pas la valider une seconde fois dans la passerelle.
5. Vérifier qu’une requête sans preuve est refusée et qu’une tentative légitime fonctionne
   pour chaque parcours. En cas de blocage des versions distribuées, désactiver le CAPTCHA
   côté Auth pendant la correction. La migration des clés API reste indépendante.

## Hébergement sur portail.clave.fr

Le Worker Cloudflare `clave-portail` sert [portail.clave.fr](https://portail.clave.fr/).
La distribution utilise cette adresse pour **Gérer mon compte**. Les compilations
locales gardent le portail embarqué par défaut. Si le navigateur bloque la liaison avec
Clave dès l’ouverture du site public, un message indique que la session reste limitée
au navigateur. Un refus explicite du ticket ou une coupure après l’ouverture de la
session ne déclenche pas ce changement. L’accès direct utilise Supabase Auth
avec une session indépendante de celle du bureau. Le navigateur conserve la connexion
pendant 30 jours à partir de la dernière vérification réussie. La déconnexion ferme
la session des onglets de ce navigateur. Une révocation ou la suppression des cookies
nécessite une nouvelle connexion.
La vérification par application reste obligatoire pour les comptes qui l’ont activée
et pour toute récupération de mot de passe. Le coffre reste inaccessible en accès direct.

Le navigateur envoie les identifiants et les codes directement à Supabase Auth. Après
validation, le Worker reçoit le jeton de renouvellement sur `POST /session`. Il contrôle
l’origine, renouvelle la session auprès de Supabase et vérifie le compte, ses facteurs
et le niveau d’authentification. Seul le cookie `__Host-clave-session` conserve le nouveau
jeton avec les attributs `HttpOnly`, `Secure` et `SameSite=Strict`. La réponse JSON contient
l’adresse, la miniature et les noms des applications vérifiées. Les onglets coordonnent
le renouvellement et demandent une nouvelle vérification à la déconnexion.

Le mode public suppose la maîtrise du domaine et de la zone DNS. Le site doit être hébergé sur
une origine dédiée, sans scripts tiers ni outils d’analyse. Sa distribution fait partie du
périmètre de confiance de Clave. Pour gérer les ordinateurs, ouvrir le portail depuis Clave
sur le même ordinateur et autoriser l’accès au réseau local si le navigateur le demande.

1. Définir `CLAVE_PORTAIL_PUBLIC=1` et `CLAVE_SUPABASE_PUBLISHABLE_KEY` avec la clé
   publiable du projet pour la compilation publique. Construire avec `pnpm portail:build`.
   Vérifier le paquet avec
   `cloudflare-worker/node_modules/.bin/wrangler deploy --dry-run -c src/portail/wrangler.jsonc --var "CLAVE_SUPABASE_PUBLISHABLE_KEY:$env:CLAVE_SUPABASE_PUBLISHABLE_KEY"`
   dans PowerShell. Le Worker utilise la même clé publique que le navigateur.
2. Pour une publication autorisée, déployer avec cette même configuration sans `--dry-run`.
   [Les en-têtes de sécurité](https://developers.cloudflare.com/workers/static-assets/headers/)
   sont définis dans `src/portail/static/_headers`. Vérifier HTTPS et les en-têtes sur l’origine
   publiée avant d’activer le domaine dans Clave.
3. Vérifier la règle Cloudflare « Rediriger le portail Clave vers HTTPS » dans la zone
   `clave.fr`. Elle redirige uniquement `http://portail.clave.fr/*` vers
   `https://portail.clave.fr/${1}` avec le statut 301 et conserve les paramètres.
   Elle est gérée indépendamment de Wrangler.
4. Pour tester **Gérer mon compte** en ligne depuis les sources, définir `CLAVE_PORTAIL_PUBLIC=1`
   à la compilation de l’application. Aucune autre origine distante n’est acceptée.
   Reconstruire sans cette variable pour retrouver le site embarqué.

Le Worker sert les fichiers du site et traite uniquement la route de session. Seule l’ouverture depuis l’application utilise le
service local temporaire. La session du navigateur ne permet ni d’associer un ordinateur ni de
modifier ses droits.
