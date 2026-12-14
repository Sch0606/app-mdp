mod autofill;
mod authorization;
mod native_prompt;
use authorization::{Action, Stamp};
#[cfg(any(target_os = "macos", test))]
mod biometry_errors;
mod breach;
mod desktop_autofill;
mod importers;
mod health;
mod secure_clipboard;
#[cfg(all(test, windows, debug_assertions))]
mod native_validation;
mod vault_view;
use vault_view::{Activity, Target, View, project, selected, main_only};
#[cfg(target_os = "macos")]
mod macos_biometry;
mod pq_tls;
mod safe_fetch;
mod screen_protection;
mod share;
mod store;
mod system_lock;
mod two_factor;

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};

use autofill::{AutofillRuntime, AutofillStatus};
use base64::{engine::general_purpose::STANDARD, Engine};
use importers::{ImportCandidate, DEFAULT_IMPORT_CATEGORY};
use screen_protection::{ScreenProtectionRuntime, ScreenProtectionStatus};
use system_lock::{SystemLockConfig, SystemLockRuntime, SystemLockStatus};

const BROWSER_EXTENSION_ENABLED: bool = true;
use hmac::{Hmac, Mac};
use sha1::Sha1;
use store::{AuthStatus, PasswordEntry, PasswordStore};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, State, WindowEvent,
};
#[cfg(not(target_os = "macos"))]
use tauri_plugin_biometry::{
    BiometryExt, DataOptions, GetDataOptions, SetDataOptions, Status as BiometryStatus,
};
use url::Url;

#[cfg(not(target_os = "macos"))]
const BIOMETRY_DOMAIN: &str = "clave";
#[cfg(not(target_os = "macos"))]
const BIOMETRY_MASTER_PASSWORD_NAME: &str = "master-password";

#[derive(Clone)]
struct AppState {
    store: Arc<Mutex<PasswordStore>>,
    unlock_guard: Arc<Mutex<UnlockGuard>>,
    gate: Arc<authorization::Gate>,
}

/// Échecs consécutifs avant d’imposer une attente, puis attente doublée à chaque
/// échec, plafonnée.
const FREE_UNLOCK_ATTEMPTS: u32 = 5;
const MAX_UNLOCK_DELAY: Duration = Duration::from_secs(300);

#[derive(Default)]
struct UnlockGuard {
    failures: u32,
    retry_after: Option<std::time::Instant>,
}

impl UnlockGuard {
    fn check(&self, now: std::time::Instant) -> Result<(), String> {
        match self.retry_after {
            Some(until) if until > now => {
                let seconds = until.duration_since(now).as_secs().max(1);
                Err(format!("Trop de tentatives. Réessayez dans {seconds} s."))
            }
            _ => Ok(()),
        }
    }

    fn record(&mut self, success: bool, now: std::time::Instant) {
        if success {
            *self = Self::default();
            return;
        }
        self.failures = self.failures.saturating_add(1);
        if self.failures >= FREE_UNLOCK_ATTEMPTS {
            let exponent = (self.failures - FREE_UNLOCK_ATTEMPTS).min(16);
            let delay = Duration::from_secs(1u64 << exponent).min(MAX_UNLOCK_DELAY);
            self.retry_after = Some(now + delay);
        }
    }
}

impl AppState {
    fn epoch(&self) -> Result<u64, String> {
        Ok(self
            .store
            .lock()
            .map_err(|_| "Le coffre est indisponible.")?
            .lock_epoch())
    }

    fn active_session(
        &self,
        epoch: u64,
    ) -> Result<std::sync::MutexGuard<'_, PasswordStore>, String> {
        let guard = self
            .store
            .lock()
            .map_err(|_| "Le coffre est indisponible.".to_string())?;
        if guard.lock_epoch() != epoch {
            return Err("Le verrouillage a interrompu l’opération.".to_string());
        }
        guard
            .require_unlocked()
            .map_err(|error| error.to_string())?;
        Ok(guard)
    }

    fn require_open(&self) -> Result<(), String> {
        self.store
            .lock()
            .map_err(|_| "Le coffre est indisponible.")?
            .require_unlocked()
            .map_err(|error| error.to_string())
    }

    // Tous les points d’entrée qui vérifient un secret partagent le même compteur.
    fn verify<T>(
        &self,
        epoch: u64,
        requires_open: bool,
        action: impl FnOnce(&mut PasswordStore) -> Result<T, store::StoreError>,
    ) -> Result<T, String> {
        self.verify_at(epoch, requires_open, None, action)
    }

    fn verify_at<T>(
        &self,
        epoch: u64,
        requires_open: bool,
        stamp: Option<Stamp>,
        action: impl FnOnce(&mut PasswordStore) -> Result<T, store::StoreError>,
    ) -> Result<T, String> {
        let mut guard = self
            .unlock_guard
            .lock()
            .map_err(|_| "Le coffre est indisponible.")?;
        guard.check(std::time::Instant::now())?;
        let mut store = self
            .store
            .lock()
            .map_err(|_| "Le coffre est indisponible.")?;
        if store.lock_epoch() != epoch {
            return Err("Le coffre a été verrouillé. Réessayez.".into());
        }
        if let Some(stamp) = stamp {
            stamp.check(self, &store)?;
        }
        if requires_open {
            store
                .require_unlocked()
                .map_err(|error| error.to_string())?;
        }
        if !requires_open && store.has_session_key() {
            store.lock();
        }
        let result = action(&mut store);
        if !requires_open && result.is_err() && store.has_session_key() {
            store.lock();
        }
        match &result {
            Ok(_) => guard.record(true, std::time::Instant::now()),
            Err(store::StoreError::InvalidPassword | store::StoreError::InvalidRecoveryKey) => {
                guard.record(false, std::time::Instant::now())
            }
            Err(_) => {}
        }
        result.map_err(|error| error.to_string())
    }

    async fn approve(
        &self,
        window: &tauri::WebviewWindow,
        action: Action,
    ) -> Result<Stamp, String> {
        self.authorize(window, action.clone(), None)
            .await?
            .start(self, &action)
    }

    async fn verify_approved<T: Send + 'static>(
        &self,
        stamp: Stamp,
        action: impl FnOnce(&mut PasswordStore) -> Result<T, store::StoreError> + Send + 'static,
    ) -> Result<T, String> {
        let state = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            state.verify_at(stamp.epoch, true, Some(stamp), action)
        })
        .await
        .map_err(|_| "L’authentification a été interrompue.".to_string())?
    }

    async fn authenticate<T: Send + 'static>(
        &self,
        requires_open: bool,
        action: impl FnOnce(&mut PasswordStore) -> Result<T, store::StoreError> + Send + 'static,
    ) -> Result<T, String> {
        let epoch = self.epoch()?;
        let state = self.clone();
        tauri::async_runtime::spawn_blocking(move || state.verify(epoch, requires_open, action))
            .await
            .map_err(|_| "L’authentification a été interrompue.".to_string())?
    }
}

/// Déverrouille avec la valeur lue dans le trousseau biométrique : la clé du coffre,
/// ou le mot de passe maître pour un enrôlement antérieur à cette version.
async fn unlock_from_biometry(
    state: &AppState,
    epoch: u64,
    secret: String,
) -> Result<AuthStatus, String> {
    let state = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let secret = zeroize::Zeroizing::new(secret);
        state.verify(epoch, false, |store| {
            match store.unlock_with_vault_key(&secret) {
                Ok(()) => {}
                Err(store::StoreError::InvalidKey) => store.unlock(secret.to_string())?,
                Err(error) => return Err(error),
            }
            Ok(store.prepare_open())
        })
    })
    .await
    .map_err(|_| "L’authentification biométrique a été interrompue.".to_string())?
}

#[tauri::command]
fn autofill_status(
    state: State<AutofillRuntime>,
    session: State<AppState>,
) -> Result<AutofillStatus, String> {
    session.require_open()?;
    state.status()
}

#[tauri::command]
async fn set_autofill_enabled(
    window: tauri::WebviewWindow,
    session: State<'_, AppState>,
    state: State<'_, AutofillRuntime>,
    enabled: bool,
) -> Result<AutofillStatus, String> {
    let stamp = session.approve(&window, Action::Extension(enabled)).await?;
    state.set_enabled_checked(enabled, |store| stamp.check(&session, store))
}

