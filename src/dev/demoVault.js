// Simulation réservée aux données fictives de la démo et des tests Playwright.
export function demoVault(invoke) {
  let records = new Map()
  const tags = new Set()
  const tagColors = new Map()
  let pairing = ''
  let batch = []
  let checkedAt = 0
  function breachReport(mode) {
    const now = Math.floor(Date.now() / 1000)
    if (mode !== 'cache') checkedAt = now
    const valid = checkedAt > 0 && now - checkedAt < 86400
    const passwords = new Set([...records.values()].map(entry => entry.mdp).filter(Boolean))
    const compromised = [...records].filter(([, entry]) => entry.mdp === 'password')
      .map(([reference]) => ({ reference, count: 9_659_365 }))
    return {
      compromised: valid ? compromised : [], checked: valid ? passwords.size : 0,
      missing: valid ? 0 : passwords.size, checkedAt, expiresAt: valid ? checkedAt + 86400 : null,
    }
  }
  const summary = ({ mdp, notes, totp_secret, ...meta }, reference) => ({
    ...meta, reference, has_password: !!mdp, has_notes: !!notes, has_totp: !!totp_secret,
  })
  function project(vault) {
    records = new Map()
    return Object.fromEntries(Object.entries(vault).map(([category, entries]) => [category, entries.map((entry, index) => {
      const ref = entry.identity ? JSON.stringify([category, index, entry.identity]) : JSON.stringify([category, index])
      records.set(ref, entry)
      for (const tag of entry.tags || []) tags.add(tag)
      return summary(entry, ref)
    })]))
  }
  function snapshot(vault) {
    return { categories: project(vault), tags: [...tags].sort(), tagColors: Object.fromEntries(tagColors) }
  }
  function analysis() {
    const indicators = {}
    const pairs = []
    const domain = e => (e.site || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]
    const rows = [...records]
    let alerts = 0
    rows.forEach(([ref, entry], i) => {
      const weak = (entry.mdp || '').length < 10
      const reused = rows.some(([key, e]) => key !== ref && e.mdp === entry.mdp)
      const stale = entry.updated_at > 0 && entry.updated_at < Date.now() / 1000 - 90 * 86400
      indicators[ref] = { level: weak ? 'weak' : 'strong', label: weak ? 'Faible' : 'Fort', score: weak ? 24 : 78, reused, stale }
      alerts += Number(weak) + Number(reused) + Number(stale)
      for (const [keep, e] of rows.slice(0, i)) {
        if (domain(e) && domain(e) === domain(entry) && e.email.toLowerCase() === entry.email.toLowerCase()) {
          pairs.push({ keep, drop: ref, domain: domain(e), password_differs: e.mdp !== entry.mdp, notes_differ: e.notes !== entry.notes, totp_differs: e.totp_secret !== entry.totp_secret })
        }
      }
    })
    return { indicators, pairs, alerts, score: alerts ? 65 : 100, label: alerts ? 'Moyen' : 'Très bon' }
  }
  return async (command, args = {}) => {
    const entry = records.get(args.cible?.reference)
    if (args.cible && !entry) throw new Error('Accès indisponible.')
    if (command === 'generer_codes_totp') {
      return Promise.all(args.cibles.map(async cible => {
        if (!records.has(cible.reference)) return null
        try { return await invoke('generer_totp', { cible }) } catch { return null }
      }))
    }
    if (command === 'annuler_import' || command === 'lock') batch = []
    if (command === 'creer_etiquette') {
      if (tags.has(args.nom)) throw new Error('Cette étiquette existe déjà.')
      tags.add(args.nom)
      if (args.couleur) tagColors.set(args.nom, args.couleur)
      return snapshot(await invoke('charger'))
    }
    const result = await invoke(command, command === 'importer_selection'
      ? { entries: args.entries.map(({ index }) => batch[index]) } : args)
    switch (command) {
      case 'lock': pairing = ''; records.clear(); return result
      case 'autofill_status':
      case 'set_autofill_enabled':
      case 'set_desktop_autofill_enabled':
      case 'rotate_autofill_token': {
        if (!result) return result
        const { token, ...status } = result
        pairing = token || ''
        return { ...status, tokenPreview: pairing ? pairing.slice(0, 6) + '••••••••' + pairing.slice(-4) : '' }
      }
      case 'copier_code_liaison': return window.__TAURI__.clipboardManager.writeText(pairing)
      case 'definir_favori':
      case 'supprimer_categorie':
        return result && project(result)
      case 'modifier_etiquette': {
        tags.delete(args.etiquette)
        tagColors.delete(args.etiquette)
        if (args.nouveauNom && !tags.has(args.nouveauNom)) {
          tags.add(args.nouveauNom)
          if (args.couleur) tagColors.set(args.nouveauNom, args.couleur)
        }
        return snapshot(result)
      }
      case 'charger':
        return snapshot(result)
      case 'restaurer_historique':
      case 'restaurer_corbeille':
      case 'supprimer_acces':
      case 'fusionner_doublons':
      case 'importer_selection':
        if (command === 'importer_selection') batch = []
        return project(result)
      case 'charger_historique':
      case 'charger_corbeille': {
        const activity = ({ categorie, timestamp, entry, index }) => ({ categorie, timestamp, plateforme: entry.plateforme, index })
        return result.map(row => row.groupe
          ? { groupe: row.groupe, categorie: row.categorie, timestamp: row.timestamp, entries: row.entries.map(activity) }
          : activity(row))
      }
      case 'previsualiser_import':
        if (!result) return null
        batch = result
        return { lot: 'demo', ignored: 0, entries: result.map(({ categorie, plateforme, email, site }, index) => ({ categorie, plateforme, email, site, lot: 'demo', index })) }
      case 'analyser_coffre': return analysis()
      case 'verifier_fuites': return result ?? breachReport(args.mode)
      case 'consulter_mot_de_passe': return entry.mdp
      case 'consulter_cle_totp': return entry.totp_secret
      case 'consulter_notes': return entry.notes
      case 'copier_mot_de_passe': return window.__TAURI__.clipboardManager.writeText(entry.mdp)
      case 'copier_texte': return window.__TAURI__.clipboardManager.writeText(args.texte)
      case 'copier_totp': {
        const { code, remaining } = await invoke('generer_totp', args)
        await window.__TAURI__.clipboardManager.writeText(code)
        return remaining
      }
      default: return result
    }
  }
}
