// Démonstration Vite uniquement. N’envoie aucun identifiant au coffre simulé.
export function demoPortal(params) {
  const channel = new BroadcastChannel('clave-demo-' + params.get('demo'))
  let status = params.has('connected') ? 'connecte_persistant' : 'deconnecte'
  let email = 'demo@example.invalid'
  let app = 'Google Authenticator'
  let computers = [
    { nom: 'Premier ordinateur', modele: 'Dell XPS 13 9310', systeme: 'windows', principal: true, courant: true, depuis: 1796000000, derniere: 1798500000 },
    { nom: 'Ordinateur associé', modele: 'Apple MacBookPro18,3', systeme: 'macos', principal: false, courant: false, depuis: 1797500000, derniere: 1798400000, cible: 'mac' },
  ]
  // Seul le rôle fictif du Mac est partagé entre les ouvertures de cette démo.
  const key = 'clave-demo-ordinateur-' + params.get('demo')
  function refresh() {
    const role = localStorage.getItem(key)
    if (role === 'revoquer') computers = computers.filter(pc => pc.courant)
    else for (const pc of computers) if (!pc.courant) pc.principal = role === 'promouvoir'
  }
  let pending = null
  function verify(code) {
    if (code !== '123456') throw 'Utilisez le code de démonstration 123456.'
  }
  return async (command, args) => {
    switch (command) {
      case 'statut_cloud': return args?.synchronisation ? (app ? 'actif' : 'facteur_requis') : status
      case 'profil_cloud': return { profil: { email, photo: localStorage.getItem('clave-profile-photo-demo') || '' } }
      case 'lister_appareils_cloud': return { appareils: app ? [{ id: 'demo', name: app }] : [] }
      case 'demander_recuperation_cloud':
        pending = { phase: 'email', until: Date.now() + 3_600_000 }
        return 'code_recuperation'
      case 'verifier_recuperation_cloud':
        if (pending?.phase !== 'email' || Date.now() >= pending.until) throw 'Code expiré.'
        verify(args.code)
        pending = { phase: 'recovery' }
        return app ? { totp_recuperation: [{ id: 'demo', name: app }] } : 'sans_facteur'
      case 'verifier_totp_cloud':
        if (args.facteur !== 'demo' || !app) throw 'Application inconnue.'
        verify(args.code)
        if (pending?.phase === 'recovery') {
          pending = { phase: 'password' }
          return 'nouveau_mot_de_passe'
        }
        if (pending?.phase !== 'login') throw 'Étape expirée.'
        pending = null
        status = 'connecte_persistant'
        channel.postMessage(status)
        return status
      case 'reinitialiser_mot_de_passe_cloud':
        if (pending?.phase !== 'password') throw 'Vérification requise.'
        pending = null
        return 'mot_de_passe_modifie'
      case 'modifier_adresse_cloud':
        pending = { email: args.email, confirmed: false }
        return 'code_adresse_actuelle'
      case 'confirmer_adresse_cloud':
        verify(args.code)
        if (!pending?.email) throw 'Demande expirée.'
        if (!pending.confirmed) {
          pending.confirmed = true
          return 'code_nouvelle_adresse'
        }
        email = pending.email
        pending = null
        return { adresse_modifiee: { email } }
      case 'modifier_mot_de_passe_cloud':
        if (app) verify(args.code)
        return status
      case 'retirer_appareil_cloud':
      case 'desactiver_validation_cloud':
        verify(args.code)
        app = null
        return status
      case 'associer_appareil_cloud':
        if (app) throw 'Une application est déjà associée.'
        pending = { app: 'Application d’authentification' }
        return { demoAssociation: true }
      case 'afficher_uri_cloud':
        if (!pending?.app) throw 'Demande expirée.'
        return { uri: 'otpauth://totp/DEMO?secret=JBSWY3DPEHPK3PXP' }
      case 'activer_appareil_cloud':
        verify(args.code)
        if (!pending?.app) throw 'Demande expirée.'
        app = pending.app
        pending = null
        return status
      case 'annuler_verification_cloud':
        pending = null
        return status
      case 'lister_ordinateurs_cloud':
        refresh()
        return { ordinateurs: { etat: 'autorise', liste: structuredClone(computers) } }
      case 'modifier_ordinateur_cloud':
        refresh()
        if (!app || !computers.some(pc => !pc.courant && pc.cible === args.cible)
          || !['revoquer', 'promouvoir', 'retrograder'].includes(args.decision)) throw 'Action indisponible.'
        localStorage.setItem(key, args.decision)
        refresh()
        return { ordinateurs: { etat: 'modifie', liste: [] } }
      case 'creer_compte_cloud':
        pending = { email: args.email, save: args.enregistrer }
        return 'confirmation'
      case 'renvoyer_code_cloud': return 'confirmation'
      case 'confirmer_email_cloud': {
        verify(args.code)
        if (!pending?.email) throw 'Demande expirée.'
        email = pending.email
        const save = pending.save
        pending = null
        app = null
        status = 'connecte_persistant'
        channel.postMessage(status)
        return save ? { inscription: { session: status, acces: 'enregistre' } } : status
      }
      case 'supprimer_compte_cloud':
        if (args.motDePasseCloud !== 'demo-clave') throw 'Mot de passe de démonstration attendu : demo-clave.'
        pending = null
        status = 'deconnecte'
        channel.postMessage(status)
        return status
      case 'connecter_cloud':
      case 'deconnecter_cloud':
        if (command === 'connecter_cloud' && app) {
          pending = { phase: 'login' }
          return { totp_connexion: [{ id: 'demo', name: app }] }
        }
        pending = null
        status = command === 'connecter_cloud' ? 'connecte_persistant' : 'deconnecte'
        channel.postMessage(status)
        return status
      case 'retour': channel.close(); window.close(); return
      default: throw 'Cette action nécessite l’application de bureau.'
    }
  }
}