#[tauri::command]
async fn copier_code_liaison(
    window: tauri::WebviewWindow,
    session: State<'_, AppState>,
    state: State<'_, AutofillRuntime>,
) -> Result<(), String> {
    let stamp = session.approve(&window, Action::Pair).await?;
    state.copy_pairing_checked(
        |store| stamp.check(&session, store),
        |text| secure_clipboard::write(window.app_handle(), text, 30_000),
    )
}

#[tauri::command]
async fn rotate_autofill_token(
    window: tauri::WebviewWindow,
    state: State<'_, AutofillRuntime>,
    session: State<'_, AppState>,
) -> Result<AutofillStatus, String> {
    let stamp = session.approve(&window, Action::Rotate).await?;
    state.rotate_token_checked(|store| stamp.check(&session, store))
}

/// Asynchrone : sous Windows, créer une fenêtre depuis une commande
/// synchrone bloque l’application.
#[tauri::command]
async fn set_desktop_autofill_enabled(
    window: tauri::WebviewWindow,
    session: State<'_, AppState>,
    app: AppHandle,
    state: State<'_, AutofillRuntime>,
    enabled: bool,
) -> Result<AutofillStatus, String> {
    let stamp = session.approve(&window, Action::Desktop(enabled)).await?;
    let session = session.inner().clone();
    if enabled && desktop_autofill::SUPPORTED && desktop_autofill::prepare_popup(&app).is_none() {
        return Err("Impossible d’ouvrir les suggestions. Relancez Clave.".to_string());
    }
    let runtime = state.inner().clone();
    let status = tauri::async_runtime::spawn_blocking(move || {
        runtime.set_desktop_checked(enabled, |store| stamp.check(&session, store))
    })
    .await
    .map_err(|_| "Le réglage du remplissage a été interrompu.".to_string())?;
    if state.desktop_enabled() {
        desktop_autofill::start(app.clone());
    } else {
        desktop_autofill::close_popup(&app);
    }
    status
}

#[tauri::command]
fn suggestion_application(
    window: tauri::WebviewWindow,
    state: State<desktop_autofill::DesktopAutofill>,
) -> Option<desktop_autofill::DesktopSuggestion> {
    if window.label() != desktop_autofill::POPUP_LABEL {
        return None;
    }
    state.suggestion()
}

#[tauri::command]
async fn remplir_application(
    app: AppHandle,
    window: tauri::WebviewWindow,
    id: u32,
    category: String,
    index: usize,
    choice: Option<desktop_autofill::FillValue>,
) -> Result<(), String> {
    if window.label() != desktop_autofill::POPUP_LABEL {
        return Err("Choisissez le compte dans les suggestions de Clave.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        desktop_autofill::fill(&app, id, &category, index, choice)
    })
    .await
    .map_err(|_| "Le remplissage n’a pas pu se terminer.".to_string())?
}

#[tauri::command]
fn ignorer_application(app: AppHandle, window: tauri::WebviewWindow, id: u32) {
    if window.label() == desktop_autofill::POPUP_LABEL {
        desktop_autofill::dismiss(&app, id);
    }
}

