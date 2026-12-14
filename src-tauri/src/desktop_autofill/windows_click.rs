//! Champs dessinés dans une vue unique (Unreal, CEF sans arbre accessible…).
//! Le clic situe la zone sans prouver qu’elle est protégée. La valeur
//! doit être choisie explicitement dans la suggestion liée à ce clic.

use std::{
    mem::size_of,
    time::{Duration, Instant},
};

use windows::Win32::{
    Foundation::{HWND, LPARAM, POINT, RECT, WPARAM},
    UI::{
        Accessibility::{
            IUIAutomation, IUIAutomationElement, UIA_CustomControlTypeId,
            UIA_DocumentControlTypeId, UIA_PaneControlTypeId, UIA_WindowControlTypeId,
        },
        WindowsAndMessaging::{
            GetCursorInfo, GetForegroundWindow, GetGUIThreadInfo, GetWindowRect, LoadCursorW,
            SendMessageTimeoutW, WindowFromPoint, CURSORINFO, GUITHREADINFO, IDC_IBEAM,
            SMTO_ABORTIFHUNG, SMTO_ERRORONEXIT, WM_CHAR,
        },
    },
};

use super::{root_of, FieldRect, CHANGED};

const CLICK_TTL: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, PartialEq)]
pub(super) struct TextClick {
    pub root: isize,
    focus: isize,
    point: POINT,
    bounds: RECT,
    at: Instant,
}

fn focus_in(root: HWND) -> Option<HWND> {
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    unsafe { GetGUIThreadInfo(0, &mut info) }.ok()?;
    (!info.hwndFocus.is_invalid() && root_of(info.hwndFocus) == root).then_some(info.hwndFocus)
}

fn window_rect(root: HWND) -> Option<RECT> {
    let mut bounds = RECT::default();
    unsafe { GetWindowRect(root, &mut bounds) }.ok()?;
    Some(bounds)
}

fn is_container(element: &IUIAutomationElement) -> bool {
    unsafe { element.CurrentControlType() }.is_ok_and(|role| {
        [
            UIA_WindowControlTypeId,
            UIA_PaneControlTypeId,
            UIA_CustomControlTypeId,
            UIA_DocumentControlTypeId,
        ]
        .contains(&role)
    })
}

fn valid_text(value: &str) -> bool {
    value.len() <= 1024 && !value.trim().is_empty() && !value.chars().any(char::is_control)
}

impl TextClick {
    /// Relever le pointeur à la fin de la capture souris, avant tout appel COM.
    pub fn capture(root: HWND) -> Option<Self> {
        let mut cursor = CURSORINFO {
            cbSize: size_of::<CURSORINFO>() as u32,
            ..Default::default()
        };
        unsafe { GetCursorInfo(&mut cursor) }.ok()?;
        if cursor.hCursor != unsafe { LoadCursorW(None, IDC_IBEAM) }.ok()? {
            return None;
        }
        let point = cursor.ptScreenPos;
        if root_of(unsafe { WindowFromPoint(point) }) != root {
            return None;
        }
        Some(Self {
            root: root.0 as isize,
            focus: focus_in(root)?.0 as isize,
            point,
            bounds: window_rect(root)?,
            at: Instant::now(),
        })
    }

    pub fn active(&self) -> bool {
        let root = HWND(self.root as _);
        self.at.elapsed() < CLICK_TTL
            && unsafe { GetForegroundWindow() } == root
            && focus_in(root) == Some(HWND(self.focus as _))
            && window_rect(root) == Some(self.bounds)
            && root_of(unsafe { WindowFromPoint(self.point) }) == root
    }

    /// Ne pas contourner le refus d’un contrôle connu (recherche, code,
    /// lecture seule…). Le focus et le point doivent désigner le conteneur.
    pub fn opaque(&self, ui: &IUIAutomation) -> bool {
        if !self.active() {
            return false;
        }
        unsafe {
            ui.GetFocusedElement().is_ok_and(|e| is_container(&e))
                && ui
                    .ElementFromPoint(self.point)
                    .is_ok_and(|e| is_container(&e))
        }
    }

    pub fn anchor(&self) -> FieldRect {
        FieldRect {
            x: f64::from(self.point.x),
            y: f64::from(self.point.y) - 18.0,
            width: 1.0,
            height: 36.0,
            physical: true,
        }
    }

    /// Saisie ciblée sur la fenêtre de saisie d’origine, sans presse-papiers,
    /// raccourci de sélection, touche de validation ni reprise de focus.
    pub fn insert(&self, value: &str, current: &dyn Fn() -> bool) -> Result<(), String> {
        if !valid_text(value) {
            return Err("Cette valeur ne peut pas être saisie dans cette application.".into());
        }
        for unit in value.encode_utf16() {
            if !self.active() || !current() {
                return Err(CHANGED.to_string());
            }
            let sent = unsafe {
                SendMessageTimeoutW(
                    HWND(self.focus as _),
                    WM_CHAR,
                    WPARAM(usize::from(unit)),
                    LPARAM(1),
                    SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT,
                    150,
                    None,
                )
            };
            if sent.0 == 0 {
                return Err("L’application a refusé la saisie.".into());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_input_rejects_control_characters() {
        assert!(valid_text("héloïse+jeu@example.org"));
        assert!(valid_text("Démo-🚲-42 !"));
        for value in ["", "  ", "user\tother", "user\r", "user\n", "\u{1b}"] {
            assert!(!valid_text(value));
        }
        assert!(!valid_text(&"a".repeat(1025)));
    }
}
