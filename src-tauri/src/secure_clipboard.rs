use hmac::{Hmac, Mac};
use rand::{rngs::OsRng, RngCore};
use sha2::Sha256;
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use zeroize::Zeroizing;

#[derive(Default)]
pub struct ClipboardState(Mutex<Option<Receipt>>);

struct Receipt {
    key: Zeroizing<[u8; 32]>,
    tag: [u8; 32],
    expires: Option<Instant>,
}

impl Receipt {
    fn new(text: &str, delay: u64) -> Self {
        let mut key = Zeroizing::new([0; 32]);
        OsRng.fill_bytes(&mut *key);
        let mut mac = Hmac::<Sha256>::new_from_slice(&*key).unwrap();
        mac.update(text.as_bytes());
        let delay = match delay {
            0 | 30000 | 60000 | 120000 => delay,
            _ => 30000,
        };
        Self {
            key,
            tag: mac.finalize().into_bytes().into(),
            expires: (delay != 0).then(|| Instant::now() + Duration::from_millis(delay)),
        }
    }
    fn matches(&self, text: &str) -> bool {
        let mut mac = Hmac::<Sha256>::new_from_slice(&*self.key).unwrap();
        mac.update(text.as_bytes());
        mac.verify_slice(&self.tag).is_ok()
    }
}

impl ClipboardState {
    fn write_with(
        &self,
        text: &str,
        delay: u64,
        write: impl FnOnce(&str) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut slot = self.0.lock().map_err(|_| "Presse-papiers indisponible.")?;
        let receipt = Receipt::new(text, delay);
        write(text)?;
        *slot = Some(receipt);
        Ok(())
    }

    // Conserver le reçu si le système est temporairement indisponible.
    fn clear_with(
        &self,
        force: bool,
        read: impl FnOnce() -> Option<String>,
        clear: impl FnOnce() -> bool,
    ) {
        let Ok(mut slot) = self.0.lock() else { return };
        let Some(receipt) = slot.as_mut() else { return };
        if !force && !receipt.expires.is_some_and(|t| t <= Instant::now()) {
            return;
        }
        receipt.expires = Some(Instant::now());
        let Some(current) = read().map(Zeroizing::new) else {
            return;
        };
        if receipt.matches(&current) && !clear() {
            return;
        }
        *slot = None;
    }
}

pub fn write(app: &AppHandle, text: &str, delay: u64) -> Result<(), String> {
    app.state::<ClipboardState>()
        .write_with(text, delay, |value| {
            app.clipboard()
                .write_text(value)
                .map_err(|_| "Écriture dans le presse-papiers impossible.".into())
        })
}

pub fn clear(app: &AppHandle, force: bool) {
    if let Some(state) = app.try_state::<ClipboardState>() {
        state.clear_with(
            force,
            || app.clipboard().read_text().ok(),
            || app.clipboard().clear().is_ok(),
        );
    }
}

#[test]
fn failed_copy_and_busy_clipboard_preserve_cleanup_until_retry() {
    let state = ClipboardState::default();
    state.write_with("initial", 0, |_| Ok(())).unwrap();
    assert!(state
        .write_with("refusé", 30000, |_| Err("occupé".into()))
        .is_err());
    state.clear_with(false, || panic!("aucune expiration"), || panic!());
    state.clear_with(true, || None, || panic!("lecture impossible"));
    state.clear_with(false, || Some("initial".into()), || false);
    assert!(state.0.lock().unwrap().is_some());
    let mut cleared = false;
    state.clear_with(
        false,
        || Some("initial".into()),
        || {
            cleared = true;
            true
        },
    );
    assert!(cleared);
    assert!(state.0.lock().unwrap().is_none());
}

#[test]
fn concurrent_copies_leave_only_the_last_receipt() {
    let state = ClipboardState::default();
    let clipboard = Mutex::new(String::new());
    let gate = std::sync::Barrier::new(4);
    std::thread::scope(|s| {
        for text in ["A", "B", "C", "D"] {
            let (state, clipboard, gate) = (&state, &clipboard, &gate);
            s.spawn(move || {
                gate.wait();
                state
                    .write_with(text, 30000, |value| {
                        *clipboard.lock().unwrap() = value.to_owned();
                        Ok(())
                    })
                    .unwrap();
            });
        }
    });
    let text = clipboard.into_inner().unwrap();
    assert!(state.0.lock().unwrap().as_ref().unwrap().matches(&text));
    state.clear_with(
        true,
        || Some("extérieur".into()),
        || panic!("contenu externe"),
    );
    assert!(state.0.lock().unwrap().is_none());
}

#[test]
fn clipboard_cleanup_only_matches_our_value() {
    let receipt = Receipt::new("secret de test", 30000);
    assert!(receipt.matches("secret de test"));
    assert!(!receipt.matches("autre copie"));
    assert!(receipt.expires.is_some());
    assert!(Receipt::new("autre", 0).expires.is_none());
}
