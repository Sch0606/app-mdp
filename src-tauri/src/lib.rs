mod autofill;
mod desktop_autofill;
#[cfg(any(target_os = "macos", test))]
mod biometry_errors;
mod breach;
mod importers;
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
use store::{ActivityRecord, AuthStatus, CategoryMap, PasswordEntry, PasswordStore, TrashRecord};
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

struct AppState {
    store: Arc<Mutex<PasswordStore>>,
    unlock_guard: Mutex<UnlockGuard>,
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
                Err(format!(
                    "Trop de tentatives. Réessayez dans {seconds} s."
                ))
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

/// Déverrouille avec la valeur lue dans le trousseau biométrique : la clé du coffre,
/// ou le mot de passe maître pour un enrôlement antérieur à cette version.
fn unlock_from_biometry(store: &mut PasswordStore, secret: String) -> Result<(), String> {
    match store.unlock_with_vault_key(&secret) {
        Ok(()) => Ok(()),
        Err(store::StoreError::InvalidKey) => store.unlock(secret).map_err(|error| error.to_string()),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
fn autofill_status(state: State<AutofillRuntime>) -> Result<AutofillStatus, String> {
    state.status()
}

#[tauri::command]
fn set_autofill_enabled(
    state: State<AutofillRuntime>,
    enabled: bool,
) -> Result<AutofillStatus, String> {
    state.set_enabled(enabled)
}

#[tauri::command]
fn rotate_autofill_token(state: State<AutofillRuntime>) -> Result<AutofillStatus, String> {
    state.rotate_token()
}

/// Asynchrone : sous Windows, créer une fenêtre depuis une commande
/// synchrone bloque l’application.
#[tauri::command]
async fn set_desktop_autofill_enabled(
    app: AppHandle,
    state: State<'_, AutofillRuntime>,
    enabled: bool,
) -> Result<AutofillStatus, String> {
    let status = state.set_desktop_enabled(enabled)?;
    if enabled {
        desktop_autofill::prepare_popup(&app);
    } else {
        desktop_autofill::close_popup(&app);
    }
    Ok(status)
}

#[tauri::command]
fn suggestion_application(
    state: State<desktop_autofill::DesktopAutofill>,
) -> Option<desktop_autofill::DesktopSuggestion> {
    state.suggestion()
}

#[tauri::command]
async fn remplir_application(app: AppHandle, category: String, index: usize) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || desktop_autofill::fill(&app, &category, index))
        .await
        .map_err(|_| "Le remplissage n’a pas pu se terminer.".to_string())?
}

#[tauri::command]
fn ignorer_application(app: AppHandle) {
    desktop_autofill::hide_popup(&app);
}

#[tauri::command]
fn ouvrir_clave_depuis_application(app: AppHandle) {
    desktop_autofill::hide_popup(&app);
    show_main_window(&app);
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
    app: AppHandle,
    state: State<'_, AppState>,
    password: String,
) -> Result<BiometryUiStatus, String> {
    if password.trim().len() < 8 {
        return Err("Mot de passe maitre invalide.".to_string());
    }

    let vault_key = {
        let mut store = state
            .store
            .lock()
            .map_err(|_| "Le coffre est indisponible.".to_string())?;
        store.unlock(password).map_err(|error| error.to_string())?;
        store
            .vault_key_for_biometry()
            .map_err(|error| error.to_string())?
    };

    run_biometry(move || {
        let status = app.biometry().status().map_err(|error| error.to_string())?;
        if !status.is_available {
            return Err(status
                .error
                .unwrap_or_else(|| "Biometrie indisponible sur cet appareil.".to_string()));
        }

        app.biometry()
            .set_data(SetDataOptions {
                domain: BIOMETRY_DOMAIN.to_string(),
                name: BIOMETRY_MASTER_PASSWORD_NAME.to_string(),
                data: vault_key,
            })
            .map_err(|error| error.to_string())?;

        map_biometry_status(&app)
    })
    .await
}

#[tauri::command]
#[cfg(target_os = "macos")]
fn activer_biometrie(state: State<AppState>, password: String) -> Result<BiometryUiStatus, String> {
    if password.trim().len() < 8 {
        return Err("Mot de passe maitre invalide.".to_string());
    }

    let vault_key = {
        let mut store = state
            .store
            .lock()
            .map_err(|_| "Le coffre est indisponible.".to_string())?;
        store.unlock(password).map_err(|error| error.to_string())?;
        store
            .vault_key_for_biometry()
            .map_err(|error| error.to_string())?
    };

    macos_biometry::store_password(&vault_key)
}

#[tauri::command]
#[cfg(not(target_os = "macos"))]
async fn desactiver_biometrie(app: AppHandle) -> Result<BiometryUiStatus, String> {
    run_biometry(move || {
        app.biometry()
            .remove_data(biometry_data_options())
            .map_err(|error| error.to_string())?;
        map_biometry_status(&app)
    })
    .await
}

#[tauri::command]
#[cfg(target_os = "macos")]
fn desactiver_biometrie() -> Result<BiometryUiStatus, String> {
    macos_biometry::remove_password()
}

#[tauri::command]
#[cfg(not(target_os = "macos"))]
async fn deverrouiller_biometrie(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AuthStatus, String> {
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

    let mut store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;
    unlock_from_biometry(&mut store, data.data)?;
    Ok(store.auth_status())
}

#[tauri::command]
#[cfg(target_os = "macos")]
async fn deverrouiller_biometrie(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    let password = tauri::async_runtime::spawn_blocking(macos_biometry::load_password)
        .await
        .map_err(|_| "L’authentification Touch ID a été interrompue.".to_string())??;
    let mut store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;
    unlock_from_biometry(&mut store, password)?;
    Ok(store.auth_status())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SetupResult {
    #[serde(flatten)]
    status: AuthStatus,
    recovery_key: String,
}

#[tauri::command]
fn setup_master_password(state: State<AppState>, password: String) -> Result<SetupResult, String> {
    let mut store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;

    let recovery_key = store
        .setup_master_password(password)
        .map_err(|error| error.to_string())?;
    Ok(SetupResult {
        status: store.auth_status(),
        recovery_key,
    })
}

#[tauri::command]
fn creer_cle_recuperation(state: State<AppState>, password: String) -> Result<String, String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .create_recovery_key(password)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn recuperer_coffre(
    app: AppHandle,
    state: State<AppState>,
    cle_recuperation: String,
    nouveau_password: String,
) -> Result<AuthStatus, String> {
    let mut store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;
    store
        .recover_with_key(cle_recuperation, nouveau_password)
        .map_err(|error| error.to_string())?;
    let status = store.auth_status();
    drop(store);

    // Le déverrouillage biométrique conserve l'ancien mot de passe : il devient invalide.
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
    let categories = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .load()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        breach::check_categories(&categories, breach::cached_range)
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
    state: State<'_, AppState>,
    categorie: String,
    index: usize,
    serveur: String,
    options: share::ShareOptions,
) -> Result<share::ShareLink, String> {
    let entry = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .load()
        .map_err(|error| error.to_string())?
        .get(&categorie)
        .and_then(|entries| entries.get(index))
        .cloned()
        .ok_or_else(|| "Accès introuvable.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || share::share_entry(&serveur, &entry, options))
        .await
        .map_err(|_| "Le partage a été interrompu.".to_string())?
}

#[tauri::command]
fn protection_ecran_status(state: State<ScreenProtectionRuntime>) -> ScreenProtectionStatus {
    state.status()
}

#[tauri::command]
fn definir_protection_ecran(
    app: AppHandle,
    state: State<ScreenProtectionRuntime>,
    enabled: bool,
) -> Result<ScreenProtectionStatus, String> {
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
fn definir_verrouillage_systeme(
    state: State<SystemLockRuntime>,
    on_session_lock: bool,
    on_sleep: bool,
) -> Result<SystemLockStatus, String> {
    state.set_config(SystemLockConfig {
        on_session_lock,
        on_sleep,
    })
}

#[tauri::command]
fn unlock(state: State<AppState>, password: String) -> Result<AuthStatus, String> {
    let mut guard = state
        .unlock_guard
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;
    guard.check(std::time::Instant::now())?;
    let mut store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;

    let result = store.unlock(password);
    match &result {
        Ok(()) => guard.record(true, std::time::Instant::now()),
        Err(store::StoreError::InvalidPassword) => guard.record(false, std::time::Instant::now()),
        Err(_) => {}
    }
    result.map_err(|error| error.to_string())?;
    Ok(store.auth_status())
}

#[tauri::command]
fn changer_mot_de_passe_maitre(
    app: AppHandle,
    state: State<AppState>,
    ancien_password: String,
    nouveau_password: String,
) -> Result<AuthStatus, String> {
    #[cfg(target_os = "macos")]
    let touch_id_was_enabled = macos_biometry::is_enabled();

    let mut store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;

    store
        .change_master_password(ancien_password, nouveau_password)
        .map_err(|error| error.to_string())?;
    let auth_status = store.auth_status();
    #[cfg(target_os = "macos")]
    let vault_key = store.vault_key_for_biometry().ok();
    drop(store);

    // Touch ID conserve la clé du coffre, inchangée : elle est réécrite pour
    // convertir un ancien enrôlement qui contenait le mot de passe maître.
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        if touch_id_was_enabled
            && vault_key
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
fn lock(state: State<AppState>) -> Result<AuthStatus, String> {
    let mut store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;

    store.lock();
    clear_icon_cache();
    Ok(store.auth_status())
}

#[tauri::command]
fn charger(state: State<AppState>) -> Result<CategoryMap, String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .load()
        .map_err(|error| error.to_string())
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
    state: State<AppState>,
    categorie: String,
    index: usize,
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
        .update_password(
            categorie,
            index,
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
fn supprimer_acces(
    state: State<AppState>,
    categorie: String,
    index: usize,
) -> Result<CategoryMap, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;

    store
        .delete_password(categorie, index)
        .map_err(|error| error.to_string())?;
    store.load().map_err(|error| error.to_string())
}

#[tauri::command]
fn fusionner_doublons(
    state: State<AppState>,
    categorie_gardee: String,
    index_garde: usize,
    categorie_retiree: String,
    index_retire: usize,
) -> Result<CategoryMap, String> {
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
    store.load().map_err(|error| error.to_string())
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
fn supprimer_categorie(state: State<AppState>, categorie: String) -> Result<CategoryMap, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;

    store
        .delete_category(categorie)
        .map_err(|error| error.to_string())?;
    store.load().map_err(|error| error.to_string())
}

#[tauri::command]
fn generer() -> String {
    PasswordStore::generate_password()
}

#[tauri::command]
fn charger_historique(state: State<AppState>) -> Result<Vec<ActivityRecord>, String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .history()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn charger_corbeille(state: State<AppState>) -> Result<Vec<TrashRecord>, String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .trash()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn restaurer_corbeille(state: State<AppState>, index: usize) -> Result<CategoryMap, String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .restore_trash(index)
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
fn restaurer_historique(state: State<AppState>, index: usize) -> Result<CategoryMap, String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .restore_history(index)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn definir_favori(
    state: State<AppState>,
    categorie: String,
    index: usize,
    favorite: bool,
) -> Result<CategoryMap, String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .set_favorite(categorie, index, favorite)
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
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("Adresse du site invalide.".to_string());
    }
    Ok(url.to_string().trim_end_matches('/').to_string())
}

// Asynchrone : la résolution enchaîne plusieurs requêtes réseau et ne doit
// pas bloquer le thread principal (la saisie du site gelait l'interface).
#[tauri::command]
async fn resoudre_icone_site(site: String, service: Option<String>) -> Result<SiteIcon, String> {
    tauri::async_runtime::spawn_blocking(move || {
        resolve_site_icon(&site, service.as_deref().unwrap_or_default())
    })
    .await
    .map_err(|_| "La recherche de l’icône a été interrompue.".to_string())?
}

fn resolve_site_icon(site: &str, service: &str) -> Result<SiteIcon, String> {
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
    let host = url.host_str().unwrap_or_default();
    // Icônes déclarées par le site d'abord (fidèles et lisibles en mode sombre),
    // puis /favicon.ico, le service d'icônes DuckDuckGo et enfin Simple Icons
    // pour retrouver une marque quand l'hôte est mal saisi.
    let (page_origin, page_icons) = discover_page_icon_urls(&origin);
    let mut candidates = page_icons;
    candidates.push(format!("{origin}/favicon.ico"));
    candidates.push(format!("{page_origin}/favicon.ico"));
    let icon_host = Url::parse(&page_origin)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
        .unwrap_or_else(|| host.to_string());
    if icon_host.contains('.') {
        candidates.push(format!("https://icons.duckduckgo.com/ip3/{icon_host}.ico"));
    }
    candidates.extend(brand_icon_urls(service, host));
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|candidate| seen.insert(candidate.clone()));

    let mut icon_url = String::new();
    let mut source = "fallback";
    for candidate in candidates {
        let resolved = cached_icon_data_url(&candidate);
        if !resolved.is_empty() {
            icon_url = resolved;
            source = if candidate.contains("cdn.simpleicons.org") {
                "brand"
            } else {
                "favicon"
            };
            break;
        }
    }

    Ok(SiteIcon {
        icon_url,
        source: source.to_string(),
        fallback_label,
    })
}

fn icon_slug(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn brand_icon_urls(service: &str, host: &str) -> Vec<String> {
    let words: Vec<String> = service
        .split(|character: char| !character.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(icon_slug)
        .collect();
    let mut slugs = Vec::new();
    let service_slug = words.join("");
    if !service_slug.is_empty() {
        slugs.push(service_slug);
        if let Some(last) = words.last() {
            if !last.ends_with('s') {
                let mut plural = words[..words.len().saturating_sub(1)].join("");
                plural.push_str(last);
                plural.push('s');
                slugs.push(plural);
            }
        }
    }
    let host_slug = icon_slug(
        host.trim_start_matches("www.")
            .split('.')
            .next()
            .unwrap_or_default(),
    );
    if !host_slug.is_empty() {
        slugs.push(host_slug);
    }
    slugs.sort();
    slugs.dedup();
    slugs
        .into_iter()
        .map(|slug| format!("https://cdn.simpleicons.org/{slug}?viewbox=auto"))
        .collect()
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
                    if matches!(url.scheme(), "http" | "https") {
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
    // Les balises <link> sont dans le <head> : inutile de lire toute la page.
    let Ok(page) = safe_fetch::safe_get(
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
fn previsualiser_import(csv_text: String) -> Result<Vec<ImportCandidate>, String> {
    importers::parse_import_file(&csv_text)
}

fn import_candidates(
    state: &State<AppState>,
    entries: Vec<ImportCandidate>,
) -> Result<CategoryMap, String> {
    let store = state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?;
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
    store.load().map_err(|e| e.to_string())
}

#[tauri::command]
fn importer_selection(
    state: State<AppState>,
    entries: Vec<ImportCandidate>,
) -> Result<CategoryMap, String> {
    import_candidates(&state, entries)
}

#[tauri::command]
fn importer_navigateur(state: State<AppState>, csv_text: String) -> Result<CategoryMap, String> {
    let entries = importers::parse_import_file(&csv_text)?;
    import_candidates(&state, entries)
}

#[derive(serde::Serialize)]
struct TotpCode {
    code: String,
    remaining: u64,
}

#[tauri::command]
fn generer_totp(secret: String) -> Result<TotpCode, String> {
    let normalized = normalize_totp_secret(&secret)?;
    let key = data_encoding::BASE32_NOPAD
        .decode(normalized.as_bytes())
        .map_err(|_| "Clé 2FA invalide.".to_string())?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs();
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
    let value = if raw.to_ascii_lowercase().starts_with("otpauth://") {
        let url = Url::parse(raw).map_err(|_| "Clé 2FA invalide.".to_string())?;
        url.query_pairs()
            .find(|(key, _)| key.eq_ignore_ascii_case("secret"))
            .map(|(_, value)| value.to_string())
            .unwrap_or_default()
    } else {
        raw.to_string()
    };
    let normalized: String = value
        .to_uppercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '=')
        .collect();
    if normalized.is_empty() {
        Err("Clé 2FA invalide.".to_string())
    } else {
        Ok(normalized)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        brand_icon_urls, extract_page_icon_urls, icon_data_url, normalize_site_input,
        normalize_totp_secret, resolve_change_password_url, resolve_site_icon,
        should_keep_running_after_close, sniff_image_type, UnlockGuard, FREE_UNLOCK_ATTEMPTS,
        MAX_UNLOCK_DELAY,
    };
    use std::time::Duration;

    #[test]
    fn closing_the_main_window_keeps_clave_running_for_autofill() {
        assert!(should_keep_running_after_close("main"));
        assert!(!should_keep_running_after_close("secondary"));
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
        let icon = resolve_site_icon("http://localhost:1", "").unwrap();

        assert_eq!(icon.icon_url, "");
        assert_eq!(icon.source, "fallback");
        assert_eq!(icon.fallback_label, "LO");
    }

    #[test]
    fn brand_icon_candidates_recover_the_epic_games_typo() {
        let candidates = brand_icon_urls("Epic Game", "www.epicgame.com");

        assert!(candidates.iter().any(|url| url.contains("/epicgames?")));
    }

    #[test]
    fn page_icon_discovery_supports_standard_and_apple_icons() {
        let html = r#"<html><head>
            <link rel="icon" href="/assets/favicon.png">
            <link href='https://cdn.example.com/touch.png' rel='apple-touch-icon'>
        </head></html>"#;

        assert_eq!(
            extract_page_icon_urls(html, "https://example.com"),
            vec![
                "https://example.com/assets/favicon.png",
                "https://cdn.example.com/touch.png",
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
fn exporter(state: State<AppState>, password: String) -> Result<String, String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .export_backup(password)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn importer(
    state: State<AppState>,
    password: String,
    backup_json: String,
) -> Result<CategoryMap, String> {
    state
        .store
        .lock()
        .map_err(|_| "Le coffre est indisponible.".to_string())?
        .import_backup(password, backup_json)
        .map_err(|error| error.to_string())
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
    let lock = MenuItem::with_id(app, "lock", "Verrouiller le coffre", true, Some("Cmd+Shift+L"))?;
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
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_biometry::init());
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(macos_menu)
        .on_menu_event(|app, event| {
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
                unlock_guard: Mutex::new(UnlockGuard::default()),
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
            charger,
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
