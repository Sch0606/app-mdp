//! Clics dans les autres applications. Aucun événement clavier n’est observé.
//! Le moniteur ne vit que pendant le remplissage autorisé par macOS.

use std::{
    cell::RefCell,
    ptr::NonNull,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::Sender,
    },
    time::{Duration, Instant},
};

use block2::RcBlock;
use objc2::{rc::Retained, runtime::AnyObject};
use objc2_app_kit::{
    NSCursor, NSEvent, NSEventMask, NSEventModifierFlags, NSEventType, NSWorkspace,
};
use objc2_core_graphics::{CGEvent, CGEventField, CGEventFlags};

use super::{FieldRect, CHANGED};

thread_local! {
    static MONITOR: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
}

// Un autre clic annule immédiatement la cible, y compris si le fil AX est occupé.
static GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy, PartialEq)]
pub(super) struct Click {
    pub pid: i32,
    pub x: f64,
    pub y: f64,
    pub manual: bool,
    serial: u64,
    at: Instant,
}

impl Click {
    pub fn current(self) -> bool {
        self.serial == GENERATION.load(Ordering::Acquire)
            && self.at.elapsed() < Duration::from_secs(15)
    }

    pub fn anchor(self) -> FieldRect {
        FieldRect {
            x: self.x,
            y: self.y - 16.0,
            width: 1.0,
            height: 32.0,
            physical: false,
        }
    }

    fn from_event(event: &NSEvent, serial: u64) -> Option<Self> {
        let cg = event.CGEvent()?;
        let point = CGEvent::location(Some(&cg));
        let pid = NSWorkspace::sharedWorkspace()
            .frontmostApplication()?
            .processIdentifier();
        let recipient =
            CGEvent::integer_value_field(Some(&cg), CGEventField::EventTargetUnixProcessID);
        if pid <= 0
            || (recipient > 0 && recipient != i64::from(pid))
            || !point.x.is_finite()
            || !point.y.is_finite()
        {
            return None;
        }
        let flags = event.modifierFlags();
        if flags.intersects(NSEventModifierFlags::Command | NSEventModifierFlags::Control) {
            return None;
        }
        Some(Self {
            pid,
            x: point.x,
            y: point.y,
            manual: flags.contains(NSEventModifierFlags::Option) || text_cursor(),
            serial,
            at: Instant::now(),
        })
    }
}

/// Indice facultatif. macOS peut ne plus fournir le curseur d’une autre
/// application. Option + clic reste disponible sans capture de l’écran.
#[allow(deprecated)]
fn text_cursor() -> bool {
    let Some(cursor) = NSCursor::currentSystemCursor() else {
        return false;
    };
    let beam = NSCursor::IBeamCursor();
    if cursor.hotSpot() != beam.hotSpot() {
        return false;
    }
    match (
        cursor.image().TIFFRepresentation(),
        beam.image().TIFFRepresentation(),
    ) {
        (Some(image), Some(reference)) => image.isEqualToData(&reference),
        _ => false,
    }
}

/// AppKit appelle le bloc sur le fil principal, uniquement pour les autres apps.
pub(super) fn monitor(sender: Option<Sender<Option<Click>>>) {
    MONITOR.with_borrow_mut(|token| {
        if let Some(old) = token.take() {
            // SAFETY : jeton de ce moniteur, retiré une seule fois.
            unsafe { NSEvent::removeMonitor(&old) };
        }
        GENERATION.fetch_add(1, Ordering::AcqRel);
        let Some(sender) = sender else { return };
        let callback = RcBlock::new(move |event: NonNull<NSEvent>| {
            let serial = GENERATION.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
            // SAFETY : la référence fournie par AppKit ne quitte pas le rappel.
            let event = unsafe { event.as_ref() };
            let click = if event.r#type() == NSEventType::LeftMouseUp {
                Click::from_event(event, serial)
            } else {
                None
            };
            let _ = sender.send(click);
        });
        *token = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
            NSEventMask::LeftMouseUp | NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown,
            &callback,
        );
    });
}

/// Événements Unicode adressés au seul processus vérifié. Ni presse-papiers,
/// ni validation, ni raccourci de sélection, ni réactivation de l’application.
pub(super) fn insert(pid: i32, text: &str, active: impl Fn() -> bool) -> Result<(), String> {
    if text.is_empty() || text.len() > 1024 || text.chars().any(char::is_control) {
        return Err("Cette valeur ne peut pas être saisie dans cette application.".into());
    }
    let unavailable = || "La saisie dans cette application est indisponible.".to_string();
    for ch in text.chars() {
        let mut units = [0; 2];
        let encoded = ch.encode_utf16(&mut units);
        let down = CGEvent::new_keyboard_event(None, 0, true).ok_or_else(unavailable)?;
        let up = CGEvent::new_keyboard_event(None, 0, false).ok_or_else(unavailable)?;
        for event in [&down, &up] {
            CGEvent::set_flags(Some(event), CGEventFlags::empty());
            // SAFETY : le tampon UTF-16 est valide pendant la copie par Quartz.
            unsafe {
                CGEvent::keyboard_set_unicode_string(
                    Some(event),
                    encoded.len() as _,
                    encoded.as_ptr(),
                )
            };
        }
        if !active() {
            return Err(CHANGED.into());
        }
        CGEvent::post_to_pid(pid, Some(&down));
        CGEvent::post_to_pid(pid, Some(&up));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_click_or_timeout_invalidates_the_original_target() {
        let click = Click {
            pid: 1,
            x: -420.0,
            y: 120.0,
            manual: true,
            serial: GENERATION.load(Ordering::Acquire),
            at: Instant::now(),
        };
        assert!(click.current());
        assert!(!Click {
            at: click.at - Duration::from_secs(16),
            ..click
        }
        .current());
        assert!(!Click {
            serial: click.serial.wrapping_sub(1),
            ..click
        }
        .current());
        let anchor = click.anchor();
        assert!(!anchor.physical);
        assert_eq!(anchor.x, click.x);
        assert_eq!(anchor.y + anchor.height / 2.0, click.y);
    }

    #[test]
    fn control_characters_are_rejected_before_any_event() {
        for value in ["", "a\tb", "a\r", "a\n", "\u{1b}", &"a".repeat(1025)] {
            assert!(insert(0, value, || panic!("Aucun envoi attendu")).is_err());
        }
    }
}
