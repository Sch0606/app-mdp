//! Le clic sur une fenêtre NSWindow ordinaire peut activer Clave avant la
//! sélection. Seul un NSPanel non activant héberge la vue pendant l’affichage.
//! La fenêtre Tauri reste cachée et récupère sa vue dès la fermeture.

use std::cell::RefCell;

use objc2::{rc::Retained, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSBackingStoreType, NSPanel, NSScreen, NSWindow, NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use tauri::WebviewWindow;

use super::{popup_origin, FieldRect, ScreenRect, POPUP_GAP, POPUP_WIDTH};

thread_local! {
    static VISIBLE: RefCell<Option<Popup>> = const { RefCell::new(None) };
}

struct Popup {
    host: Retained<NSWindow>,
    panel: Retained<NSPanel>,
}

impl Drop for Popup {
    fn drop(&mut self) {
        self.panel.orderOut(None);
        if let Some(view) = self.panel.contentView() {
            self.panel.setContentView(None);
            self.host.setContentView(Some(&view));
        }
    }
}

pub(super) fn hide() {
    VISIBLE.with_borrow_mut(|popup| {
        popup.take();
    });
}

pub(super) fn show(window: &WebviewWindow, rect: FieldRect, height: f64) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let Ok(handle) = window.ns_window() else {
        return;
    };
    // SAFETY : Tauri fournit le NSWindow de la vue, sur le fil principal.
    let Some(host) = (unsafe { Retained::retain(handle.cast::<NSWindow>()) }) else {
        return;
    };
    let Some(primary) = NSScreen::screens(mtm).firstObject() else {
        return;
    };
    let top = primary.frame().size.height;
    let monitor = window
        .monitor_from_point(rect.x + rect.width / 2.0, rect.y + rect.height / 2.0)
        .ok()
        .flatten();
    let area = monitor.map(|monitor| {
        let scale = monitor.scale_factor();
        let work = monitor.work_area();
        ScreenRect {
            x: f64::from(work.position.x) / scale,
            y: f64::from(work.position.y) / scale,
            width: f64::from(work.size.width) / scale,
            height: f64::from(work.size.height) / scale,
        }
    });
    let field = ScreenRect {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
    };
    let (x, y) = popup_origin(field, POPUP_WIDTH, height, POPUP_GAP, area);
    // AX et Quartz partent du haut gauche, AppKit du bas gauche.
    let frame = NSRect::new(
        NSPoint::new(x, top - y - height),
        NSSize::new(POPUP_WIDTH, height),
    );

    VISIBLE.with_borrow_mut(|slot| {
        if slot
            .as_ref()
            .is_some_and(|p| !std::ptr::eq(&*p.host, &*host))
        {
            slot.take();
        }
        if slot.is_none() {
            let Some(view) = host.contentView() else {
                return;
            };
            let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
                NSPanel::alloc(mtm),
                frame,
                NSWindowStyleMask::NonactivatingPanel,
                NSBackingStoreType::Buffered,
                false,
            );
            panel.setBecomesKeyOnlyIfNeeded(true);
            panel.setHidesOnDeactivate(false);
            panel.setMovable(false);
            panel.setHasShadow(true);
            panel.setLevel(host.level());
            panel.setCollectionBehavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::FullScreenAuxiliary
                    | NSWindowCollectionBehavior::IgnoresCycle,
            );
            host.setContentView(None);
            panel.setContentView(Some(&view));
            *slot = Some(Popup { host, panel });
        }
        if let Some(popup) = slot {
            popup.panel.setSharingType(popup.host.sharingType());
            popup.panel.setFrame_display(frame, true);
            if rect.width <= 0.0 || rect.height <= 0.0 {
                popup.panel.center();
            }
            popup.panel.orderFrontRegardless();
        }
    });
}
