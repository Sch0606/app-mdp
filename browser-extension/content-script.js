(async () => {
  if (globalThis.__claveAutofillLoaded) return
  // Une page HTTP peut être modifiée en transit : aucun remplissage hors HTTPS.
  if (location.protocol !== 'https:') return
  globalThis.__claveAutofillLoaded = true

  const { buildSuggestionModel, detectExplicitUsername, detectLoginFields, detectPasswordChange, detectUsernameField, fillCredential, isLoginAction, isPasswordChangeAction, shouldOfferSuggestion, suggestionAnchor, watchLoginCompletion } = await import(chrome.runtime.getURL('autofill-core.js'))
  let current = null
  let overlay = null
  let overlayShadow = null
  let saveOverlay = null
  let saveShadow = null
  let requestId = 0
  let stopLoginWatcher = () => {}
  let captureGeneration = 0
  let pendingCandidateCheck = null
  let previewGeneration = 0
  let permission = null
  let checkingPermission = null

  if (!frameAllowed()) return

  // Même dessin que website/assets/clave.svg, sans ressource exposée aux pages.
  const claveLogo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" aria-hidden="true">
    <defs>
      <linearGradient id="fond" x1="0" x2=".78" y1="0" y2="1">
        <stop stop-color="#16745d"/><stop offset="1" stop-color="#082f2b"/>
      </linearGradient>
      <linearGradient id="jade" x1=".2" x2=".55" y1="0" y2="1">
        <stop stop-color="#cdffe9"/><stop offset="1" stop-color="#69e8bc"/>
      </linearGradient>
    </defs>
    <rect x="4" y="4" width="504" height="504" rx="125" fill="url(#fond)"/>
    <path fill="url(#jade)" d="M418 218 Q426 218 424 210 A174 174 0 1 0 424 302 Q426 294 418 294 H393 Q388 294 388 299 V321 Q388 328 381 328 H354 Q347 328 347 321 V299 Q347 294 342 294 H316 A71 71 0 1 1 316 218 Z"/>
  </svg>`

  const VERIFY_HINT = 'Répondez à la demande de Clave. Ne saisissez jamais votre mot de passe maître sur un site.'

  function visible(input) {
    if (input.disabled || input.readOnly || input.type === 'hidden') return false
    if (input.closest('[aria-hidden="true"],[hidden],[inert]')) return false
    const style = getComputedStyle(input)
    const rect = input.getBoundingClientRect()
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false
    // Champs leurres (ex. « hiddenPassword » de Google) : minuscules ou hors écran.
    if (rect.width <= 2 || rect.height <= 2) return false
    return rect.right + scrollX > 0 && rect.bottom + scrollY > 0
  }

  // Les shadow roots sont fermés et seules les actions réelles de l’utilisateur
  // comptent : un script de la page ne peut ni lire la liste des comptes, ni
  // « cliquer » à sa place pour se faire remplir un mot de passe.
  function trusted(handler) {
    return (event) => {
      if (!event?.isTrusted) return
      handler(event)
    }
  }

  // Remplissage réservé au cadre principal, ou à une iframe de la même origine :
  // une iframe tierce (publicité, widget) ne reçoit jamais d’identifiants.
  function frameAllowed() {
    if (window === window.top) return true
    try {
      return window.top.location.origin === location.origin
    } catch (_) {
      return false
    }
  }

  function eventInput(event) {
    const target = event.composedPath?.()[0] || event.target
    return target instanceof HTMLInputElement ? target : null
  }

  function fieldsAround(input) {
    const scope = input.closest('form') || document
    const inputs = [...scope.querySelectorAll('input')]
    const fields = inputs.map((field) => ({
      type: field.type,
      name: field.name,
      id: field.id,
      autocomplete: field.autocomplete,
      placeholder: field.placeholder,
      visible: visible(field),
    }))
    const result = detectLoginFields(fields)
    const usernameIndex = result.usernameIndex >= 0 ? result.usernameIndex : detectUsernameField(fields)
    const username = usernameIndex >= 0 ? inputs[usernameIndex] : null
    const password = result.passwordIndex >= 0 ? inputs[result.passwordIndex] : null
    if (input !== username && input !== password) return null
    return { username, password, anchor: suggestionAnchor(username, password) }
  }

  function loginFieldsIn(scope) {
    const inputs = [...scope.querySelectorAll('input')]
    const descriptors = inputs.map((field) => ({
      type: field.type,
      name: field.name,
      id: field.id,
      autocomplete: field.autocomplete,
      placeholder: field.placeholder,
      visible: visible(field),
    }))
    const result = detectLoginFields(descriptors)
    const usernameIndex = result.usernameIndex >= 0 ? result.usernameIndex : detectUsernameField(descriptors)
    if (usernameIndex < 0 && result.passwordIndex < 0) return null
    return {
      username: usernameIndex >= 0 ? inputs[usernameIndex] : null,
      password: result.passwordIndex >= 0 ? inputs[result.passwordIndex] : null,
    }
  }

  // Formulaire de changement de mot de passe : le nouveau mot de passe est
  // proposé, avec l’ancien pour que Clave retrouve l’entrée existante.
  function passwordChangeIn(scope) {
    const inputs = [...scope.querySelectorAll('input')]
    const descriptors = inputs.map((field) => ({
      type: field.type,
      name: field.name,
      id: field.id,
      autocomplete: field.autocomplete,
      placeholder: field.placeholder,
      visible: visible(field),
      value: field.value,
    }))
    const change = detectPasswordChange(descriptors)
    if (!change) return null
    let usernameIndex = detectExplicitUsername(descriptors)
    // Sans ancien mot de passe (création de compte), l’identifiant est deviné
    // comme pour une connexion ; avec, seul un identifiant déclaré par le site
    // est retenu, l’ancien mot de passe suffisant à désigner le compte.
    if (usernameIndex < 0 && !change.currentPassword) usernameIndex = detectUsernameField(descriptors)
    return {
      ...change,
      username: usernameIndex >= 0 ? inputs[usernameIndex].value.trim() : '',
    }
  }

  // Un formulaire de connexion reste affiché tant qu’un mot de passe est visible ;
  // un simple champ e-mail (newsletter, recherche) ne doit pas bloquer la proposition.
  function pageHasVisibleLogin() {
    const fields = loginFieldsIn(document)
    return Boolean(fields?.password && visible(fields.password))
  }

  function watchForLoginCompletion() {
    stopLoginWatcher()
    stopLoginWatcher = watchLoginCompletion({
      hasVisibleLogin: pageHasVisibleLogin,
      onComplete: checkPendingCandidate,
      subscribe: (check) => {
        let frame = 0
        const observer = new MutationObserver(() => {
          if (frame) return
          frame = requestAnimationFrame(() => {
            frame = 0
            check()
          })
        })
        observer.observe(document.documentElement, {
          attributes: true,
          childList: true,
          subtree: true,
        })
        return () => {
          cancelAnimationFrame(frame)
          observer.disconnect()
        }
      },
    })
  }

  async function stageCandidate({ username, password, previousPassword = '' }, { offerSave, session }) {
    if (!password) return
    const response = await chrome.runtime.sendMessage({
      type: 'stage-candidate', session,
      payload: { username, password, previousPassword, createdAt: Date.now() },
    }).catch(() => null)
    if (!response?.data?.staged) return
    previewGeneration += 1
    pendingCandidateCheck = null
    removeSavePrompt()
    if (offerSave) await checkPendingCandidate({ allowWhileLogin: true })
    watchForLoginCompletion()
  }

  // Anticiper la vérification pendant la saisie, sans lire les valeurs.
  // Une navigation immédiate peut interrompre le script lors du submit.
  // Le worker revérifie la même session avant toute mise en attente.
  function requestPermission() {
    if (!checkingPermission) {
      checkingPermission = chrome.runtime.sendMessage({ type: 'status' }).then(reply => {
        permission = reply?.ok && reply.data?.enabled && reply.data.unlocked && reply.data.session
          ? { session: reply.data.session, until: performance.now() + 1000 } : null
        if (reply?.ok && reply.data?.enabled && reply.data.unlocked === false) return { locked: true }
        return permission
      }).catch(() => null).finally(() => { checkingPermission = null })
    }
    return checkingPermission
  }

  async function stageLoginStep(scope, options = {}) {
    const generation = ++captureGeneration
    const grant = options.grant || (permission?.until > performance.now() ? permission : await requestPermission())
    if (generation !== captureGeneration || !frameAllowed() || !grant) return
    if (grant.locked) {
      if (scope.querySelector('input[type="password"]')) {
        showSavePrompt({ origin: location.origin, locked: true }, null, new WeakRef(scope))
      }
      return
    }
    options.session = grant.session
    const change = passwordChangeIn(scope)
    if (change) {
      await stageCandidate({
        username: change.username,
        password: change.newPassword,
        previousPassword: change.currentPassword,
      }, options)
      return
    }
    if (options.changeOnly) return
    const fields = loginFieldsIn(scope)
    const username = fields?.username?.value?.trim() || ''
    const password = fields?.password?.value || ''
    if (username && !password) {
      await chrome.runtime.sendMessage({
        type: 'stage-username',
        payload: { origin: location.origin, username, createdAt: Date.now() },
      }).catch(() => {})
      watchForLoginCompletion()
      return
    }
    await stageCandidate({ username, password }, options)
  }

  function ensureOverlay() {
    if (overlay) return overlayShadow
    overlay = document.createElement('div')
    overlay.dataset.claveAutofill = 'true'
    Object.assign(overlay.style, {
      position: 'fixed',
      zIndex: '2147483647',
      width: 'min(360px, calc(100vw - 24px))',
      height: '0',
    })
    const shadow = overlay.attachShadow({ mode: 'closed' })
    overlayShadow = shadow
    const style = document.createElement('style')
    style.textContent = `
      :host{all:initial;color-scheme:light dark}
      *{box-sizing:border-box}
      .sheet{overflow:hidden;border-radius:14px;background:#fbfcfb;color:#17211c;font:13px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 0 0 1px rgba(20,38,29,.10),0 10px 30px rgba(15,35,25,.16),0 2px 8px rgba(15,35,25,.08);transform-origin:top center;opacity:1;transform:translateY(0);filter:blur(0);transition:opacity 120ms cubic-bezier(.22,1,.36,1),transform 160ms cubic-bezier(.22,1,.36,1),filter 160ms cubic-bezier(.22,1,.36,1)}
      .sheet.entering{opacity:0;transform:translateY(-5px);filter:blur(2px)}
      .header{display:flex;align-items:center;gap:9px;padding:11px 12px 9px;border-bottom:1px solid rgba(20,38,29,.07)}
      .mark{display:block;flex:none;width:25px;height:25px}
      .mark svg{display:block;width:100%;height:100%}
      .identity{display:grid;gap:1px;min-width:0}.identity strong{font-size:13px;letter-spacing:-.01em}.identity span{overflow:hidden;color:#657269;font-size:11px;text-overflow:ellipsis;white-space:nowrap}
      .count{margin-left:auto;color:#7c8881;font-size:11px}
      .accounts{padding:5px}
      .account{display:grid;grid-template-columns:32px minmax(0,1fr) 18px;align-items:center;gap:9px;width:100%;padding:8px;border:0;border-radius:10px;background:transparent;color:inherit;text-align:left;cursor:pointer;font:inherit;transition:background-color 120ms cubic-bezier(.22,1,.36,1),transform 120ms cubic-bezier(.22,1,.36,1)}
      .account:hover,.account:focus-visible{background:#edf6f1;outline:none}.account:active{transform:scale(.985)}
      .avatar{display:grid;place-items:center;width:32px;height:32px;border-radius:9px;background:#18231e;color:#fff;font-size:11px;font-weight:750;letter-spacing:.02em}
      .copy{display:grid;gap:2px;min-width:0}.copy strong,.copy span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.copy strong{font-size:12.5px}.copy span{color:#657269;font-size:11px}
      .arrow{color:#7b8780;font-size:17px;text-align:center}
      .state{display:grid;gap:9px;padding:14px}.state strong{font-size:13px}.state span{color:#657269;font-size:12px}
      .unlock{justify-self:start;border:0;border-radius:9px;background:#176d46;color:#fff;padding:8px 11px;font:700 12px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;cursor:pointer}.unlock:active{transform:scale(.98)}
      @media(prefers-color-scheme:dark){.sheet{background:#141a17;color:#f1f5f2;box-shadow:0 0 0 1px rgba(255,255,255,.11),0 14px 36px rgba(0,0,0,.42)}.header{border-bottom-color:rgba(255,255,255,.08)}.identity span,.count,.copy span,.state span,.arrow{color:#98a69e}.account:hover,.account:focus-visible{background:#1f2a25}.avatar{background:#e9f3ed;color:#152019}}
      @media(prefers-reduced-motion:reduce){.sheet,.account{transition-duration:.01ms!important}.sheet.entering{opacity:1;transform:none;filter:none}}
    `
    shadow.appendChild(style)
    document.documentElement.appendChild(overlay)
    return shadow
  }

  function position() {
    if (!overlay || !current?.anchor?.isConnected) return
    const rect = current.anchor.getBoundingClientRect()
    const width = Math.min(360, Math.max(280, rect.width))
    const left = Math.min(Math.max(12, rect.left), window.innerWidth - width - 12)
    const estimatedHeight = overlayShadow.querySelector('.sheet')?.getBoundingClientRect().height || 170
    const fitsBelow = rect.bottom + estimatedHeight + 10 < window.innerHeight
    overlay.style.width = `${width}px`
    overlay.style.left = `${left}px`
    overlay.style.top = `${fitsBelow ? rect.bottom + 8 : Math.max(12, rect.top - estimatedHeight - 8)}px`
    const sheet = overlayShadow.querySelector('.sheet')
    if (sheet) sheet.style.transformOrigin = fitsBelow ? 'top center' : 'bottom center'
  }

  function showSheet(content) {
    const shadow = ensureOverlay()
    shadow.querySelector('.sheet')?.remove()
    const sheet = document.createElement('section')
    sheet.className = 'sheet entering'
    sheet.setAttribute('role', 'dialog')
    sheet.setAttribute('aria-label', 'Comptes Clave')
    sheet.appendChild(content)
    shadow.appendChild(sheet)
    position()
    requestAnimationFrame(() => sheet.classList.remove('entering'))
  }

  function closeSheet() {
    requestId += 1
    overlay?.remove()
    overlay = null
    overlayShadow = null
  }

  function brandIcon() {
    const wrapper = document.createElement('span')
    wrapper.className = 'mark'
    wrapper.innerHTML = claveLogo
    return wrapper
  }

  function removeSavePrompt() {
    saveOverlay?.remove()
    saveOverlay = null
    saveShadow = null
  }

  function armUnlockButton(button, message, source) {
    button.textContent = 'Ouvrir Clave'
    button.disabled = false
    const onClick = trusted(() => {
      button.removeEventListener('click', onClick)
      chrome.runtime.sendMessage({ type: 'focus' }).catch(() => {})
      if (!source) {
        removeSavePrompt()
        return
      }
      const retry = button.cloneNode(true)
      retry.textContent = 'Réessayer'
      retry.addEventListener('click', trusted(() => {
        removeSavePrompt()
        // Le verrouillage a révoqué la proposition. Refaire une prévisualisation.
        const scope = source.deref()
        if (scope?.isConnected) stageLoginStep(scope, { offerSave: true })
      }))
      button.replaceWith(retry)
      message.textContent = 'Une fois le coffre déverrouillé, cliquez sur Réessayer.'
    })
    button.addEventListener('click', onClick)
  }

  function showSavePrompt(candidate, id, source) {
    removeSavePrompt()
    saveOverlay = document.createElement('div')
    saveOverlay.dataset.claveSave = 'true'
    Object.assign(saveOverlay.style, {
      position: 'fixed',
      zIndex: '2147483647',
      top: '16px',
      right: '16px',
      width: 'min(390px, calc(100vw - 32px))',
    })
    const shadow = saveOverlay.attachShadow({ mode: 'closed' })
    saveShadow = shadow
    const host = (() => {
      try { return new URL(candidate.origin).hostname }
      catch (_) { return location.hostname }
    })()
    shadow.innerHTML = `
      <style>
        :host{all:initial;color-scheme:light dark}
        *{box-sizing:border-box}
        .notice{display:grid;grid-template-columns:34px minmax(0,1fr);gap:11px;padding:13px;border-radius:15px;background:#fbfcfb;color:#17211c;font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 0 0 1px rgba(20,38,29,.10),0 14px 38px rgba(15,35,25,.18);opacity:1;transform:translateY(0);filter:blur(0);transition:opacity 140ms cubic-bezier(.22,1,.36,1),transform 180ms cubic-bezier(.22,1,.36,1),filter 180ms cubic-bezier(.22,1,.36,1)}
        .notice.entering{opacity:0;transform:translateY(-8px);filter:blur(2px)}
        .mark{display:block;flex:none;width:34px;height:34px}.mark svg{display:block;width:100%;height:100%}
        .body{display:grid;gap:3px;min-width:0}.body strong{font-size:13.5px;letter-spacing:-.01em}.meta{overflow:hidden;color:#66736b;font-size:11.5px;text-overflow:ellipsis;white-space:nowrap}.message{margin-top:2px;color:#536159;font-size:12px}
        .actions{display:flex;align-items:center;gap:7px;margin-top:9px}.actions button{border:0;border-radius:9px;padding:8px 11px;font:700 12px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;cursor:pointer;transition:transform 120ms cubic-bezier(.22,1,.36,1),background-color 120ms}.actions button:active{transform:scale(.98)}
        .primary{background:#176d46;color:#fff}.primary:hover{background:#125c3a}.later{background:transparent;color:#617067}.later:hover{background:#eef3f0}.status{color:#176d46;font-weight:650}
        @media(prefers-color-scheme:dark){.notice{background:#141a17;color:#f1f5f2;box-shadow:0 0 0 1px rgba(255,255,255,.11),0 16px 40px rgba(0,0,0,.45)}.meta,.message{color:#9aa79f}.later{color:#aab6af}.later:hover{background:#202a25}.status{color:#7fdaa9}}
        @media(prefers-reduced-motion:reduce){.notice,.actions button{transition-duration:.01ms!important}.notice.entering{opacity:1;transform:none;filter:none}}
      </style>
      <section class="notice entering" role="dialog" aria-label="Proposition d’enregistrement Clave" aria-live="polite">
        <span class="mark">${claveLogo}</span>
        <div class="body">
          <strong>${candidate.action === 'update' ? 'Mettre à jour dans Clave ?' : 'Enregistrer dans Clave ?'}</strong>
          <span class="meta"></span>
          <span class="message">${candidate.locked ? 'Déverrouillez votre coffre avant de continuer.' : candidate.action === 'update' ? 'Le nouveau mot de passe remplacera l’ancien dans cette entrée.' : 'Ce compte n’est pas encore dans votre coffre.'}</span>
          <div class="actions"><button class="primary" type="button">${candidate.locked ? 'Ouvrir Clave' : candidate.action === 'update' ? 'Mettre à jour' : 'Enregistrer'}</button><button class="later" type="button">Plus tard</button></div>
        </div>
      </section>`
    shadow.querySelector('.meta').textContent = [candidate.label, candidate.username, host]
      .filter(Boolean)
      .filter((value, index, values) => values.indexOf(value) === index)
      .join(' · ')
    shadow.querySelector('.later').addEventListener('click', trusted(() => {
      if (id) chrome.runtime.sendMessage({ type: 'dismiss-pending-candidate', id }).catch(() => {})
      removeSavePrompt()
    }))
    const primary = shadow.querySelector('.primary')
    if (candidate.locked) {
      armUnlockButton(primary, shadow.querySelector('.message'), source)
    } else {
      primary.addEventListener('click', trusted(() => savePendingCandidate(id)))
    }
    document.documentElement.appendChild(saveOverlay)
    requestAnimationFrame(() => shadow.querySelector('.notice')?.classList.remove('entering'))
  }

  async function savePendingCandidate(id) {
    if (!saveOverlay || !saveShadow) return
    const shadow = saveShadow
    const primary = shadow.querySelector('.primary')
    const message = shadow.querySelector('.message')
    primary.disabled = true
    const waiting = setTimeout(() => { message.textContent = VERIFY_HINT }, 400)
    const response = await chrome.runtime.sendMessage({ type: 'save-pending-candidate', id })
      .catch(() => null).finally(() => clearTimeout(waiting))
    if (shadow !== saveShadow) return
    if (response?.ok) {
      shadow.querySelector('.actions').remove()
      message.className = 'message status'
      message.textContent = response.data?.action === 'update' ? 'Mot de passe mis à jour dans Clave.' : 'Enregistré dans Clave.'
      setTimeout(() => { if (saveShadow === shadow) removeSavePrompt() }, 1_200)
      return
    }
    primary.disabled = false
    if (response?.error?.code === 'locked') {
      const unlock = primary.cloneNode(true)
      primary.replaceWith(unlock)
      armUnlockButton(unlock, message)
      message.textContent = 'Déverrouillez votre coffre, puis réessayez.'
      return
    }
    message.textContent = response?.error?.message || 'Impossible d’enregistrer ce compte.'
  }

  async function checkPendingCandidate({ allowWhileLogin = false } = {}) {
    if ((!allowWhileLogin && pageHasVisibleLogin()) || saveOverlay) return
    if (pendingCandidateCheck) return pendingCandidateCheck
    const generation = previewGeneration
    pendingCandidateCheck = chrome.runtime.sendMessage({ type: 'pending-candidate' })
      .then((response) => {
        if (generation === previewGeneration && response?.ok && response.data?.pending && !saveOverlay) showSavePrompt(response.data.candidate, response.data.id)
      })
      .catch(() => {})
      .finally(() => { if (generation === previewGeneration) pendingCandidateCheck = null })
    return pendingCandidateCheck
  }

  function initials(account) {
    const source = account.label || account.username || 'Clave'
    return source.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase()
  }

  function accountSheet(accounts) {
    const model = buildSuggestionModel(accounts)
    const fragment = document.createDocumentFragment()
    const header = document.createElement('header')
    header.className = 'header'
    const identity = document.createElement('span')
    identity.className = 'identity'
    const title = document.createElement('strong')
    title.textContent = model.title
    const host = document.createElement('span')
    host.textContent = location.hostname
    identity.append(title, host)
    const count = document.createElement('span')
    count.className = 'count'
    count.textContent = model.countLabel
    header.append(brandIcon(), identity, count)
    fragment.appendChild(header)

    const list = document.createElement('div')
    list.className = 'accounts'
    for (const account of model.items) {
      const button = document.createElement('button')
      button.className = 'account'
      button.type = 'button'
      const avatar = document.createElement('span')
      avatar.className = 'avatar'
      avatar.textContent = initials(account)
      const copy = document.createElement('span')
      copy.className = 'copy'
      const label = document.createElement('strong')
      label.textContent = account.label || 'Compte Clave'
      const username = document.createElement('span')
      username.textContent = account.username || 'Sans identifiant'
      copy.append(label, username)
      const arrow = document.createElement('span')
      arrow.className = 'arrow'
      arrow.textContent = '›'
      button.append(avatar, copy, arrow)
      button.addEventListener('click', trusted(() => useAccount(account)))
      list.appendChild(button)
    }
    fragment.appendChild(list)
    return fragment
  }

  function stateSheet(titleText, message, { openClave = false } = {}) {
    const state = document.createElement('div')
    state.className = 'state'
    const title = document.createElement('strong')
    title.textContent = titleText
    const copy = document.createElement('span')
    copy.textContent = message
    state.append(title, copy)
    if (!openClave) return state
    const button = document.createElement('button')
    button.className = 'unlock'
    button.type = 'button'
    button.textContent = 'Ouvrir Clave'
    button.addEventListener('click', trusted(() => chrome.runtime.sendMessage({ type: 'focus' })))
    state.append(button)
    return state
  }

  async function offerFor(fields, interaction = 'click') {
    if (!frameAllowed()) return
    current = fields
    const thisRequest = ++requestId
    const response = await chrome.runtime.sendMessage({ type: 'matches', payload: { origin: location.origin } })
    if (thisRequest !== requestId || !current?.anchor?.isConnected) return
    if (!response?.ok || !shouldOfferSuggestion(interaction, response.data)) return
    showSheet(accountSheet(response.data))
  }

  async function useAccount(account) {
    const fields = current
    if (!frameAllowed()) return
    if (!fields || (!fields.username?.isConnected && !fields.password?.isConnected)) {
      closeSheet()
      return
    }
    // Sans vérification à faire, la réponse arrive avant ce message.
    const waiting = setTimeout(() => {
      if (fields === current) showSheet(stateSheet('Confirmez votre identité', VERIFY_HINT))
    }, 400)
    const response = await chrome.runtime.sendMessage({
      type: 'credential',
      payload: { origin: location.origin, category: account.category, index: account.index },
    }).catch(() => null).finally(() => clearTimeout(waiting))
    if (!response?.ok) {
      if (fields !== current) return
      const code = response?.error?.code
      if (code === 'locked') showSheet(stateSheet('Coffre verrouillé', response.error.message || 'Déverrouillez Clave pour continuer.', { openClave: true }))
      else if (code === 'verification_refused') showSheet(stateSheet('Identité non vérifiée', response.error.message))
      else closeSheet()
      return
    }
    if (fields !== current || !frameAllowed() || !fields.anchor?.isConnected) return
    if (fields.password && (!fields.password.isConnected || fields.password.type !== 'password' || !visible(fields.password))) {
      closeSheet()
      return
    }
    fillCredential(fields.username, fields.password, response.data)
    closeSheet()
    ;(fields.password || fields.username)?.focus()
  }

  document.addEventListener('click', trusted((event) => {
    const input = eventInput(event)
    if (!input) return
    const fields = fieldsAround(input)
    if (!fields) return
    closeSheet()
    offerFor(fields, 'click')
  }), true)

  document.addEventListener('input', (event) => {
    const input = eventInput(event)
    if (input && fieldsAround(input)) {
      closeSheet()
      if (event.isTrusted && !(permission?.until > performance.now())) requestPermission()
    }
  })

  function webSignup(form) {
    return location.origin === 'https://portail.clave.fr' && form.matches?.('form[data-clave-signup]')
  }

  // Le portail efface le champ dès l’envoi. Sur ce seul formulaire, attendre
  // la vérification du coffre avant de laisser le portail traiter l’envoi.
  // Une extension indisponible ne doit jamais bloquer la création du compte.
  let pendingSignup
  let resumingForm
  async function prepareSignup(event, form) {
    if (form === resumingForm || event.defaultPrevented || !form.checkValidity()) return
    if (permission?.until > performance.now()) return stageLoginStep(form, { offerSave: true })
    event.preventDefault()
    event.stopImmediatePropagation()
    if (pendingSignup?.form === form) return
    const attempt = { form }
    pendingSignup = attempt
    const cancel = () => { if (pendingSignup === attempt) pendingSignup = null }
    form.addEventListener('input', cancel, { once: true })
    let timer
    let grant
    try {
      grant = await Promise.race([
        requestPermission(),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 1000) }),
      ])
    } catch {
      // L’extension a pu être rechargée pendant la saisie.
    } finally {
      clearTimeout(timer)
      form.removeEventListener('input', cancel)
    }
    if (pendingSignup !== attempt) return
    pendingSignup = null
    if (!form.isConnected) return
    if (grant) stageLoginStep(form, { offerSave: true, grant })
    resumingForm = form
    try { form.requestSubmit() } finally { resumingForm = null }
  }

  // Une proposition d’enregistrement ne naît que d’une action réelle : un script
  // ne peut pas glisser de faux identifiants à enregistrer dans le coffre.
  document.addEventListener('submit', trusted((event) => {
    if (!(event.target instanceof HTMLFormElement)) return
    if (webSignup(event.target)) return prepareSignup(event, event.target)
    stageLoginStep(event.target, { offerSave: true })
  }), true)

  document.addEventListener('click', trusted((event) => {
    const action = event.target instanceof Element
      ? event.target.closest('button,input[type="submit"],input[type="button"],input[type="image"],[role="button"],a[href]')
      : null
    if (!action) return
    const scope = action.form || action.closest('form') || document
    if (webSignup(scope)) return
    const control = {
      tagName: action.tagName,
      type: action.type,
      role: action.getAttribute('role'),
      text: action.textContent,
      ariaLabel: action.getAttribute('aria-label'),
      id: action.id,
      name: action.getAttribute('name'),
      value: action.type === 'password' ? '' : action.value,
    }
    const changeOnly = !isLoginAction(control)
    if (changeOnly && !isPasswordChangeAction(control)) return
    stageLoginStep(scope, { offerSave: true, changeOnly })
  }), true)

  document.addEventListener('keydown', trusted((event) => {
    const input = event.key === 'Enter' ? eventInput(event) : null
    if (!input) return
    const scope = input.closest('form') || input.getRootNode()
    if (webSignup(scope)) return
    const fields = loginFieldsIn(scope)
    if (input === fields?.username || input === fields?.password || input.type === 'password') {
      stageLoginStep(scope, { offerSave: true })
    }
  }), true)

  document.addEventListener('pointerdown', (event) => {
    if (overlay && event.target !== overlay && !overlay.contains(event.target)) closeSheet()
  }, true)

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeSheet()
  })

  addEventListener('resize', position, { passive: true })
  addEventListener('scroll', position, { passive: true, capture: true })
  // Seule la page principale propose l’enregistrement après navigation : sinon
  // chaque iframe (publicités, widgets de Gmail…) afficherait sa propre bannière.
  if (window === window.top) setTimeout(checkPendingCandidate, 800)
})()
