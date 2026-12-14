//! Aucun gestionnaire IPC dans ce module. Seul un résultat positif explicite autorise.
use tauri::WebviewWindow;

const TITLE: &str = "Clave — Autorisation unique";
const ERROR: &str = "Confirmation système indisponible. Action refusée.";

#[cfg(windows)]
pub(super) fn confirm(window: &WebviewWindow, text: &str) -> Result<bool, String> {
    let owner = window.hwnd().map_err(|_| ERROR)?.0;
    message(owner, text, TITLE)
}

#[cfg(windows)]
fn message(
    owner: windows_sys::Win32::Foundation::HWND,
    text: &str,
    title: &str,
) -> Result<bool, String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    let text: Vec<u16> = text.encode_utf16().chain([0]).collect();
    let title: Vec<u16> = title.encode_utf16().chain([0]).collect();
    // SAFETY : buffers UTF-16 terminés et conservés durant l’appel bloquant.
    let result = unsafe {
        MessageBoxW(
            owner,
            text.as_ptr(),
            title.as_ptr(),
            MB_OKCANCEL | MB_DEFBUTTON2 | MB_ICONWARNING | MB_SETFOREGROUND,
        )
    };
    match result {
        IDOK => Ok(true),
        IDCANCEL => Ok(false),
        _ => Err(ERROR.into()),
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn confirm(window: &WebviewWindow, text: &str) -> Result<bool, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let text = text.to_owned();
    let parent = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(on_ui_thread(&parent, &text));
        })
        .map_err(|_| ERROR)?;
    rx.recv().map_err(|_| ERROR)?
}

#[cfg(target_os = "macos")]
fn on_ui_thread(_: &WebviewWindow, text: &str) -> Result<bool, String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSAlert, NSAlertSecondButtonReturn};
    use objc2_foundation::NSString;
    let alert = NSAlert::new(MainThreadMarker::new().ok_or(ERROR)?);
    alert.setMessageText(&NSString::from_str(TITLE));
    alert.setInformativeText(&NSString::from_str(text));
    let _ = alert.addButtonWithTitle(&NSString::from_str("Annuler"));
    let _ = alert.addButtonWithTitle(&NSString::from_str("Autoriser une fois"));
    Ok(alert.runModal() == NSAlertSecondButtonReturn)
}

#[cfg(target_os = "linux")]
fn on_ui_thread(window: &WebviewWindow, text: &str) -> Result<bool, String> {
    use gtk::{prelude::*, ButtonsType, DialogFlags, MessageDialog, MessageType, ResponseType};
    let parent = window.gtk_window().map_err(|_| ERROR)?;
    let dialog = MessageDialog::new(
        Some(&parent),
        DialogFlags::MODAL | DialogFlags::DESTROY_WITH_PARENT,
        MessageType::Warning,
        ButtonsType::None,
        text,
    );
    dialog.set_title(TITLE);
    dialog.add_button("Annuler", ResponseType::Cancel);
    dialog.add_button("Autoriser une fois", ResponseType::Accept);
    dialog.set_default_response(ResponseType::Cancel);
    let response = dialog.run();
    dialog.close();
    Ok(response == ResponseType::Accept)
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub(super) fn confirm(_: &WebviewWindow, _: &str) -> Result<bool, String> {
    Err(ERROR.into())
}

#[cfg(all(test, windows))]
#[test]
#[ignore = "Essai interactif Windows sur un dialogue fictif, fermeture automatique"]
fn windows_cancel_is_not_consent() {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    let title = format!("Clave — annulation de test {}", std::process::id());
    let name: Vec<u16> = title.encode_utf16().chain([0]).collect();
    let closer = std::thread::spawn(move || {
        for _ in 0..200 {
            // SAFETY : seul le dialogue de ce processus portant ce titre unique
            // peut recevoir WM_CLOSE. Le test ne valide aucune opération.
            unsafe {
                let hwnd = FindWindowW(std::ptr::null(), name.as_ptr());
                let mut pid = 0;
                if !hwnd.is_null()
                    && GetWindowThreadProcessId(hwnd, &mut pid) != 0
                    && pid == std::process::id()
                {
                    return PostMessageW(hwnd, WM_CLOSE, 0, 0) != 0;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        false
    });
    let outcome = message(
        std::ptr::null_mut(),
        "Test synthétique de Clave. Annulation automatique.",
        &title,
    );
    assert!(closer.join().unwrap());
    assert_eq!(outcome, Ok(false));
}