#[tauri::command]
fn ouvrir_clave_depuis_application(app: AppHandle, window: tauri::WebviewWindow, id: u32) {
    if window.label() == desktop_autofill::POPUP_LABEL && desktop_autofill::dismiss(&app, id) {
        show_main_window(&app);
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BiometryUiStatus {
    is_available: bool,
    is_enabled: bool,
    biometry_type: String,
    error: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SiteIcon {
    icon_url: String,
    source: String,
    fallback_label: String,
}

const ICON_MAX_BYTES: usize = 160 * 1024;
// Certains sites refusent les clients non navigateurs (403 ou page vide).
const BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
static ICON_CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

#[cfg(not(target_os = "macos"))]
fn biometry_data_options() -> DataOptions {
    DataOptions {
        domain: BIOMETRY_DOMAIN.to_string(),
        name: BIOMETRY_MASTER_PASSWORD_NAME.to_string(),
    }
}

#[cfg(not(target_os = "macos"))]
fn biometry_type_label(status: &BiometryStatus) -> String {
    // Le plugin renvoie « Auto » sous Windows : l'interface attend « WindowsHello ».
    if cfg!(target_os = "windows") && status.is_available {
        return "WindowsHello".to_string();
    }
    format!("{:?}", status.biometry_type)
}

/// Les invites Windows Hello bloquent jusqu'à la réponse de l'utilisateur : elles ne
/// doivent pas tourner sur le thread principal, sinon la fenêtre se fige.
#[cfg(not(target_os = "macos"))]
async fn run_biometry<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| "L’authentification biométrique a été interrompue.".to_string())?
}

#[cfg(not(target_os = "macos"))]
fn map_biometry_status(app: &AppHandle) -> Result<BiometryUiStatus, String> {
    let status = app.biometry().status().map_err(|error| error.to_string())?;
    let is_enabled = app
        .biometry()
        .has_data(biometry_data_options())
        .unwrap_or(false);

    Ok(BiometryUiStatus {
        is_available: status.is_available,
        is_enabled,
        biometry_type: biometry_type_label(&status),
        error: status.error,
    })
}

#[tauri::command]
fn auth_status(state: State<AppState>) -> Result<AuthStatus, String> {
    Ok(state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .auth_status())
}

#[tauri::command]
#[cfg(not(target_os = "macos"))]
async fn biometrie_status(app: AppHandle) -> Result<BiometryUiStatus, String> {
    run_biometry(move || map_biometry_status(&app)).await
}

#[tauri::command]
#[cfg(target_os = "macos")]
fn biometrie_status() -> Result<BiometryUiStatus, String> {
    Ok(macos_biometry::status())
}

#[tauri::command]
#[cfg(not(target_os = "macos"))]
async fn activer_biometrie(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    password: String,
) -> Result<BiometryUiStatus, String> {
    let stamp = state.approve(&window, Action::Biometry(true)).await?;
    let vault_key = state
        .verify_approved(stamp, move |store| {
            store.unlock(password)?;
            store.vault_key_for_biometry()
        })
        .await?;

    let session = state.inner().clone();
    let mut vault_key = zeroize::Zeroizing::new(vault_key);
    run_biometry(move || {
        let status = app.biometry().status().map_err(|error| error.to_string())?;
        if !status.is_available {
            return Err(status
                .error
                .unwrap_or_else(|| "Biometrie indisponible sur cet appareil.".to_string()));
        }

        stamp.recheck(&session)?;
        app.biometry()
            .set_data(SetDataOptions {
                domain: BIOMETRY_DOMAIN.to_string(),
                name: BIOMETRY_MASTER_PASSWORD_NAME.to_string(),
                data: std::mem::take(&mut *vault_key),
            })
            .map_err(|error| error.to_string())?;

        map_biometry_status(&app)
    })
    .await
}

#[tauri::command]
#[cfg(target_os = "macos")]
async fn activer_biometrie(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    password: String,
) -> Result<BiometryUiStatus, String> {
    let stamp = state.approve(&window, Action::Biometry(true)).await?;
    let vault_key = state
        .verify_approved(stamp, move |store| {
            store.unlock(password)?;
            store.vault_key_for_biometry()
        })
        .await?;

    let vault_key = zeroize::Zeroizing::new(vault_key);
    stamp.recheck(&state)?;
    macos_biometry::store_password(&vault_key)
}

#[tauri::command]
#[cfg(not(target_os = "macos"))]
async fn desactiver_biometrie(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BiometryUiStatus, String> {
    let stamp = state.approve(&window, Action::Biometry(false)).await?;
    let session = state.inner().clone();
    run_biometry(move || {
        stamp.recheck(&session)?;
        app.biometry()
            .remove_data(biometry_data_options())
            .map_err(|error| error.to_string())?;
        map_biometry_status(&app)
    })
    .await
}

#[tauri::command]
#[cfg(target_os = "macos")]
async fn desactiver_biometrie(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<BiometryUiStatus, String> {
    state.approve(&window, Action::Biometry(false)).await?;
    macos_biometry::remove_password()
}

#[tauri::command]
#[cfg(not(target_os = "macos"))]
async fn deverrouiller_biometrie(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AuthStatus, String> {
    let epoch = state.epoch()?;
    let data = run_biometry(move || {
        app.biometry()
            .get_data(GetDataOptions {
                domain: BIOMETRY_DOMAIN.to_string(),
                name: BIOMETRY_MASTER_PASSWORD_NAME.to_string(),
                reason: "Deverrouiller Clave".to_string(),
                cancel_title: Some("Annuler".to_string()),
            })
            .map_err(|error| error.to_string())
    })
    .await?;

    unlock_from_biometry(&state, epoch, data.data).await
}

#[tauri::command]
#[cfg(target_os = "macos")]
async fn deverrouiller_biometrie(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    let epoch = state.epoch()?;
    let password = tauri::async_runtime::spawn_blocking(macos_biometry::load_password)
        .await
        .map_err(|_| "L’authentification Touch ID a été interrompue.".to_string())??;
    unlock_from_biometry(&state, epoch, password).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SetupResult {
    #[serde(flatten)]
    status: AuthStatus,
    recovery_key: String,
}

#[tauri::command]
async fn setup_master_password(
    state: State<'_, AppState>,
    password: String,
) -> Result<SetupResult, String> {
    state
        .authenticate(false, move |store| {
            let recovery_key = store.setup_master_password(password)?;
            Ok(SetupResult {
                status: store.prepare_open(),
                recovery_key,
            })
        })
        .await
}

#[tauri::command]
async fn creer_cle_recuperation(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    password: String,
) -> Result<SessionReply<SecretReply>, String> {
    let password = zeroize::Zeroizing::new(password);
    let stamp = state.approve(&window, Action::Recovery).await?;
    let key = state
        .verify_approved(stamp, move |store| {
            store.create_recovery_key(password.to_string())
        })
        .await?;
    Ok(SessionReply {
        state: state.inner().clone(),
        stamp,
        value: SecretReply(zeroize::Zeroizing::new(key)),
    })
}

#[tauri::command]
async fn recuperer_coffre(
    app: AppHandle,
    state: State<'_, AppState>,
    cle_recuperation: String,
    nouveau_password: String,
) -> Result<AuthStatus, String> {
    let status = state
        .authenticate(false, move |store| {
            store.recover_with_key(cle_recuperation, nouveau_password)?;
            Ok(store.prepare_open())
        })
        .await?;

    // Révoquer l’enrôlement biométrique après une récupération.
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        let _ = macos_biometry::remove_password();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app.biometry().remove_data(biometry_data_options());

    Ok(status)
}

#[tauri::command]
async fn verifier_fuites(state: State<'_, AppState>) -> Result<breach::BreachReport, String> {
    let epoch = state.epoch()?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let categories = state
            .active_session(epoch)?
            .load()
            .map_err(|error| error.to_string())?;
        let report = breach::check_categories(categories, |prefix| {
            drop(state.active_session(epoch)?);
            breach::fetch_range(prefix)
        })?;
        drop(state.active_session(epoch)?);
        Ok(report)
    })
    .await
    .map_err(|_| "La vérification a été interrompue.".to_string())?
}

/// Domaines dont le service propose un code 2FA (TOTP), pour ne recommander
/// la 2FA que là où elle existe.
#[tauri::command]
async fn domaines_2fa(app: AppHandle) -> Result<Vec<String>, String> {
    let cache_dir = app.path().app_data_dir().ok();
    tauri::async_runtime::spawn_blocking(move || two_factor::supported_domains(cache_dir))
        .await
        .map_err(|_| "La lecture de l’annuaire 2FA a été interrompue.".to_string())?
}

#[tauri::command]
async fn partager_acces(
    window: tauri::WebviewWindow,
    reference: String,
    state: State<'_, AppState>,
    categorie: String,
    index: usize,
    serveur: String,
    options: share::ShareOptions,
) -> Result<SessionReply<share::ShareLink>, String> {
    let server = share::normalize_server_url(&serveur)?.to_string();
    if server.len() > 256
        || !(share::MIN_TTL_SECONDS..=share::MAX_TTL_SECONDS).contains(&options.ttl_seconds)
    {
        return Err("Adresse ou durée de partage invalide.".into());
    }
    let target = Target {
        categorie,
        index,
        reference,
    };
    let (stamp, payload) = one_entry(
        &window,
        &state,
        &target,
        Action::Share(server.clone(), options),
        |entry| Ok(share::build_payload(entry, &options)),
    )
    .await?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        {
            let store = state.active_session(stamp.epoch)?;
            stamp.check(&state, &store)?;
        }
        let value = share::share_entry(&server, payload, options)?;
        Ok(SessionReply {
            state,
            stamp,
            value,
        })
    })
    .await
    .map_err(|_| "Le partage a été interrompu.".to_string())?
}

#[tauri::command]
fn protection_ecran_status(state: State<ScreenProtectionRuntime>) -> ScreenProtectionStatus {
    state.status()
}

#[tauri::command]
async fn definir_protection_ecran(
    window: tauri::WebviewWindow,
    session: State<'_, AppState>,
    app: AppHandle,
    state: State<'_, ScreenProtectionRuntime>,
    enabled: bool,
) -> Result<ScreenProtectionStatus, String> {
    let stamp = session.approve(&window, Action::Screen(enabled)).await?;
    // L’application du réglage peut solliciter le thread principal de Tauri.
    stamp.recheck(&session)?;
    state.set_enabled(&app, enabled)
}

/// Adresse de la page de changement de mot de passe d'un site (W3C
/// `/.well-known/change-password`), ou sa page d'accueil si le site ne la propose pas.
#[tauri::command]
async fn url_changement_mot_de_passe(site: String) -> Result<String, String> {
    // Même protection SSRF que les favicons : adresses publiques uniquement,
    // chaque redirection revalidée.
    tauri::async_runtime::spawn_blocking(move || {
        resolve_change_password_url(&site, |url| {
            safe_fetch::safe_get(url, "text/html,*/*", BROWSER_USER_AGENT, 2 * 1024 * 1024)
                .ok()
                .map(|_| 200)
        })
    })
    .await
    .map_err(|error| format!("Recherche de la page impossible: {error}"))?
}

fn resolve_change_password_url(
    site: &str,
    status_of: impl Fn(&str) -> Option<u16>,
) -> Result<String, String> {
    let normalized = normalize_site_input(site)?;
    if normalized.is_empty() {
        return Err("Aucun site web n’est associé à cet accès.".to_string());
    }
    let url = Url::parse(&normalized).map_err(|_| "Adresse du site invalide.".to_string())?;
    if url.host_str().is_none() || !matches!(url.scheme(), "http" | "https") {
        return Err("Adresse du site invalide.".to_string());
    }
    let origin = url.origin().ascii_serialization();
    let well_known = format!("{origin}/.well-known/change-password");

    // Un site qui répond 200 à n'importe quelle adresse ne prouve rien :
    // la spécification recommande de sonder une ressource qui ne doit pas exister.
    let supports = matches!(status_of(&well_known), Some(200..=299))
        && !matches!(
            status_of(&format!(
                "{origin}/.well-known/resource-that-should-not-exist-whose-status-code-should-not-be-200"
            )),
            Some(200..=299)
        );
    Ok(if supports {
        well_known
    } else {
        format!("{origin}/")
    })
}

#[tauri::command]
fn verrouillage_systeme_status(
    state: State<SystemLockRuntime>,
) -> Result<SystemLockStatus, String> {
    state.status()
}

#[tauri::command]
async fn definir_verrouillage_systeme(
    window: tauri::WebviewWindow,
    session: State<'_, AppState>,
    state: State<'_, SystemLockRuntime>,
    on_session_lock: bool,
    on_sleep: bool,
) -> Result<SystemLockStatus, String> {
    let stamp = session
        .approve(&window, Action::System(on_session_lock, on_sleep))
        .await?;
    let store = session.active_session(stamp.epoch)?;
    stamp.check(&session, &store)?;
    state.set_config(SystemLockConfig {
        on_session_lock,
        on_sleep,
    })
}

#[tauri::command]
async fn unlock(state: State<'_, AppState>, password: String) -> Result<AuthStatus, String> {
    state
        .authenticate(false, move |store| {
            store.unlock(password)?;
            Ok(store.prepare_open())
        })
        .await
}

#[tauri::command]
async fn changer_mot_de_passe_maitre(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    ancien_password: String,
    nouveau_password: String,
) -> Result<AuthStatus, String> {
    #[cfg(target_os = "macos")]
    let touch_id_was_enabled = macos_biometry::is_enabled();

    let stamp = state.approve(&window, Action::Master).await?;
    let (auth_status, _vault_key) = state
        .verify_approved(stamp, move |store| {
            store.change_master_password(ancien_password, nouveau_password)?;
            #[cfg(target_os = "macos")]
            let key = store
                .vault_key_for_biometry()
                .ok()
                .map(zeroize::Zeroizing::new);
            #[cfg(not(target_os = "macos"))]
            let key = ();
            Ok((store.auth_status(), key))
        })
        .await?;

    // Touch ID conserve la clé du coffre, inchangée : elle est réécrite pour
    // convertir un ancien enrôlement qui contenait le mot de passe maître.
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        if touch_id_was_enabled
            && _vault_key
                .as_deref()
                .map_or(true, |key| macos_biometry::store_password(key).is_err())
        {
            let _ = macos_biometry::remove_password();
        }
    }
    // Windows Hello conserverait l'ancien mot de passe (le réenregistrer exigerait une
    // nouvelle invite) : on le retire, l'interface propose alors de le réactiver.
    #[cfg(not(target_os = "macos"))]
    let _ = app.biometry().remove_data(biometry_data_options());

    Ok(auth_status)
}

