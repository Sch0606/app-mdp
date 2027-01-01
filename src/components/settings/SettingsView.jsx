import { MIN_NEW_PASSWORD_LENGTH, validNewPassword } from '../../lib/security.js'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowLeft, BookOpen, CloudDownload, Copy, Download, Fingerprint, FileText, Globe2, Info, Keyboard, LifeBuoy, Link2, LockKeyhole, MonitorCog, RefreshCw, Shield, Sparkles, Upload } from '../ui/icons.js'
import { useState } from 'react'
import { motionProps, spring } from '../../motion/presets.js'
import { DelaySelector } from './DelaySelector.jsx'
import { DesktopAutofillSettings } from './DesktopAutofillSettings.jsx'
import { ExtensionGuide } from './ExtensionGuide.jsx'
import { CloudSync } from '../cloud/CloudSync.jsx'
import { CloudBackups } from '../cloud/CloudBackups.jsx'
import { ReleaseNotes } from '../overlays/ReleaseNotes.jsx'
import { Switch } from '../ui/index.js'
import { displayHotkey, isMac } from '../../lib/hotkeys.js'
import { biometryMethodTitle } from '../../lib/biometry.js'

const sections = [
  ['security', 'Sécurité', Shield],
  ['interface', 'Interface', MonitorCog],
  ['autofill', 'Remplissage', Sparkles],
  ['sync', 'Synchronisation', RefreshCw],
  ['backup', 'Sauvegarde', CloudDownload],
  ['sharing', 'Partage', Link2],
  ['shortcuts', 'Raccourcis', Keyboard],
  ['about', 'À propos', Info],
]

const lockOptions = [
  { value: 0, label: 'Jamais' },
  { value: 60000, label: '1 min' },
  { value: 300000, label: '5 min' },
  { value: 600000, label: '10 min' },
  { value: 1800000, label: '30 min' },
]

const clipboardOptions = [
  { value: 0, label: 'Jamais' },
  { value: 30000, label: '30 s' },
  { value: 60000, label: '1 min' },
  { value: 120000, label: '2 min' },
]

const importTypes = [
  {
    icon: Download,
    title: 'Créer une sauvegarde',
    text: 'Enregistre tous vos accès dans un fichier protégé par un mot de passe. Utile pour garder une copie ou changer d’ordinateur.',
  },
  {
    icon: Upload,
    title: 'Importer une sauvegarde',
    text: 'Ajoute les accès d’une sauvegarde Clave, sans effacer ceux déjà présents ni créer de doublons. Il faut le mot de passe choisi lors de sa création.',
  },
  {
    icon: Globe2,
    title: 'Importer depuis un navigateur ou une autre application',
    text: 'Récupère les mots de passe enregistrés dans Chrome, Edge, Firefox ou Safari, ou dans 1Password, LastPass, Bitwarden ou KeePass. Les dossiers deviennent des catégories.',
  },
]

const browserImportSteps = [
  'Dans votre navigateur, ouvrez la page des mots de passe enregistrés (dans ses paramètres).',
  'Choisissez « Exporter les mots de passe » : le navigateur les enregistre dans un fichier.',
  'Dans Clave, cliquez sur « Depuis un navigateur ou une application » et choisissez ce fichier.',
  'Vérifiez la liste affichée, décochez ce que vous ne voulez pas garder, puis validez.',
  'Supprimez ensuite le fichier : vos mots de passe y sont lisibles par n’importe qui.',
]

const managerFormats = [
  ['Bitwarden', 'Outils › Exporter › format .json (non chiffré) ou .csv'],
  ['KeePass / KeePassXC', 'Fichier › Exporter › KeePass XML (2.x)'],
  ['1Password', 'Fichier › Exporter › format CSV'],
  ['LastPass', 'Options avancées › Exporter › fichier CSV'],
]

