use hmac::{Hmac, Mac};
use rand::{rngs::OsRng, RngCore};
use sha2::Sha256;
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
#[cfg(not(windows))]
use tauri_plugin_clipboard_manager::ClipboardExt;
use zeroize::Zeroizing;

#[derive(Default)]
pub struct ClipboardState(Mutex<Option<Receipt>>);

#[cfg(windows)]
struct Publication {
    sequence: Option<std::num::NonZeroU32>,
    format: u32,
    marker: [u8; 16],
}

#[cfg(not(windows))]
type Publication = ();

struct Receipt {
    key: Zeroizing<[u8; 32]>,
    tag: [u8; 32],
    expires: Option<Instant>,
    publication: Option<Publication>,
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
            publication: None,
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
    #[cfg(test)]
    fn write_with(
        &self,
        text: &str,
        delay: u64,
        write: impl FnOnce(&str) -> Result<(), String>,
    ) -> Result<(), String> {
        self.publish(text, delay, |value| write(value).map(|_| None))
    }

    fn publish(
        &self,
        text: &str,
        delay: u64,
        write: impl FnOnce(&str) -> Result<Option<Publication>, String>,
    ) -> Result<(), String> {
        let mut slot = self.0.lock().map_err(|_| "Presse-papiers indisponible.")?;
        if text.contains('\0') {
            return Err("Texte incompatible avec le presse-papiers.".into());
        }
        let mut receipt = Receipt::new(text, delay);
        receipt.publication = write(text)?;
        *slot = Some(receipt);
        Ok(())
    }

    // Conserver le reçu si le système est temporairement indisponible.
    #[cfg(any(test, not(windows)))]
    fn clear_with(
        &self,
        force: bool,
        read: impl FnOnce() -> Option<String>,
        clear: impl FnOnce() -> bool,
    ) {
        self.cleanup(force, |receipt| {
            let Some(current) = read().map(Zeroizing::new) else {
                return false;
            };
            !receipt.matches(&current) || clear()
        })
    }

    fn expire_current(&self) {
        if let Ok(mut slot) = self.0.lock() {
            if let Some(receipt) = slot.as_mut() {
                receipt.expires = Some(Instant::now());
            }
        }
    }

    fn cleanup(&self, force: bool, remove: impl FnOnce(&Receipt) -> bool) {
        let Ok(mut slot) = self.0.lock() else { return };
        let Some(receipt) = slot.as_mut() else { return };
        if !force && receipt.expires.is_none_or(|t| t > Instant::now()) {
            return;
        }
        receipt.expires = Some(Instant::now());
        if !remove(receipt) {
            return;
        }
        *slot = None;
    }
}

const FAILED: &str = "Écriture dans le presse-papiers impossible.";

#[cfg(windows)]
fn publish_text(value: &str) -> Result<Option<Publication>, String> {
    use clipboard_win::{options::NoClear, raw, register_format, Clipboard};
    let exclude = register_format("ExcludeClipboardContentFromMonitorProcessing").ok_or(FAILED)?;
    let format = register_format("Clave.Clipboard.Receipt")
        .ok_or(FAILED)?
        .get();
    let mut marker = [0; 16];
    OsRng.try_fill_bytes(&mut marker).map_err(|_| FAILED)?;
    let open = Clipboard::new_attempts(10).map_err(|_| FAILED)?;
    raw::empty().map_err(|_| FAILED)?;
    // Marqueur aléatoire par copie, indépendant du texte et du reçu HMAC.
    raw::set_without_clear(exclude.get(), &[0; 4]).map_err(|_| FAILED)?;
    raw::set_without_clear(format, &marker).map_err(|_| FAILED)?;
    raw::set_string_with(value, NoClear).map_err(|_| FAILED)?;
    // Windows peut encore ajouter des formats à la fermeture. Le marqueur
    // distingue une copie concurrente effectuée avant la lecture du compteur.
    drop(open);
    Ok(Some(Publication {
        sequence: raw::seq_num(),
        format,
        marker,
    }))
}

#[cfg(not(windows))]
fn publish_text(value: &str) -> Result<Option<Publication>, String> {
    #[cfg(target_os = "macos")]
    use arboard::SetExtApple;
    #[cfg(target_os = "linux")]
    use arboard::SetExtLinux;
    let mut clipboard = arboard::Clipboard::new().map_err(|_| FAILED)?;
    let setter = clipboard.set();
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let setter = setter.exclude_from_history();
    setter.text(value).map_err(|_| FAILED)?;
    Ok(None)
}

pub fn write(app: &AppHandle, text: &str, delay: u64) -> Result<(), String> {
    app.state::<ClipboardState>()
        .publish(text, delay, publish_text)
}

#[cfg(windows)]
fn clear_windows(receipt: &Receipt) -> bool {
    use clipboard_win::{raw, Clipboard};
    let Some(copy) = &receipt.publication else {
        return false;
    };
    let Ok(_open) = Clipboard::new_attempts(10) else {
        return false;
    };
    // La comparaison et l’effacement se font sous la même ouverture exclusive.
    if copy.sequence.is_some() && copy.sequence != raw::seq_num() {
        return true;
    }
    if !raw::is_format_avail(copy.format)
        || !raw::is_format_avail(clipboard_win::formats::CF_UNICODETEXT)
    {
        return true;
    }
    let mut marker = [0; 16];
    let Ok(size) = raw::get(copy.format, &mut marker) else {
        return false;
    };
    if size != marker.len() || marker != copy.marker {
        return true;
    }
    let mut bytes = Zeroizing::new(Vec::new());
    if raw::get_string(&mut bytes).is_err() {
        return false;
    }
    let Ok(text) = std::str::from_utf8(&bytes) else {
        return false;
    };
    !receipt.matches(text) || raw::empty().is_ok()
}

// Sous le verrou du coffre, marquer uniquement la copie de cette session.
// Le nettoyage système peut ensuite s’exécuter après une nouvelle ouverture.
pub fn expire_current(app: &AppHandle) {
    if let Some(state) = app.try_state::<ClipboardState>() {
        state.expire_current();
    }
}

pub fn clear(app: &AppHandle, force: bool) {
    if let Some(state) = app.try_state::<ClipboardState>() {
        #[cfg(windows)]
        state.cleanup(force, clear_windows);
        #[cfg(not(windows))]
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

#[test]
fn old_deadline_cannot_clear_a_new_copy_even_with_identical_text() {
    let state = ClipboardState::default();
    state.write_with("test", 30000, |_| Ok(())).unwrap();
    state.expire_current();
    state.write_with("test", 120000, |_| Ok(())).unwrap();
    state.cleanup(false, |_| panic!("La nouvelle copie reste valide"));
    assert!(state.write_with("abc\0def", 0, |_| panic!()).is_err());
    state.clear_with(true, || Some("test".into()), || true);
    assert!(state.0.lock().unwrap().is_none());
}

#[test]
fn lock_marks_an_untimed_copy_and_cleanup_retries_without_forcing_the_next_one() {
    let state = ClipboardState::default();
    state.write_with("ancienne", 0, |_| Ok(())).unwrap();
    state.expire_current();
    state.clear_with(false, || Some("ancienne".into()), || false);
    state.write_with("nouvelle", 0, |_| Ok(())).unwrap();
    state.cleanup(false, |_| panic!("Nouvelle session"));
    state.expire_current();
    state.clear_with(false, || Some("nouvelle".into()), || true);
    assert!(state.0.lock().unwrap().is_none());
}