#[tauri::command]
fn signaler_activite(
    state: State<AppState>,
    delai_ms: u64,
    ouverture: Option<String>,
) -> Result<(), String> {
    let mut store = state.store.lock().map_err(|_| "Le coffre est indisponible.")?;
    if let Some(ticket) = ouverture {
        store.confirm_open(&ticket).map_err(|error| error.to_string())?;
    }
    store.record_activity(delai_ms).map_err(|error| error.to_string())
}

#[tauri::command]
fn lock(app: AppHandle, state: State<AppState>) -> Result<AuthStatus, String> {
    let mut store = state.store.lock().unwrap_or_else(|error| error.into_inner());
    store.lock();
    let status = store.auth_status();
    drop(store);
    desktop_autofill::reset(&app);
    clear_icon_cache();
    secure_clipboard::clear(&app, true);
    Ok(status)
}

#[tauri::command]
fn charger(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<AppState>,
    ouverture: Option<String>,
) -> Result<View, String> {
    use tauri::Emitter;
    main_only(window.label())?;
    let mut store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;
    let was_open = store.require_unlocked().is_ok();
    let result = store
        .finish_open(ouverture)
        .map(|data| project(&store, data));
    let relocked = was_open && !store.has_session_key();
    drop(store);
    if relocked {
        secure_clipboard::clear(&app, true);
        desktop_autofill::reset(&app);
        clear_icon_cache();
        let _ = app.emit("system-locked", "lecture");
    }
    result.map_err(|error| error.to_string())
}