export function SettingsView({ setupPending = false, cloudSync, initialSection = 'security', preferences, darkMode = preferences.darkMode, biometry, autofill, systemLock, screenProtection, kitStatus, recoveryConfigured, updates, onClose, onPreference, onAction }) {
  const reduced = useReducedMotion()
  const { release, status, available, busy, restartRequired } = updates
  const [section, setSection] = useState(initialSection === 'extension' ? 'autofill' : initialSection)
  const [passwords, setPasswords] = useState({ old: '', next: '', confirm: '' })
  const [recoveryPassword, setRecoveryPassword] = useState('')
  const [shareServer, setShareServer] = useState(preferences.shareServer)
  const selectedIndex = sections.findIndex(([value]) => value === section)
  const authMethod = biometryMethodTitle(biometry.biometryType)

  async function submitPassword(event) {
    event.preventDefault()
    if (!validNewPassword(passwords.next)) return
    if (passwords.next !== passwords.confirm) {
      onAction('feedback', 'Les deux nouveaux mots de passe ne correspondent pas.')
      return
    }
    const kit = event.currentTarget.elements.kit
    const cleRecuperation = kit?.value || ''
    if (kit) kit.value = ''
    setPasswords({ old: '', next: '', confirm: '' })
    await onAction('change-password', { ...passwords, cleRecuperation })
  }

  function submitBiometry(event) {
    event.preventDefault()
    const form = event.currentTarget
    const password = form.elements.master.value
    const cleRecuperation = form.elements.kit?.value || ''
    form.reset()
    onAction(biometry.isEnabled ? 'disable-biometry' : 'enable-biometry', { password, cleRecuperation })
  }

  async function submitRecoveryKit(event) {
    event.preventDefault()
    if (!recoveryPassword) return
    setRecoveryPassword('')
    await onAction('create-recovery-kit', recoveryPassword)
  }

  function submitShareServer(event) {
    event.preventDefault()
    const value = shareServer.trim().replace(/\/+$/, '')
    if (value && !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(value)) {
      onAction('feedback', 'Utilisez une adresse HTTPS (ou un serveur local).')
      return
    }
    setShareServer(value)
    onPreference('shareServer', value)
    onAction('feedback', value ? 'Serveur de partage enregistré.' : 'Adresse effacée : saisissez-en une ou décochez « Utiliser mon propre serveur ».')
  }

  return (
    <motion.main className="settings-page" id="settings-page" aria-label="Paramètres" {...motionProps(reduced)}>
      <header className="settings-page-header">
        <button className="secondary-button" id="close-settings" type="button" onClick={onClose}><ArrowLeft size={17} /> Retour au coffre</button>
        <div><p className="eyebrow">Réglages de cet appareil</p><h1>Paramètres</h1></div>
        <button className="primary-button settings-lock" id="settings-lock-now" type="button" onClick={() => onAction('lock')}><LockKeyhole size={16} /> Verrouiller</button>
      </header>

      <div id="task-slot" className="task-slot settings-task-slot" />

      <div className="settings-shell">
        <nav className="settings-nav" aria-label="Sections des paramètres" style={{ '--selected-index': selectedIndex }}>
          {sections.map(([value, label, Icon]) => {
            const active = value === section
            return (
              <button key={value} className={active ? 'active' : ''} type="button" data-settings-section={value} aria-selected={active} onClick={() => {
                if (!active) {
                  setPasswords({ old: '', next: '', confirm: '' })
                  setRecoveryPassword('')
                  setSection(value)
                }
              }}>
                {active && <motion.span className="settings-nav-indicator" layoutId="settings-nav-indicator" transition={spring} />}
                <Icon size={17} /><span>{label}</span>
              </button>
            )
          })}
        </nav>

        <div className="settings-layout">
          <AnimatePresence mode="wait">
            <motion.section key={section} className="settings-panel" data-settings-panel={section} {...motionProps(reduced)}>
              {section === 'security' && (
                <>
                  <article className="settings-card">
                    <div><p className="section-label">Verrouillage</p><h2>Protection automatique</h2></div>
                    <fieldset className="settings-field" id="auto-lock-delay">
                      <legend>Verrouiller si je n’utilise pas Clave pendant</legend>
                      <DelaySelector ariaLabel="Délai de verrouillage automatique" name="auto-lock-delay" className="auto-lock-options" value={preferences.autoLockDelay} options={lockOptions} onChange={(value) => onPreference('autoLockDelay', value)} />
                    </fieldset>
                    <fieldset className="settings-field" id="clipboard-clear-delay">
                      <legend>Effacer un mot de passe copié après</legend>
                      <DelaySelector ariaLabel="Délai d’effacement du presse-papiers" name="clipboard-clear-delay" className="clipboard-delay-options" value={preferences.clipboardDelay} options={clipboardOptions} onChange={(value) => onPreference('clipboardDelay', value)} />
                    </fieldset>
                    <div className="settings-switch"><label htmlFor="toggle-lock-on-session"><strong>Quand je verrouille l’ordinateur</strong><small>{systemLock.supported ? `Le coffre se ferme aussi quand vous verrouillez l’ordinateur (${isMac ? '⌃⌘Q' : 'Win+L'})` : 'Non disponible sur ce système'}</small></label><Switch id="toggle-lock-on-session" checked={systemLock.onSessionLock} disabled={!systemLock.supported} onChange={(checked) => onAction('set-system-lock', { ...systemLock, onSessionLock: checked })} /></div>
                    <div className="settings-switch"><label htmlFor="toggle-lock-on-sleep"><strong>Quand l’ordinateur se met en veille</strong><small>{systemLock.supported ? isMac ? 'Le coffre se ferme en cas de veille ou quand vous rabattez l’écran' : 'Le coffre se ferme en cas de veille ou quand vous rabattez l’écran' : 'Non disponible sur ce système'}</small></label><Switch id="toggle-lock-on-sleep" checked={systemLock.onSleep} disabled={!systemLock.supported} onChange={(checked) => onAction('set-system-lock', { ...systemLock, onSleep: checked })} /></div>
                    <div className="settings-switch"><label htmlFor="toggle-screen-protection"><strong>Cacher Clave sur les captures d’écran</strong><small>{screenProtection?.supported ? 'Clave apparaît en noir sur les captures et les partages d’écran (Discord, Teams, Zoom). Désactivez-le pour filmer votre écran.' : 'Non disponible sur ce système'}</small></label><Switch id="toggle-screen-protection" checked={Boolean(screenProtection?.enabled)} disabled={!screenProtection?.supported} onChange={(checked) => onAction('set-screen-protection', checked)} /></div>
                  </article>

                  <form className="settings-card" id="recovery-kit-form" onSubmit={submitRecoveryKit}>
                    <div><p className="section-label">Récupération</p><h2>Kit de secours</h2></div>
                    <div className="biometry-setting">
                      <span className="settings-icon"><LifeBuoy size={20} /></span>
                      <span>
                        <strong id="recovery-kit-status">{recoveryConfigured ? 'Clé de récupération active' : 'Aucune clé de récupération'}</strong>
                        {kitStatus?.id && <small>Numéro actif · {kitStatus.id}</small>}
                        {kitStatus?.warning && <small role="alert">{kitStatus.warning}</small>}
                        <small>{recoveryConfigured ? 'L’ancien kit reste actif jusqu’à l’activation du nouveau.' : 'Sans elle, si vous oubliez votre mot de passe maître, vos accès sont perdus.'}</small>
                        <small>Le PDF contient votre clé secrète. Vérifiez que le dossier Téléchargements est privé et non synchronisé avant de continuer.</small>
                      </span>
                    </div>
                    <label className="settings-field"><span>Mot de passe maître</span><input id="recovery-kit-password" type="password" value={recoveryPassword} onChange={(event) => setRecoveryPassword(event.target.value)} autoComplete="current-password" /></label>
                    <button className={recoveryConfigured ? 'secondary-button' : 'primary-button'} id="create-recovery-kit" type="submit" disabled={!recoveryPassword}>
                      {recoveryConfigured ? 'Télécharger un nouveau kit' : 'Télécharger le kit de secours'}
                    </button>
                  </form>

                  <form className="settings-card" onSubmit={submitBiometry}>
                    <div><p className="section-label">Déverrouillage rapide</p><h2>{authMethod}</h2></div>
                    <div className="biometry-setting">
                      <span className="settings-icon"><Fingerprint size={20} /></span>
                      <span><strong>{biometry.isEnabled ? 'Déverrouillage rapide activé' : biometry.isAvailable ? 'Déverrouillage rapide disponible' : 'Déverrouillage rapide indisponible'}</strong><small>{!biometry.isAvailable && biometry.error ? biometry.error : biometry.biometryType && biometry.biometryType !== 'None' ? authMethod : 'Cet appareil'}</small></span>
                    </div>
                    {(biometry.isAvailable || biometry.isEnabled) && <>
                      <label className="settings-field"><span>Mot de passe maître</span><input id="biometry-master" name="master" required type="password" autoComplete="current-password" /></label>
                      {(biometry.isEnabled ? recoveryConfigured : biometry.needsKit) && <label className="settings-field"><span>Clé du kit actuel à conserver</span><input id="biometry-kit" name="kit" required type="password" autoComplete="off" /></label>}
                      <small>Cette opération renouvelle la clé du coffre et le verrouille. Si le kit est perdu, créez-en un nouveau avant de continuer. Le format v5 exige une version compatible de Clave. Il faudra réassocier l’extension.</small>
                      <div className="settings-actions">
                        {biometry.isEnabled
                          ? <button className="secondary-button" id="disable-biometry" type="submit">Désactiver</button>
                          : <button className="primary-button" id="enable-biometry" type="submit">Activer</button>}
                      </div>
                    </>}
                  </form>

                  <form className="settings-card change-password-card" id="change-master-form" onSubmit={submitPassword}>
                    <div><p className="section-label">Mot de passe maître</p><h2>Changer le mot de passe</h2></div>
                    <label className="settings-field"><span>Mot de passe actuel</span><input type="password" value={passwords.old} onChange={(event) => setPasswords((current) => ({ ...current, old: event.target.value }))} autoComplete="current-password" /></label>
                    {recoveryConfigured && <label className="settings-field"><span>Clé du kit actuel à conserver</span><input id="change-master-kit" name="kit" required type="password" autoComplete="off" /></label>}
                    <small>Le coffre sera verrouillé et le déverrouillage rapide désactivé. Si le kit est perdu, créez-en un nouveau avant de continuer. Le format v5 exige une version compatible de Clave. Il faudra réassocier l’extension.</small>
                    <label className="settings-field"><span>Nouveau mot de passe</span><input type="password" placeholder={`${MIN_NEW_PASSWORD_LENGTH} caractères minimum`} value={passwords.next} onChange={(event) => setPasswords((current) => ({ ...current, next: event.target.value }))} minLength={MIN_NEW_PASSWORD_LENGTH} autoComplete="new-password" /></label>
                    <label className="settings-field"><span>Confirmer</span><input type="password" value={passwords.confirm} onChange={(event) => setPasswords((current) => ({ ...current, confirm: event.target.value }))} minLength={MIN_NEW_PASSWORD_LENGTH} autoComplete="new-password" /></label>
                    <button className="secondary-button" type="submit" disabled={!passwords.old || !validNewPassword(passwords.next)}>Enregistrer le mot de passe</button>
                  </form>
                </>
              )}

              {section === 'interface' && (
                <article className="settings-card settings-card-wide">
                  <div><p className="section-label">Interface</p><h2>Affichage</h2></div>
                  <div className="settings-switch"><label htmlFor="toggle-toolbar-lock"><strong>Bouton cadenas</strong><small>Afficher un bouton pour verrouiller à côté de « Ajouter un identifiant »</small></label><Switch id="toggle-toolbar-lock" checked={preferences.showToolbarLock} onChange={(checked) => onPreference('showToolbarLock', checked)} /></div>
                  <div className="settings-switch"><label htmlFor="toggle-auto-theme"><strong>Mode automatique</strong><small>Thème clair le jour, sombre la nuit (de 19 h à 7 h)</small></label><Switch id="toggle-auto-theme" checked={preferences.autoTheme} onChange={(checked) => onPreference('autoTheme', checked)} /></div>
                  <div className="settings-switch"><label htmlFor="toggle-dark-mode"><strong>Mode sombre</strong><small>{preferences.autoTheme ? 'Réglé par le mode automatique' : 'Fond sombre, plus reposant pour les yeux le soir'}</small></label><Switch id="toggle-dark-mode" checked={darkMode} disabled={preferences.autoTheme} onChange={(checked) => onPreference('darkMode', checked)} /></div>
                </article>
              )}

              {section === 'autofill' && (
                <>
                  <DesktopAutofillSettings autofill={autofill} onAction={onAction} />
                  <article className="settings-card settings-card-wide autofill-settings">
                    <div className="autofill-heading">
                      <div><p className="section-label">Dans le navigateur</p><h2>Extension Clave</h2></div>
                      <span className={`service-status ${autofill.running ? 'ready' : 'offline'}`}>
                        {autofill.running ? 'Prêt' : 'Indisponible pour le moment'}
                      </span>
                    </div>
                    <p className="settings-copy">Avec l’extension Clave pour Chrome ou Edge, vos identifiants se remplissent sur les pages de connexion. Clave vérifie d’abord votre identité : {biometry.isAvailable && biometry.isEnabled ? 'par déverrouillage rapide' : 'avec votre mot de passe maître'}. La vérification reste valable 5 minutes, ou jusqu’au verrouillage.</p>
                    <div className="settings-switch"><label htmlFor="toggle-autofill"><strong>Autoriser l’extension Clave</strong><small>Le navigateur peut demander vos identifiants à Clave sur cet ordinateur</small></label><Switch id="toggle-autofill" checked={autofill.enabled} disabled={!autofill.running} onChange={(checked) => onAction('set-autofill-enabled', checked)} /></div>
                    <div className="pairing-panel">
                      <div>
                        <span>Code de liaison</span>
                        <code>{autofill.tokenPreview || 'Indisponible'}</code>
                        <small>Ce code relie l’extension à Clave. Ne le donnez à personne.</small>
                      </div>
                      <div className="settings-actions">
                        <button className="secondary-button" id="copy-autofill-token" type="button" disabled={!autofill.tokenPreview} onClick={() => onAction('copy-autofill-token')}><Copy size={15} /> Copier</button>
                        <button className="text-button" id="rotate-autofill-token" type="button" disabled={!autofill.tokenPreview} onClick={() => onAction('rotate-autofill-token')}><RefreshCw size={15} /> Renouveler</button>
                      </div>
                    </div>
                  </article>
                  <ExtensionGuide autofill={autofill} focused={initialSection === 'extension'} onAction={onAction} />
                </>
              )}

              {section === 'sync' && <CloudSync {...cloudSync} />}
              {section === 'backup' && (
                <article className="settings-card settings-card-wide">
                  <div><p className="section-label">Sauvegarde</p><h2>Sauvegarder et importer</h2></div>
                  <p className="settings-copy">Gardez une copie de vos accès dans un fichier protégé, ou récupérez ceux enregistrés dans votre navigateur.</p>
                  <div className="settings-actions">
                    <button className="secondary-button" id="settings-export-vault" type="button" onClick={() => onAction('export')}><Download size={16} /> Créer une sauvegarde</button>
                    <button className="secondary-button" id="settings-import-vault" type="button" onClick={() => onAction('import')}><Upload size={16} /> Importer une sauvegarde</button>
                    <button className="secondary-button" id="settings-import-browser" type="button" onClick={() => onAction('browser-import')}><Upload size={16} /> Depuis un navigateur ou une application</button>
                  </div>
                  {cloudSync?.report?.actif && <CloudBackups {...cloudSync} />}
                  <div className="import-tutorial" aria-labelledby="import-tutorial-title">
                    <div className="import-tutorial-header">
                      <span className="settings-icon"><BookOpen size={19} /></span>
                      <span>
                        <h3 id="import-tutorial-title">Quel bouton choisir ?</h3>
                        <p>Cela dépend d’où viennent vos mots de passe.</p>
                      </span>
                    </div>
                    <div className="import-type-grid">
                      {importTypes.map(({ icon: Icon, title, text }) => (
                        <section className="import-type-card" key={title}>
                          <Icon size={16} />
                          <strong>{title}</strong>
                          <p>{text}</p>
                        </section>
                      ))}
                    </div>
                    <div className="browser-import-guide">
                      <div>
                        <p className="section-label">Guide rapide</p>
                        <h4>Importer depuis un navigateur web</h4>
                      </div>
                      <ol>
                        {browserImportSteps.map((step) => <li key={step}>{step}</li>)}
                      </ol>
                      <p className="import-warning"><FileText size={15} /> Le fichier créé par le navigateur n’est pas protégé. Supprimez-le dès l’import terminé.</p>
                    </div>
                    <div className="browser-import-guide">
                      <div>
                        <p className="section-label">Autres applications</p>
                        <h4>Où trouver l’export</h4>
                      </div>
                      <dl className="manager-formats">
                        {managerFormats.map(([name, path]) => <div key={name}><dt>{name}</dt><dd>{path}</dd></div>)}
                      </dl>
                      <p className="settings-copy">Les dossiers deviennent des catégories ; les codes de double vérification et les étiquettes sont conservés.</p>
                    </div>
                    <div className="import-help-links">
                      <a href="https://support.google.com/chrome/answer/95606" target="_blank" rel="noreferrer">Chrome</a>
                      <a href="https://support.microsoft.com/microsoft-edge/save-or-forget-passwords-in-microsoft-edge-b4beecb0-fc9a-4dd3-bae4-8f77a20c6bb0" target="_blank" rel="noreferrer">Edge</a>
                      <a href="https://support.mozilla.org/kb/export-login-data-firefox" target="_blank" rel="noreferrer">Firefox</a>
                      <a href="https://support.apple.com/guide/safari/passwords-sfri40599/mac" target="_blank" rel="noreferrer">Safari</a>
                      <a href="https://bitwarden.com/help/export-your-data/" target="_blank" rel="noreferrer">Bitwarden</a>
                      <a href="https://support.1password.com/export/" target="_blank" rel="noreferrer">1Password</a>
                      <a href="https://keepassxc.org/docs/KeePassXC_UserGuide" target="_blank" rel="noreferrer">KeePassXC</a>
                      <a href="https://support.dashlane.com/hc/articles/202625092" target="_blank" rel="noreferrer">Dashlane</a>
                    </div>
                  </div>
                </article>
              )}

              {section === 'sharing' && (
                <article className="settings-card settings-card-wide">
                  <div><p className="section-label">Partage par lien</p><h2>Comment fonctionne le partage</h2></div>
                  <p className="settings-copy">Quand vous partagez un accès, Clave crée un lien qui ne s’ouvre qu’une seule fois. Le contenu est verrouillé sur cet ordinateur avant l’envoi vers {preferences.shareCustomServer ? 'votre propre serveur' : 'le service de partage de Clave'} : même le serveur ne peut pas le lire. Il est effacé dès la première ouverture, ou au bout de 7 jours au plus.</p>
                  <details className="share-advanced" open={preferences.shareCustomServer}>
                    <summary>Options avancées (utilisateurs expérimentés)</summary>
                    <div className="settings-switch"><label htmlFor="toggle-share-custom"><strong>Utiliser mon propre serveur</strong><small>Pour héberger vous-même les liens au lieu d’utiliser le service de Clave</small></label><Switch id="toggle-share-custom" checked={preferences.shareCustomServer} onChange={(checked) => onPreference('shareCustomServer', checked)} /></div>
                    {preferences.shareCustomServer && (
                      <form className="settings-form" onSubmit={submitShareServer}>
                        <label className="dialog-field"><span>Adresse du serveur</span><input id="share-server-input" type="url" inputMode="url" placeholder="https://partage.exemple.fr" value={shareServer} onChange={(event) => setShareServer(event.target.value)} /></label>
                        <button className="secondary-button" id="save-share-server" type="submit">Enregistrer</button>
                      </form>
                    )}
                  </details>
                </article>
              )}

              {section === 'sharing' && preferences.shareCustomServer && (
                <article className="settings-card settings-card-wide" id="share-hosting-guide">
                  <div><p className="section-label">Pas encore de serveur ?</p><h2>Héberger votre serveur</h2></div>
                  <p className="settings-copy">Le serveur tient dans le dossier share-server du projet. Il consomme très peu : la plus petite offre d’un hébergeur suffit. Comptez une dizaine de minutes.</p>
                  <ol className="share-guide">
                    <li>
                      <strong>Un serveur et un nom de domaine</strong>
                      <span>Louez un petit VPS (environ 4 €/mois chez OVH, Hetzner, Scaleway…) ou utilisez un Raspberry Pi ou un NAS allumé en permanence. Chez votre registrar, ajoutez un enregistrement DNS de type A, par exemple partage.mondomaine.fr, qui pointe vers l’adresse IP du serveur.</span>
                    </li>
                    <li>
                      <strong>Copier le dossier sur le serveur</strong>
                      <span>Depuis votre PC, à la racine du projet :</span>
                      <code>scp -r share-server root@IP_DU_SERVEUR:/opt/clave-share</code>
                    </li>
                    <li>
                      <strong>Lancer avec Docker</strong>
                      <span>Connecté au serveur (ssh root@IP_DU_SERVEUR), installez Docker puis démarrez. Le certificat HTTPS est obtenu et renouvelé automatiquement.</span>
                      <code>curl -fsSL https://get.docker.com | sh</code>
                      <code>cd /opt/clave-share && echo "DOMAIN=partage.mondomaine.fr" &gt; .env && docker compose up -d</code>
                    </li>
                    <li>
                      <strong>Vérifier et brancher Clave</strong>
                      <span>Ouvrez https://partage.mondomaine.fr/healthz dans un navigateur : la page doit afficher {'{"ok":true}'}. Saisissez ensuite cette adresse (sans /healthz) dans le champ ci-dessus.</span>
                    </li>
                  </ol>
                  <p className="settings-copy share-guide-note">Juste pour essayer, sans serveur ni domaine : lancez node share-server/server.js sur votre PC, puis cloudflared tunnel --url http://localhost:8787, et collez l’adresse https://….trycloudflare.com obtenue. Installation sans Docker, nginx et dépannage : voir share-server/README.md.</p>
                </article>
              )}

              {section === 'shortcuts' && (
                <article className="settings-card settings-card-wide">
                  <div><p className="section-label">Raccourcis clavier</p><h2>Verrouiller d’un raccourci</h2></div>
                  <div className="shortcut-row"><span>Touches pour verrouiller le coffre</span><output id="lock-hotkey-display">{displayHotkey(preferences.lockHotkey) || 'Aucun'}</output><button className="secondary-button" id="record-lock-hotkey" type="button" onClick={() => onAction('record-hotkey')}>Choisir</button><button className="text-button" id="clear-lock-hotkey" type="button" onClick={() => onPreference('lockHotkey', '')}>Retirer</button></div>
                </article>
              )}

              {section === 'about' && setupPending && (
                <article className="settings-card settings-card-wide setup-pending" id="setup-pending">
                  <span className="settings-icon"><Sparkles size={20} /></span>
                  <div><h2>Terminer la configuration</h2><p className="settings-copy">Déverrouillage rapide, remplissage automatique, protections, affichage et compte : il vous reste quelques choix.</p></div>
                  <button className="primary-button" id="resume-setup" type="button" onClick={() => onAction('resume-setup')}>Continuer la configuration</button>
                </article>
              )}
              {section === 'about' && (
                <article className="settings-card settings-card-wide about-card">
                  <div><p className="section-label">À propos</p><h2>Clave <span id="app-version">{release ? `v${release.version}` : ''}</span></h2></div>
                  <p className="settings-copy" id="update-status" role="status">{status}</p>
                  {release?.notes && (
                    <details className="about-notes">
                      <summary>Nouveautés de Clave {release.version}</summary>
                      <ReleaseNotes releases={[release]} />
                    </details>
                  )}
                  <p className="settings-copy about-website">
                    Pour en savoir plus sur Clave, suivre les nouveautés ou l’installer sur un autre ordinateur :{' '}
                    <button className="link-button" id="open-website" type="button" onClick={() => onAction('open-website')}>visitez le site officiel</button>.
                  </p>
                  <div className="settings-actions">
                    <button className="secondary-button" id="check-update" type="button" disabled={busy || restartRequired} onClick={updates.check}>Rechercher une mise à jour</button>
                    {available && <button className="primary-button" id="install-update" type="button" disabled={busy} onClick={updates.install}>{restartRequired ? 'Redémarrer Clave' : 'Installer puis redémarrer'}</button>}
                  </div>
                </article>
              )}
            </motion.section>
          </AnimatePresence>
        </div>
      </div>
    </motion.main>
  )
}
