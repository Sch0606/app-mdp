//! Invite d’identité pour l’extension : déverrouillage rapide s’il est activé,
//! sinon mot de passe maître, saisi uniquement dans la fenêtre de Clave.
use super::{
    biometric_secret, biometry_state, lifecycle, main_only, show_main_window, AppState,
    AutofillRuntime,
};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

const EVENT: &str = "extension-verification";
const EXPIRED: &str = "Cette demande a expiré. Recommencez depuis le navigateur.";

#[derive(Clone, serde::Serialize)]
struct Prompt {
    id: u32,
    site: String,
}

#[derive(Clone, Copy)]
enum Previous {
    Hidden,
    Minimized,
}

/// État de la fenêtre avant l’invite, pour rendre la main au navigateur ensuite.
static PREVIOUS: Mutex<Option<Previous>> = Mutex::new(None);

pub(crate) fn request(app: &AppHandle, id: u32, epoch: u64, site: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let state = app.state::<AppState>().inner().clone();
        let confirmed = lifecycle(move || {
            let enrolled = state.active_session(epoch)?.biometric_enrollment();
            let status = biometry_state(&handle, enrolled.map_err(|e| e.to_string())?);
            if !status.is_available || !status.is_enabled {
                return Ok(false);
            }
            confirm_with_biometry(&state, epoch, || biometric_secret(&handle))?;
            Ok(true)
        })
        .await
        .unwrap_or(false);
        let runtime = app.state::<AutofillRuntime>();
        if confirmed {
            runtime.finish_verification(id, true);
        } else if runtime.awaits_verification(id) {
            // Biométrie désactivée, indisponible ou annulée : mot de passe maître.
            if let Some(window) = app.get_webview_window("main") {
                let previous = if !window.is_visible().unwrap_or(true) {
                    Some(Previous::Hidden)
                } else if window.is_minimized().unwrap_or(false) {
                    Some(Previous::Minimized)
                } else {
                    None
                };
                if let Ok(mut slot) = PREVIOUS.lock() {
                    *slot = previous;
                }
            }
            show_main_window(&app);
            let _ = app.emit_to("main", EVENT, Some(Prompt { id, site }));
        }
    });
}

fn confirm_with_biometry(
    state: &AppState,
    epoch: u64,
    request: impl FnOnce() -> Result<String, String>,
) -> Result<(), String> {
    state
        .unlock_guard
        .lock()
        .map_err(|_| "Le coffre est indisponible.")?
        .check(std::time::Instant::now())?;
    let secret = zeroize::Zeroizing::new(request()?);
    state.verify(epoch, true, |store| store.confirm_biometric(&secret))
}

fn give_back(app: &AppHandle) {
    let previous = PREVIOUS.lock().ok().and_then(|mut slot| slot.take());
    if let (Some(previous), Some(window)) = (previous, app.get_webview_window("main")) {
        let _ = match previous {
            Previous::Hidden => window.hide(),
            Previous::Minimized => window.minimize(),
        };
    }
}

/// Fermer la fenêtre pendant l’invite vaut refus.
pub(crate) fn window_closed(app: &AppHandle) {
    if let Ok(mut slot) = PREVIOUS.lock() {
        slot.take();
    }
    if let Some(runtime) = app.try_state::<AutofillRuntime>() {
        if runtime.refuse_verification() {
            let _ = app.emit_to("main", EVENT, None::<Prompt>);
        }
    }
}

#[tauri::command]
pub(crate) async fn verifier_extension(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    runtime: State<'_, AutofillRuntime>,
    id: u32,
    password: String,
) -> Result<(), String> {
    let password = zeroize::Zeroizing::new(password);
    main_only(window.label())?;
    let epoch = state.epoch()?;
    if !runtime.awaits_verification(id) {
        return Err(EXPIRED.into());
    }
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.verify(epoch, true, |store| store.confirm_password(&password))
    })
    .await
    .map_err(|_| "La vérification a été interrompue.".to_string())??;
    if !runtime.finish_verification(id, true) {
        return Err(EXPIRED.into());
    }
    give_back(window.app_handle());
    Ok(())
}

#[tauri::command]
pub(crate) fn annuler_verification_extension(
    window: tauri::WebviewWindow,
    runtime: State<AutofillRuntime>,
    id: u32,
) -> Result<(), String> {
    main_only(window.label())?;
    runtime.finish_verification(id, false);
    give_back(window.app_handle());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{PasswordStore, MAX_UNLOCK_DELAY};
    use std::sync::Arc;

    #[test]
    fn biometry_confirms_the_open_session_without_changing_it() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        let mut store = PasswordStore::new(p.join("vault"), p.join("key"), p.join("auth"));
        let code = store
            .setup_master_password("exemple local de test".into())
            .unwrap();
        let secret = PasswordStore::new_biometric_credential();
        let rotation = store
            .prepare_biometry("exemple local de test".into(), &code, Some(&secret))
            .unwrap();
        store.commit_rotation(rotation).unwrap();
        store.unlock("exemple local de test".into()).unwrap();
        let state = AppState {
            store: Arc::new(Mutex::new(store)),
            unlock_guard: Default::default(),
            gate: Default::default(),
        };
        let epoch = state.epoch().unwrap();
        let session = || {
            let store = state.store.lock().unwrap();
            store.autofill_session().map(str::to_owned)
        };
        let before = session();
        assert!(before.is_some());
        assert!(confirm_with_biometry(&state, epoch, || Ok(secret.to_string())).is_ok());
        let other = PasswordStore::new_biometric_credential();
        assert!(confirm_with_biometry(&state, epoch, || Ok(other.to_string())).is_err());
        assert!(confirm_with_biometry(&state, epoch, || Err("annulé".into())).is_err());
        assert_eq!(before, session());
        // Aucune invite pendant l’attente imposée après des échecs répétés.
        state.unlock_guard.lock().unwrap().retry_after =
            Some(std::time::Instant::now() + MAX_UNLOCK_DELAY);
        assert!(confirm_with_biometry(&state, epoch, || panic!()).is_err());
        state.unlock_guard.lock().unwrap().retry_after = None;
        state.store.lock().unwrap().lock();
        assert!(confirm_with_biometry(&state, epoch, || Ok(secret.to_string())).is_err());
    }
}