#[tauri::command]
fn ajouter(
    state: State<AppState>,
    categorie: String,
    plateforme: String,
    email: String,
    mdp: String,
    site: String,
    notes: String,
    totp_secret: String,
    icon_url: String,
    tags: Option<Vec<String>>,
) -> Result<(), String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .add_password(
            categorie,
            PasswordEntry {
                plateforme,
                email,
                mdp,
                site,
                notes,
                totp_secret,
                icon_url,
                tags: tags.unwrap_or_default(),
                ..Default::default()
            },
        )
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn modifier(
    window: tauri::WebviewWindow,
    state: State<AppState>,
    categorie: String,
    index: usize,
    reference: String,
    plateforme: String,
    email: String,
    mdp: Option<String>,
    site: String,
    notes: Option<String>,
    totp_secret: Option<String>,
    icon_url: String,
    tags: Option<Vec<String>>,
) -> Result<(), String> {
    let store = state.store.lock().map_err(|_| "Coffre indisponible.")?;
    main_only(window.label())?;
    let target = Target {
        categorie,
        index,
        reference,
    };
    let updated = selected(&store, &target, |old| {
        Ok(PasswordEntry {
            plateforme,
            email,
            site,
            icon_url,
            tags: tags.unwrap_or_default(),
            mdp: mdp.unwrap_or_else(|| old.mdp.clone()),
            notes: notes.unwrap_or_else(|| old.notes.clone()),
            totp_secret: totp_secret.unwrap_or_else(|| old.totp_secret.clone()),
            ..Default::default()
        })
    })?;
    store
        .update_password(target.categorie, index, updated)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn supprimer_acces(
    state: State<AppState>,
    categorie: String,
    index: usize,
) -> Result<View, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;

    store
        .delete_password(categorie, index)
        .map_err(|error| error.to_string())?;
    store
        .load()
        .map(|data| project(&store, data))
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn fusionner_doublons(
    state: State<AppState>,
    categorie_gardee: String,
    index_garde: usize,
    categorie_retiree: String,
    index_retire: usize,
) -> Result<View, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;
    store
        .merge_duplicates(
            categorie_gardee,
            index_garde,
            categorie_retiree,
            index_retire,
        )
        .map_err(|error| error.to_string())?;
    store
        .load()
        .map(|data| project(&store, data))
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn ajouter_categorie(state: State<AppState>, categorie: String) -> Result<(), String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .add_category(categorie)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn renommer_categorie(
    state: State<AppState>,
    ancien_nom: String,
    nouveau_nom: String,
) -> Result<(), String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .rename_category(ancien_nom, nouveau_nom)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn supprimer_categorie(state: State<AppState>, categorie: String) -> Result<View, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;

    store
        .delete_category(categorie)
        .map_err(|error| error.to_string())?;
    store
        .load()
        .map(|data| project(&store, data))
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn generer() -> String {
    PasswordStore::generate_password()
}

#[tauri::command]
fn charger_historique(state: State<AppState>) -> Result<Vec<Activity>, String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .history()
        .map(|rows| {
            rows.into_iter()
                .map(|r| Activity::from_entry(r.categorie, r.timestamp, r.entry))
                .collect()
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn charger_corbeille(state: State<AppState>) -> Result<Vec<Activity>, String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .trash()
        .map(|rows| {
            rows.into_iter()
                .map(|r| Activity::from_entry(r.categorie, r.timestamp, r.entry))
                .collect()
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn restaurer_corbeille(state: State<AppState>, index: usize) -> Result<View, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.")?;
    store
        .restore_trash(index)
        .map(|data| project(&store, data))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn vider_corbeille(state: State<AppState>) -> Result<(), String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .empty_trash()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn supprimer_corbeille(state: State<AppState>, index: usize) -> Result<(), String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .delete_trash(index)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn restaurer_historique(state: State<AppState>, index: usize) -> Result<View, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.")?;
    store
        .restore_history(index)
        .map(|data| project(&store, data))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn definir_favori(
    state: State<AppState>,
    categorie: String,
    index: usize,
    favorite: bool,
) -> Result<View, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.")?;
    store
        .set_favorite(categorie, index, favorite)
        .map(|data| project(&store, data))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn marquer_consulte(state: State<AppState>, categorie: String, index: usize) -> Result<(), String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .mark_accessed(categorie, index)
        .map_err(|e| e.to_string())
}

fn fallback_label(site: &str) -> String {
    let host = Url::parse(site)
        .ok()
        .and_then(|url| url.host_str().map(|host| host.to_string()))
        .unwrap_or_default()
        .trim_start_matches("www.")
        .to_string();
    let label_source = host.split('.').next().unwrap_or("??");
    let label: String = label_source
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(2)
        .collect::<String>()
        .to_uppercase();
    if label.is_empty() {
        "??".to_string()
    } else {
        label
    }
}

fn normalize_site_input(site: &str) -> Result<String, String> {
    let compact: String = site.trim().chars().filter(|c| !c.is_whitespace()).collect();
    if compact.is_empty() {
        return Ok(String::new());
    }

    let has_scheme = compact.starts_with("http://") || compact.starts_with("https://");
    let host_candidate = if has_scheme {
        compact
            .split_once("://")
            .map(|(_, rest)| rest)
            .unwrap_or(compact.as_str())
            .split(['/', '?', '#'])
            .next()
            .unwrap_or_default()
    } else {
        compact.split(['/', '?', '#']).next().unwrap_or_default()
    }
    .to_string();
    let add_common_tld = !has_scheme
        && host_candidate.len() >= 2
        && host_candidate
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
        && !host_candidate.contains('.')
        && !host_candidate.contains(':')
        && !host_candidate.eq_ignore_ascii_case("localhost");

    let mut candidate = if has_scheme {
        compact
    } else {
        format!("https://{compact}")
    };
    if add_common_tld {
        candidate = candidate.replacen(&host_candidate, &format!("{host_candidate}.com"), 1);
    }

    let url = Url::parse(&candidate).map_err(|_| "Adresse du site invalide.".to_string())?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Adresse du site invalide.".to_string());
    }
    Ok(url.to_string().trim_end_matches('/').to_string())
}

// Asynchrone : la résolution enchaîne plusieurs requêtes réseau et ne doit
// pas bloquer le thread principal (la saisie du site gelait l'interface).
#[tauri::command]
async fn resoudre_icone_site(state: State<'_, AppState>, site: String) -> Result<SiteIcon, String> {
    state.require_open()?;
    tauri::async_runtime::spawn_blocking(move || resolve_site_icon(&site))
        .await
        .map_err(|_| "La recherche de l’icône a été interrompue.".to_string())?
}

fn resolve_site_icon(site: &str) -> Result<SiteIcon, String> {
    let normalized = normalize_site_input(&site)?;
    if normalized.is_empty() {
        return Ok(SiteIcon {
            icon_url: String::new(),
            source: "fallback".to_string(),
            fallback_label: "??".to_string(),
        });
    }

    let url = Url::parse(&normalized).map_err(|_| "Adresse du site invalide.".to_string())?;
    if url.host_str().is_none() {
        return Err("Adresse du site invalide.".to_string());
    }
    let origin = url.origin().ascii_serialization();

    let fallback_label = fallback_label(origin.as_str());
    // N’envoyer ni le nom du service ni la liste des domaines à un annuaire tiers.
    let (page_origin, page_icons) = discover_page_icon_urls(&origin);
    let mut candidates = page_icons;
    candidates.push(format!("{origin}/favicon.ico"));
    candidates.push(format!("{page_origin}/favicon.ico"));
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|candidate| seen.insert(candidate.clone()));

    let mut icon_url = String::new();
    let mut source = "fallback";
    for candidate in candidates {
        let resolved = cached_icon_data_url(&candidate);
        if !resolved.is_empty() {
            icon_url = resolved;
            source = "favicon";
            break;
        }
    }

    Ok(SiteIcon {
        icon_url,
        source: source.to_string(),
        fallback_label,
    })
}

fn html_attribute(tag: &str, attribute: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let start = lower.find(attribute)? + attribute.len();
    let rest = tag.get(start..)?.trim_start();
    let rest = rest.strip_prefix('=')?.trim_start();
    let first = rest.chars().next()?;
    if first == '\'' || first == '"' {
        let value = &rest[first.len_utf8()..];
        return value.find(first).map(|end| value[..end].to_string());
    }
    let end = rest
        .find(|character: char| character.is_whitespace() || character == '>')
        .unwrap_or(rest.len());
    Some(rest[..end].to_string())
}

fn extract_page_icon_urls(html: &str, origin: &str) -> Vec<String> {
    let lower = html.to_ascii_lowercase();
    let Ok(base) = Url::parse(origin) else {
        return Vec::new();
    };
    let mut cursor = 0;
    let mut icons = Vec::new();
    while let Some(relative_start) = lower[cursor..].find("<link") {
        let start = cursor + relative_start;
        let Some(relative_end) = lower[start..].find('>') else {
            break;
        };
        let end = start + relative_end + 1;
        let tag = &html[start..end];
        let tag_lower = &lower[start..end];
        if html_attribute(tag_lower, "rel")
            .is_some_and(|rel| rel.split_whitespace().any(|value| value.contains("icon")))
        {
            if let Some(href) = html_attribute(tag, "href") {
                if let Ok(url) = base.join(&href) {
                    if url.scheme() == "https" && url.origin() == base.origin() && icons.len() < 4 {
                        icons.push(url.to_string());
                    }
                }
            }
        }
        cursor = end;
    }
    icons.dedup();
    icons
}

/// Télécharge la page d'accueil (redirections suivies) et renvoie l'origine
/// finale ainsi que les icônes déclarées, les `apple-touch-icon` en premier.
fn discover_page_icon_urls(origin: &str) -> (String, Vec<String>) {
    let fallback = (origin.to_string(), Vec::new());
    // Les balises <link> sont dans le <head> : seul le début de la page est lu,
    // même quand la page entière dépasse la limite (Steam, Cloudflare…).
    let Ok(page) = safe_fetch::safe_get_prefix(
        origin,
        "text/html,application/xhtml+xml",
        BROWSER_USER_AGENT,
        512 * 1024,
    ) else {
        return fallback;
    };
    let final_origin = page.final_url.origin().ascii_serialization();
    let html = String::from_utf8_lossy(&page.bytes);
    let mut icons = extract_page_icon_urls(&html, page.final_url.as_str());
    icons.sort_by_key(|icon| !icon.contains("apple-touch"));
    (final_origin, icons)
}

/// Type d'image deviné depuis les premiers octets, pour les serveurs qui
/// servent un favicon en `application/octet-stream` ou `text/plain`.
fn sniff_image_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some("image/png")
    } else if bytes.starts_with(&[0, 0, 1, 0]) {
        Some("image/x-icon")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF8") {
        Some("image/gif")
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        let start = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]).to_ascii_lowercase();
        start.contains("<svg").then_some("image/svg+xml")
    }
}

/// Cache en mémoire uniquement : un cache sur disque révélerait en clair la liste
/// des sites du coffre, que le format scellé v4 protège justement.
fn cached_icon_data_url(url: &str) -> String {
    let cache = ICON_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(icon_url) = guard.get(url) {
            return icon_url.clone();
        }
    }

    let icon_url = fetch_icon_data_url(url).unwrap_or_default();
    if !icon_url.is_empty() {
        if let Ok(mut guard) = cache.lock() {
            guard.insert(url.to_string(), icon_url.clone());
        }
    }
    icon_url
}

/// Vide le cache d’icônes au verrouillage.
fn clear_icon_cache() {
    if let Some(cache) = ICON_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            guard.clear();
        }
    }
}

fn fetch_icon_data_url(url: &str) -> Option<String> {
    let resource = safe_fetch::safe_get(
        url,
        "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8",
        BROWSER_USER_AGENT,
        ICON_MAX_BYTES,
    )
    .ok()?;
    let declared_type = resource
        .content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let bytes = resource.bytes;
    if bytes.is_empty() {
        return None;
    }
    // Les octets font foi : une page HTML d'erreur servie en 200 est écartée.
    let content_type = match sniff_image_type(bytes.as_ref()) {
        Some(sniffed) => sniffed.to_string(),
        None if declared_type.starts_with("image/") && declared_type != "image/svg+xml" => {
            declared_type
        }
        None => return None,
    };
    icon_data_url(&content_type, bytes.as_ref())
}

fn icon_data_url(content_type: &str, bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() || bytes.len() > ICON_MAX_BYTES || !content_type.starts_with("image/") {
        return None;
    }
    Some(format!(
        "data:{};base64,{}",
        content_type,
        STANDARD.encode(bytes)
    ))
}

#[tauri::command]
fn previsualiser_import(
    state: State<AppState>,
    csv_text: String,
) -> Result<Vec<vault_view::Preview>, String> {
    let epoch = state.epoch()?;
    state.require_open()?;
    let entries = importers::parse_import_file(&zeroize::Zeroizing::new(csv_text))?;
    let batch = vault_view::Batch {
        id: PasswordStore::generate_password(),
        entries,
        expires: std::time::Instant::now() + Duration::from_secs(300),
    };
    let preview = batch.preview();
    state.active_session(epoch)?.import_batch = Some(batch);
    Ok(preview)
}

#[tauri::command]
fn annuler_import(state: State<AppState>, lot: String) -> Result<(), String> {
    let mut store = state.store.lock().map_err(|_| "Coffre indisponible.")?;
    if store.import_batch.as_ref().is_some_and(|b| b.id == lot) {
        store.import_batch = None;
    }
    Ok(())
}

fn import_candidates(store: &PasswordStore, entries: Vec<ImportCandidate>) -> Result<View, String> {
    let items = entries
        .into_iter()
        .map(|candidate| {
            let categorie = candidate.categorie.trim();
            let categorie = if categorie.is_empty() {
                DEFAULT_IMPORT_CATEGORY.to_string()
            } else {
                categorie.to_string()
            };
            (categorie, candidate.entry)
        })
        .collect();
    store.add_passwords(items).map_err(|e| e.to_string())?;
    store
        .load()
        .map(|data| project(&store, data))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn importer_selection(
    state: State<AppState>,
    entries: Vec<vault_view::Pick>,
) -> Result<View, String> {
    let mut store = state.store.lock().map_err(|_| "Coffre indisponible.")?;
    store.require_unlocked().map_err(|e| e.to_string())?;
    let selected = vault_view::Batch::take_current(&mut store.import_batch, entries)?;
    import_candidates(&store, selected)
}

#[tauri::command]
fn importer_navigateur(state: State<AppState>, csv_text: String) -> Result<View, String> {
    let epoch = state.epoch()?;
    state.require_open()?;
    let entries = importers::parse_import_file(&zeroize::Zeroizing::new(csv_text))?;
    let store = state.active_session(epoch)?;
    import_candidates(&store, entries)
}

#[derive(serde::Serialize)]
struct TotpCode {
    code: String,
    remaining: u64,
}

// Un verrouillage peut intervenir entre le retour de la commande et la sérialisation.
struct SessionReply<T> {
    state: AppState,
    stamp: Stamp,
    value: T,
}

impl<T: serde::Serialize> serde::Serialize for SessionReply<T> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let _guard = self
            .state
            .active_session(self.stamp.epoch)
            .map_err(serde::ser::Error::custom)?;
        self.stamp
            .check(&self.state, &_guard)
            .map_err(serde::ser::Error::custom)?;
        self.value.serialize(serializer)
    }
}

impl Drop for TotpCode {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.code);
    }
}

struct SecretReply(zeroize::Zeroizing<String>);
impl serde::Serialize for SecretReply {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

async fn one_entry<T>(
    window: &tauri::WebviewWindow,
    state: &AppState,
    target: &Target,
    operation: Action,
    action: impl FnOnce(&PasswordEntry) -> Result<T, String>,
) -> Result<(Stamp, T), String> {
    let mut permit = state
        .authorize(window, operation.clone(), Some(target))
        .await?;
    let store = state.store.lock().map_err(|_| "Coffre indisponible.")?;
    let stamp = permit.consume(state, &store, &operation, Some(target))?;
    let value = selected(&store, target, |entry| {
        stamp.check(state, &store)?;
        action(entry)
    })?;
    Ok((stamp, value))
}

async fn reply_for<T>(
    window: &tauri::WebviewWindow,
    state: &AppState,
    target: &Target,
    operation: Action,
    action: impl FnOnce(&PasswordEntry) -> Result<T, String>,
) -> Result<SessionReply<T>, String> {
    let (stamp, value) = one_entry(window, state, target, operation, action).await?;
    Ok(SessionReply {
        state: state.clone(),
        stamp,
        value,
    })
}

#[tauri::command]
async fn consulter_mot_de_passe(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    cible: Target,
) -> Result<SessionReply<SecretReply>, String> {
    reply_for(&window, &state, &cible, Action::Password, |e| {
        Ok(SecretReply(zeroize::Zeroizing::new(e.mdp.clone())))
    })
    .await
}

#[tauri::command]
async fn consulter_notes(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    cible: Target,
) -> Result<SessionReply<SecretReply>, String> {
    reply_for(&window, &state, &cible, Action::Notes, |e| {
        Ok(SecretReply(zeroize::Zeroizing::new(e.notes.clone())))
    })
    .await
}

#[tauri::command]
async fn consulter_cle_totp(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    cible: Target,
) -> Result<SessionReply<SecretReply>, String> {
    reply_for(&window, &state, &cible, Action::Seed, |e| {
        Ok(SecretReply(zeroize::Zeroizing::new(e.totp_secret.clone())))
    })
    .await
}

#[tauri::command]
async fn copier_mot_de_passe(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    cible: Target,
    delai_ms: u64,
) -> Result<(), String> {
    one_entry(
        &window,
        &state,
        &cible,
        Action::CopyPassword(delai_ms),
        |e| secure_clipboard::write(window.app_handle(), &e.mdp, delai_ms),
    )
    .await
    .map(|(_, result)| result)
}

#[tauri::command]
fn copier_texte(
    window: tauri::WebviewWindow,
    state: State<AppState>,
    texte: String,
    delai_ms: u64,
) -> Result<(), String> {
    let value = zeroize::Zeroizing::new(texte);
    main_only(window.label())?;
    let store = state.store.lock().map_err(|_| "Coffre indisponible.")?;
    store.require_unlocked().map_err(|e| e.to_string())?;
    secure_clipboard::write(window.app_handle(), &value, delai_ms)
}

#[tauri::command]
async fn analyser_coffre(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<health::Report, String> {
    main_only(window.label())?;
    let epoch = state.epoch()?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (data, key) = {
            let store = state.active_session(epoch)?;
            (
                vault_view::Scoped(store.load().map_err(|e| e.to_string())?),
                store.view_key.clone(),
            )
        };
        health::analyze(data, &key[..], unix_seconds()?, || {
            state.active_session(epoch).map(drop)
        })
    })
    .await
    .map_err(|_| "Analyse interrompue.".to_string())?
}

#[tauri::command]
async fn generer_totp(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    cible: Target,
    demande: Option<bool>,
) -> Result<SessionReply<TotpCode>, String> {
    reply_for(
        &window,
        &state,
        &cible,
        if demande.unwrap_or(false) {
            Action::Code
        } else {
            Action::PreviewCode
        },
        |e| totp_at(&e.totp_secret, unix_seconds()?),
    )
    .await
}

#[tauri::command]
async fn copier_totp(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    cible: Target,
    delai_ms: u64,
) -> Result<u64, String> {
    one_entry(&window, &state, &cible, Action::CopyCode(delai_ms), |e| {
        let otp = totp_at(&e.totp_secret, unix_seconds()?)?;
        secure_clipboard::write(window.app_handle(), &otp.code, delai_ms)?;
        Ok(otp.remaining)
    })
    .await
    .map(|(_, result)| result)
}

fn unix_seconds() -> Result<u64, String> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .map_err(|_| "Horloge indisponible.".into())
}

fn totp_at(secret: &str, now: u64) -> Result<TotpCode, String> {
    let normalized = zeroize::Zeroizing::new(normalize_totp_secret(secret)?);
    let key = zeroize::Zeroizing::new(
        data_encoding::BASE32_NOPAD
            .decode(normalized.as_bytes())
            .map_err(|_| "Clé 2FA invalide.")?,
    );
    let counter = now / 30;
    let mut mac =
        Hmac::<Sha1>::new_from_slice(&key).map_err(|_| "Clé 2FA invalide.".to_string())?;
    mac.update(&counter.to_be_bytes());
    let bytes = mac.finalize().into_bytes();
    let offset = (bytes[19] & 0x0f) as usize;
    let value = (((bytes[offset] & 0x7f) as u32) << 24)
        | ((bytes[offset + 1] as u32) << 16)
        | ((bytes[offset + 2] as u32) << 8)
        | bytes[offset + 3] as u32;
    Ok(TotpCode {
        code: format!("{:06}", value % 1_000_000),
        remaining: 30 - now % 30,
    })
}

fn normalize_totp_secret(secret: &str) -> Result<String, String> {
    let raw = secret.trim();
    let mut normalized = if raw
        .get(..10)
        .is_some_and(|s| s.eq_ignore_ascii_case("otpauth://"))
    {
        let url = Url::parse(raw).map_err(|_| "Clé 2FA invalide.".to_string())?;
        url.query_pairs()
            .find(|(key, _)| key.eq_ignore_ascii_case("secret"))
            .map(|(_, value)| value.into_owned())
            .unwrap_or_default()
    } else {
        raw.to_string()
    };
    normalized.retain(|c| !c.is_whitespace() && c != '=');
    normalized.make_ascii_uppercase();
    if normalized.is_empty() {
        Err("Clé 2FA invalide.".to_string())
    } else {
        Ok(normalized)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        extract_page_icon_urls, icon_data_url, normalize_site_input, normalize_totp_secret,
        resolve_change_password_url, resolve_site_icon, should_keep_running_after_close,
        sniff_image_type, UnlockGuard, FREE_UNLOCK_ATTEMPTS, MAX_UNLOCK_DELAY,
    };
    use std::time::Duration;

    #[test]
    fn closing_the_main_window_keeps_clave_running_for_autofill() {
        assert!(should_keep_running_after_close("main"));
        assert!(!should_keep_running_after_close("secondary"));
    }

    #[test]
    fn late_reply_is_rejected_even_after_unlock() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let mut store =
            super::PasswordStore::new(path.join("data"), path.join("key"), path.join("auth"));
        let pass = "test local de session 42!";
        store.setup_master_password(pass.into()).unwrap();
        let state = super::AppState {
            store: std::sync::Arc::new(std::sync::Mutex::new(store)),
            unlock_guard: Default::default(),
            gate: Default::default(),
        };
        let reply = super::SessionReply {
            state: state.clone(),
            stamp: state.stamp().unwrap(),
            value: super::SecretReply(zeroize::Zeroizing::new("choisi".into())),
        };
        assert_eq!(serde_json::to_string(&reply).unwrap(), r#""choisi""#);
        state.store.lock().unwrap().lock();
        assert!(serde_json::to_string(&reply).is_err());
        state.store.lock().unwrap().unlock(pass.into()).unwrap();
        assert!(serde_json::to_string(&reply).is_err());
    }

    #[test]
    fn totp_matches_rfc6238_six_digit_suffix() {
        let otp = super::totp_at("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59).unwrap();
        assert_eq!(otp.code, "287082");
        assert_eq!(otp.remaining, 1);
        assert!(super::totp_at("!!!!", 59).is_err());
    }

    #[test]
    fn normalize_totp_secret_accepts_raw_secret_and_otpauth_uri() {
        assert_eq!(
            normalize_totp_secret(" jbsw y3dp ehpk 3pxp== ").unwrap(),
            "JBSWY3DPEHPK3PXP"
        );
        assert_eq!(
            normalize_totp_secret("otpauth://totp/Clave:test?secret=jbswy3dpehpk3pxp&issuer=Clave")
                .unwrap(),
            "JBSWY3DPEHPK3PXP"
        );
    }

    #[test]
    fn change_password_url_uses_well_known_when_supported() {
        let url = resolve_change_password_url("github.com/login", |url| {
            Some(if url.ends_with("/change-password") {
                200
            } else {
                404
            })
        })
        .unwrap();
        assert_eq!(url, "https://github.com/.well-known/change-password");
    }

    #[test]
    fn change_password_url_falls_back_to_homepage() {
        let missing =
            resolve_change_password_url("https://exemple.fr/compte", |_| Some(404)).unwrap();
        assert_eq!(missing, "https://exemple.fr/");

        let catch_all = resolve_change_password_url("exemple.fr", |_| Some(200)).unwrap();
        assert_eq!(catch_all, "https://exemple.fr/");

        let offline = resolve_change_password_url("exemple.fr", |_| None).unwrap();
        assert_eq!(offline, "https://exemple.fr/");

        assert!(resolve_change_password_url("  ", |_| Some(200)).is_err());
    }

    #[test]
    fn normalize_site_input_accepts_common_shorthand() {
        assert_eq!(
            normalize_site_input(" google.com ").unwrap(),
            "https://google.com"
        );
        assert_eq!(
            normalize_site_input("google").unwrap(),
            "https://google.com"
        );
        assert_eq!(
            normalize_site_input("www.exemple.fr/login").unwrap(),
            "https://www.exemple.fr/login"
        );
    }

    #[test]
    fn resolve_site_icon_uses_fallback_when_remote_icon_is_unavailable() {
        let icon = resolve_site_icon("http://localhost:1").unwrap();

        assert_eq!(icon.icon_url, "");
        assert_eq!(icon.source, "fallback");
        assert_eq!(icon.fallback_label, "LO");
    }

    #[test]
    fn site_addresses_cannot_embed_credentials() {
        assert!(normalize_site_input("https://user:code@example.org").is_err());
    }

    #[test]
    fn page_icon_discovery_supports_standard_and_apple_icons() {
        let html = r#"<html><head>
            <link rel="icon" href="/assets/favicon.png">
            <link href='/touch.png' rel='apple-touch-icon'>
            <link href='https://cdn.example.com/tracker.png' rel='icon'>
        </head></html>"#;

        assert_eq!(
            extract_page_icon_urls(html, "https://example.com"),
            vec![
                "https://example.com/assets/favicon.png",
                "https://example.com/touch.png",
            ]
        );
    }

    #[test]
    fn favicons_served_with_a_generic_type_are_recognised() {
        assert_eq!(sniff_image_type(&[0, 0, 1, 0, 1]), Some("image/x-icon"));
        assert_eq!(sniff_image_type(b"\x89PNG\r\n"), Some("image/png"));
        assert_eq!(
            sniff_image_type(br#"<?xml version="1.0"?><svg></svg>"#),
            Some("image/svg+xml")
        );
        assert_eq!(sniff_image_type(b"<!doctype html>"), None);
    }

    #[test]
    fn protected_actions_do_not_reopen_locked_or_expired_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let store = super::PasswordStore::new(
            dir.path().join("vault"),
            dir.path().join("key"),
            dir.path().join("auth"),
        );
        let state = super::AppState {
            store: std::sync::Arc::new(std::sync::Mutex::new(store)),
            unlock_guard: Default::default(),
            gate: Default::default(),
        };
        let epoch = state.epoch().unwrap();
        assert!(state.verify(epoch, true, |_| Ok(())).is_err());
        state.store.lock().unwrap().lock();
        assert!(state.verify(epoch, false, |_| Ok(())).is_err());
        let next = state.epoch().unwrap();
        for _ in 0..FREE_UNLOCK_ATTEMPTS {
            let _ = state.verify::<()>(next, false, |_| {
                Err(super::store::StoreError::InvalidRecoveryKey)
            });
        }
        assert!(state.verify(next, false, |_| Ok(())).is_err());
    }

    #[test]
    fn unlock_attempts_are_throttled_after_repeated_failures() {
        let start = std::time::Instant::now();
        let mut guard = UnlockGuard::default();
        for _ in 0..FREE_UNLOCK_ATTEMPTS - 1 {
            guard.record(false, start);
            assert!(guard.check(start).is_ok());
        }
        guard.record(false, start);
        assert!(guard.check(start).is_err());
        assert!(guard.check(start + Duration::from_secs(2)).is_ok());
        guard.record(false, start);
        assert!(guard.check(start + Duration::from_secs(1)).is_err());
        for _ in 0..40 {
            guard.record(false, start);
        }
        assert!(guard.check(start + MAX_UNLOCK_DELAY).is_ok());
        guard.record(true, start);
        assert!(guard.check(start).is_ok());
        assert_eq!(guard.failures, 0);
    }

    #[test]
    fn icon_data_url_embeds_downloaded_favicon_bytes() {
        let url = icon_data_url("image/x-icon", b"ico").unwrap();

        assert_eq!(url, "data:image/x-icon;base64,aWNv");
    }
}

#[tauri::command]
async fn exporter(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    password: String,
) -> Result<SessionReply<String>, String> {
    let password = zeroize::Zeroizing::new(password);
    let mut permit = state.authorize(&window, Action::Export, None).await?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let value;
        let stamp;
        {
            let store = state.store.lock().map_err(|_| "Coffre indisponible.")?;
            stamp = permit.consume(&state, &store, &Action::Export, None)?;
            value = store
                .export_backup(password.to_string())
                .map_err(|e| e.to_string())?;
        }
        Ok(SessionReply {
            state,
            stamp,
            value,
        })
    })
    .await
    .map_err(|_| "La sauvegarde a été interrompue.".to_string())?
}

#[tauri::command]
async fn importer(
    state: State<'_, AppState>,
    password: String,
    backup_json: String,
) -> Result<View, String> {
    let epoch = state.epoch()?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = state.active_session(epoch)?;
        store
            .import_backup(password, backup_json)
            .map(|data| project(&store, data))
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|_| "L’import a été interrompu.".to_string())?
}

fn should_keep_running_after_close(window_label: &str) -> bool {
    window_label == "main"
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Barre de menus macOS en français, avec « Réglages… » (⌘,) comme dans les apps natives.
/// Le menu Édition est indispensable : sans lui, ⌘C / ⌘V / ⌘A ne marchent pas dans la vue web.
#[cfg(target_os = "macos")]
fn macos_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use tauri::menu::{AboutMetadata, PredefinedMenuItem, Submenu};

    let about = AboutMetadata {
        name: Some("Clave".into()),
        version: Some(app.package_info().version.to_string()),
        ..Default::default()
    };
    let settings = MenuItem::with_id(app, "settings", "Réglages…", true, Some("Cmd+,"))?;
    let lock = MenuItem::with_id(
        app,
        "lock",
        "Verrouiller le coffre",
        true,
        Some("Cmd+Shift+L"),
    )?;
    let search = MenuItem::with_id(app, "search", "Rechercher…", true, Some("Cmd+K"))?;

    let app_menu = Submenu::with_items(
        app,
        "Clave",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("À propos de Clave"), Some(about))?,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some("Services"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("Masquer Clave"))?,
            &PredefinedMenuItem::hide_others(app, Some("Masquer les autres"))?,
            &PredefinedMenuItem::show_all(app, Some("Tout afficher"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, Some("Quitter Clave"))?,
        ],
    )?;
    let vault_menu = Submenu::with_items(app, "Coffre", true, &[&search, &lock])?;
    let edit_menu = Submenu::with_items(
        app,
        "Édition",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("Annuler"))?,
            &PredefinedMenuItem::redo(app, Some("Rétablir"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("Couper"))?,
            &PredefinedMenuItem::copy(app, Some("Copier"))?,
            &PredefinedMenuItem::paste(app, Some("Coller"))?,
            &PredefinedMenuItem::select_all(app, Some("Tout sélectionner"))?,
        ],
    )?;
    let view_menu = Submenu::with_items(
        app,
        "Présentation",
        true,
        &[&PredefinedMenuItem::fullscreen(app, Some("Plein écran"))?],
    )?;
    let window_menu = Submenu::with_items(
        app,
        "Fenêtre",
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some("Réduire"))?,
            &PredefinedMenuItem::maximize(app, Some("Zoom"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, Some("Fermer la fenêtre"))?,
        ],
    )?;
    Menu::with_items(
        app,
        &[&app_menu, &vault_menu, &edit_menu, &view_menu, &window_menu],
    )
}

pub fn run() {
    // Avant toute connexion HTTPS (mises à jour comprises).
    pq_tls::install();
    let builder = tauri::Builder::default()
        // Doit être enregistré en premier : un second lancement (raccourci, menu Démarrer)
        // réaffiche la fenêtre existante au lieu de démarrer un autre processus qui se
        // disputerait le coffre, le port de remplissage automatique et l'icône de zone
        // de notification.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .manage(secure_clipboard::ClipboardState::default())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_biometry::init());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(macos_menu).on_menu_event(|app, event| {
        let action = event.id.as_ref();
        if matches!(action, "settings" | "lock" | "search") {
            use tauri::Emitter;
            show_main_window(app);
            let _ = app.emit("menu-action", action);
        }
    });

    builder
        .setup(|app| {
            let app_dir = app
                .path()
                .app_data_dir()
                .map_err(|error| format!("Dossier de donnees introuvable: {error}"))?;
            std::fs::create_dir_all(&app_dir)
                .map_err(|error| format!("Creation du dossier impossible: {error}"))?;
            // Ancien cache d’icônes sur disque : il révélait la liste des sites.
            let _ = std::fs::remove_dir_all(app_dir.join("favicon-cache"));

            let store = Arc::new(Mutex::new(PasswordStore::new(
                app_dir.join("passwords.json"),
                app_dir.join("secret.key"),
                app_dir.join("auth.json"),
            )));
            let autofill_runtime =
                AutofillRuntime::new(app_dir.join("autofill.json"), store.clone());
            if BROWSER_EXTENSION_ENABLED {
                autofill::start_server(autofill_runtime.clone(), app.handle().clone());
            }
            app.manage(AppState {
                store: store.clone(),
                unlock_guard: Arc::new(Mutex::new(UnlockGuard::default())),
                gate: Default::default(),
            });
            app.manage(autofill_runtime);
            app.manage(desktop_autofill::DesktopAutofill::default());
            desktop_autofill::start(app.handle().clone());

            let system_lock_runtime =
                SystemLockRuntime::new(app_dir.join("system_lock.json"), store.clone());
            system_lock::start(system_lock_runtime.clone(), app.handle().clone());
            app.manage(system_lock_runtime);

            let screen_protection =
                ScreenProtectionRuntime::new(app_dir.join("screen_protection.json"));
            if let Err(error) = screen_protection.apply(app.handle()) {
                eprintln!("{error}");
            }
            app.manage(screen_protection);

            let open_item = MenuItem::with_id(app, "open", "Ouvrir Clave", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quitter Clave", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &quit_item])?;
            let mut tray = TrayIconBuilder::new()
                .tooltip("Clave — coffre local")
                .menu(&menu)
                // macOS : un clic dans la barre des menus ouvre le menu, comme partout ailleurs.
                .show_menu_on_left_click(cfg!(target_os = "macos"))
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });
            // macOS : icône monochrome « template », que le système teinte selon le thème
            // de la barre des menus (l'icône couleur de l'app y paraît comme une tache).
            #[cfg(target_os = "macos")]
            {
                tray = tray
                    .icon(tauri::image::Image::from_bytes(include_bytes!(
                        "../icons/tray-template.png"
                    ))?)
                    .icon_as_template(true);
            }
            #[cfg(not(target_os = "macos"))]
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if should_keep_running_after_close(window.label()) {
                if matches!(event, WindowEvent::Focused(true))
                    && window
                        .try_state::<desktop_autofill::DesktopAutofill>()
                        .is_some()
                {
                    desktop_autofill::reset(window.app_handle());
                }
                if matches!(
                    event,
                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
                ) {
                    if let Some(state) = window.try_state::<AppState>() {
                        state.gate.closed();
                    }
                }
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            auth_status,
            biometrie_status,
            activer_biometrie,
            desactiver_biometrie,
            deverrouiller_biometrie,
            setup_master_password,
            creer_cle_recuperation,
            recuperer_coffre,
            unlock,
            changer_mot_de_passe_maitre,
            lock,
            signaler_activite,
            charger,
            consulter_mot_de_passe,
            consulter_notes,
            consulter_cle_totp,
            copier_mot_de_passe,
            copier_totp,
            copier_texte,
            analyser_coffre,
            annuler_import,
            ajouter,
            modifier,
            supprimer_acces,
            fusionner_doublons,
            ajouter_categorie,
            renommer_categorie,
            supprimer_categorie,
            generer,
            charger_historique,
            charger_corbeille,
            restaurer_corbeille,
            vider_corbeille,
            supprimer_corbeille,
            restaurer_historique,
            definir_favori,
            marquer_consulte,
            resoudre_icone_site,
            previsualiser_import,
            importer_selection,
            importer_navigateur,
            generer_totp,
            exporter,
            importer,
            autofill_status,
            set_autofill_enabled,
            copier_code_liaison,
            rotate_autofill_token,
            set_desktop_autofill_enabled,
            suggestion_application,
            remplir_application,
            ignorer_application,
            ouvrir_clave_depuis_application,
            verifier_fuites,
            domaines_2fa,
            partager_acces,
            verrouillage_systeme_status,
            definir_verrouillage_systeme,
            protection_ecran_status,
            definir_protection_ecran,
            url_changement_mot_de_passe
        ])
        .build(tauri::generate_context!())
        .expect("erreur pendant l'execution de Clave")
        .run(|_app, _event| {
            // macOS : la fenêtre fermée n'est que masquée ; un clic sur l'icône du Dock
            // doit la faire réapparaître.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                show_main_window(_app);
            }
        });
}
