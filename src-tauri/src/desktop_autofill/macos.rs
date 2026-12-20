//! macOS : remplissage AXValue des champs accessibles, ou choix manuel
//! sur une zone dessinée après un clic explicite dans l’application.
//!
//! Exige la permission Réglages Système › Confidentialité et sécurité ›
//! Accessibilité.

use std::{
    ffi::c_void,
    sync::{mpsc, Mutex},
    thread,
    time::Duration,
};

use super::{
    macos_fields::{container, native_kind, program_name},
    FieldKind, FieldRect, FocusChange, FocusedField, CHANGED,
};

#[path = "macos_click.rs"]
mod click;
use click::Click;

pub const SUPPORTED: bool = true;

type CFTypeRef = *const c_void;
type CFStringRef = *const c_void;
type AXUIElementRef = *const c_void;
type AXError = i32;

const AX_SUCCESS: AXError = 0;
const AX_ATTRIBUTE_UNSUPPORTED: AXError = -25205;
const AX_NO_VALUE: AXError = -25212;
const AX_VALUE_CG_POINT: u32 = 1;
const AX_VALUE_CG_SIZE: u32 = 2;
const UTF8: u32 = 0x0800_0100;

#[repr(C)]
#[derive(Default)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Default)]
struct CGSize {
    width: f64,
    height: f64,
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateSystemWide() -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: *mut CFTypeRef,
    ) -> AXError;
    fn AXUIElementSetAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: CFTypeRef,
    ) -> AXError;
    fn AXUIElementGetPid(element: AXUIElementRef, pid: *mut i32) -> AXError;
    fn AXUIElementCopyElementAtPosition(
        element: AXUIElementRef,
        x: f32,
        y: f32,
        hit: *mut AXUIElementRef,
    ) -> AXError;
    fn AXUIElementIsAttributeSettable(
        element: AXUIElementRef,
        name: CFStringRef,
        settable: *mut u8,
    ) -> AXError;
    fn AXValueGetTypeID() -> usize;
    fn AXValueGetValue(value: CFTypeRef, value_type: u32, out: *mut c_void) -> u8;
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: CFTypeRef) -> u8;
    static kAXTrustedCheckOptionPrompt: CFStringRef;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(value: CFTypeRef);
    fn CFRetain(value: CFTypeRef) -> CFTypeRef;
    fn CFEqual(left: CFTypeRef, right: CFTypeRef) -> u8;
    fn CFGetTypeID(value: CFTypeRef) -> usize;
    fn CFStringGetTypeID() -> usize;
    fn CFStringCreateWithBytes(
        allocator: *const c_void,
        bytes: *const u8,
        length: isize,
        encoding: u32,
        external: u8,
    ) -> CFStringRef;
    fn CFStringGetLength(value: CFStringRef) -> isize;
    fn CFStringGetMaximumSizeForEncoding(length: isize, encoding: u32) -> isize;
    fn CFStringGetCString(value: CFStringRef, buffer: *mut u8, size: isize, encoding: u32) -> u8;
    fn CFDictionaryCreate(
        allocator: *const c_void,
        keys: *const CFTypeRef,
        values: *const CFTypeRef,
        count: isize,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> CFTypeRef;
    static kCFTypeDictionaryKeyCallBacks: c_void;
    static kCFTypeDictionaryValueCallBacks: c_void;
    static kCFBooleanTrue: CFTypeRef;
}

extern "C" {
    fn proc_pidpath(pid: i32, buffer: *mut c_void, size: u32) -> i32;
}

/// Référence Core Foundation possédée : libérée à la destruction.
struct Owned(CFTypeRef);

// SAFETY : les objets Core Foundation et les éléments d’accessibilité sont
// utilisables depuis n’importe quel fil.
unsafe impl Send for Owned {}
unsafe impl Sync for Owned {}

impl Owned {
    fn new(value: CFTypeRef) -> Option<Self> {
        (!value.is_null()).then(|| Self(value))
    }
}

impl Clone for Owned {
    fn clone(&self) -> Self {
        Self(unsafe { CFRetain(self.0) })
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) }
    }
}

fn cf_string(value: &str) -> Owned {
    let string = unsafe {
        CFStringCreateWithBytes(
            std::ptr::null(),
            value.as_ptr(),
            value.len() as isize,
            UTF8,
            0,
        )
    };
    Owned(string)
}

fn rust_string(value: CFTypeRef) -> Option<String> {
    if value.is_null() || unsafe { CFGetTypeID(value) != CFStringGetTypeID() } {
        return None;
    }
    let size = unsafe { CFStringGetMaximumSizeForEncoding(CFStringGetLength(value), UTF8) } + 1;
    let mut buffer = vec![0u8; size.max(1) as usize];
    if unsafe { CFStringGetCString(value, buffer.as_mut_ptr(), size, UTF8) } == 0 {
        return None;
    }
    let end = buffer
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(buffer.len());
    Some(String::from_utf8_lossy(&buffer[..end]).into_owned())
}

fn read_attribute(element: CFTypeRef, name: &str) -> Result<Option<Owned>, AXError> {
    let name = cf_string(name);
    let mut value: CFTypeRef = std::ptr::null();
    match unsafe { AXUIElementCopyAttributeValue(element, name.0, &mut value) } {
        AX_SUCCESS => Ok(Owned::new(value)),
        AX_ATTRIBUTE_UNSUPPORTED | AX_NO_VALUE => Ok(None),
        error => Err(error),
    }
}

fn attribute(element: CFTypeRef, name: &str) -> Option<Owned> {
    read_attribute(element, name).ok().flatten()
}

fn string_attribute(element: CFTypeRef, name: &str) -> Option<String> {
    attribute(element, name).and_then(|value| rust_string(value.0))
}

fn set_attribute(element: CFTypeRef, name: &str, value: CFTypeRef) -> bool {
    let name = cf_string(name);
    unsafe { AXUIElementSetAttributeValue(element, name.0, value) == AX_SUCCESS }
}

fn pid_of(element: CFTypeRef) -> Option<i32> {
    let mut pid = 0;
    (unsafe { AXUIElementGetPid(element, &mut pid) } == AX_SUCCESS && pid > 0).then_some(pid)
}

/// Nom du programme : celui du paquet `.app` s’il y en a un
/// (« /Applications/Discord.app/… » → « Discord »), sinon celui de l’exécutable.
fn program_of(pid: i32) -> String {
    let mut buffer = vec![0u8; 4096];
    let length = unsafe { proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
    if length <= 0 {
        return String::new();
    }
    let path = String::from_utf8_lossy(&buffer[..length as usize]);
    program_name(&path).to_string()
}

pub fn needs_permission(prompt: bool) -> bool {
    unsafe {
        // La surveillance, le remplissage et la lecture du statut restent silencieux.
        let missing = AXIsProcessTrusted() == 0;
        if !missing || !prompt {
            return missing;
        }
        let keys = [kAXTrustedCheckOptionPrompt];
        let values = [kCFBooleanTrue];
        let options = Owned::new(CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            &kCFTypeDictionaryKeyCallBacks as *const c_void,
            &kCFTypeDictionaryValueCallBacks as *const c_void,
        ));
        options.is_none_or(|options| AXIsProcessTrustedWithOptions(options.0) == 0)
    }
}

/// Une sélection manuelle reste liée au clic dans la même fenêtre. Un
/// changement de contrôle ou de géométrie invalide la proposition.
#[derive(Clone, PartialEq)]
pub struct Target {
    pid: i32,
    focused: Option<Owned>,
    click: Option<Click>,
    drawn: Option<Drawn>,
}

#[derive(Clone, PartialEq)]
struct Drawn {
    window: Owned,
    bounds: FieldRect,
    hit: Owned,
}

impl PartialEq for Owned {
    fn eq(&self, other: &Self) -> bool {
        unsafe { CFEqual(self.0, other.0) != 0 }
    }
}

fn hit_test(system: CFTypeRef, click: Click) -> Option<Owned> {
    let mut hit = std::ptr::null();
    let result = unsafe {
        AXUIElementCopyElementAtPosition(system, click.x as f32, click.y as f32, &mut hit)
    };
    if result != AX_SUCCESS {
        return None;
    }
    Owned::new(hit).filter(|hit| pid_of(hit.0) == Some(click.pid))
}

fn enabled(element: CFTypeRef) -> bool {
    attribute(element, "AXEnabled")
        .is_none_or(|value| unsafe { CFEqual(value.0, kCFBooleanTrue) != 0 })
}

/// Les applications Electron et Chromium n’exposent leurs champs qu’après
/// cette demande (une fois par processus).
fn enable_manual_accessibility(app: CFTypeRef, pid: i32) {
    static DONE: Mutex<Vec<i32>> = Mutex::new(Vec::new());
    let Ok(mut done) = DONE.lock() else { return };
    if !done.contains(&pid) {
        unsafe { set_attribute(app, "AXManualAccessibility", kCFBooleanTrue) };
        done.push(pid);
        if done.len() > 256 {
            done.remove(0);
        }
    }
}

fn field_kind(element: CFTypeRef, role: &str, clicked: bool) -> Option<FieldKind> {
    if !enabled(element) {
        return None;
    }
    let mut writable = 0u8;
    let value = cf_string("AXValue");
    if unsafe { AXUIElementIsAttributeSettable(element, value.0, &mut writable) } == AX_SUCCESS
        && writable == 0
    {
        return None;
    }
    let subrole = string_attribute(element, "AXSubrole").unwrap_or_default();
    let label = attribute(element, "AXTitleUIElement").and_then(|label| {
        string_attribute(label.0, "AXTitle").or_else(|| string_attribute(label.0, "AXDescription"))
    });
    let name = [
        "AXTitle",
        "AXDescription",
        "AXPlaceholderValue",
        "AXIdentifier",
        "AXHelp",
    ]
    .iter()
    .filter_map(|name| string_attribute(element, name))
    .chain(label)
    .collect::<Vec<_>>()
    .join(" ");
    native_kind(role, &subrole, &name, clicked)
}

fn field_rect(element: CFTypeRef) -> FieldRect {
    let mut point = CGPoint::default();
    let mut size = CGSize::default();
    let known = unsafe {
        attribute(element, "AXPosition").is_some_and(|value| {
            CFGetTypeID(value.0) == AXValueGetTypeID()
                && AXValueGetValue(
                    value.0,
                    AX_VALUE_CG_POINT,
                    (&mut point as *mut CGPoint).cast(),
                ) != 0
        }) && attribute(element, "AXSize").is_some_and(|value| {
            CFGetTypeID(value.0) == AXValueGetTypeID()
                && AXValueGetValue(value.0, AX_VALUE_CG_SIZE, (&mut size as *mut CGSize).cast())
                    != 0
        })
    };
    if !known
        || !point.x.is_finite()
        || !point.y.is_finite()
        || !size.width.is_finite()
        || !size.height.is_finite()
    {
        return FieldRect::default();
    }
    FieldRect {
        x: point.x,
        y: point.y,
        width: size.width,
        height: size.height,
        physical: false,
    }
}

fn active_app(system: CFTypeRef) -> Option<(Owned, i32)> {
    let app = attribute(system, "AXFocusedApplication")?;
    let pid = pid_of(app.0)?;
    (pid != std::process::id() as i32).then_some((app, pid))
}

fn inspect(system: CFTypeRef, click: Option<Click>) -> Option<FocusedField> {
    let (app, pid) = active_app(system)?;
    let program = program_of(pid);
    if super::is_ignored_program(&program) {
        return None;
    }
    enable_manual_accessibility(app.0, pid);
    let click = click.filter(|c| c.pid == pid && c.current());
    // Un délai d’attente ou une erreur AX n’équivaut pas à une vue sans champ.
    let focused = read_attribute(app.0, "AXFocusedUIElement").ok()?;
    let role = match &focused {
        Some(element) => string_attribute(element.0, "AXRole")?,
        None => "AXApplication".to_string(),
    };
    let window = attribute(app.0, "AXFocusedWindow");
    let (kind, rect, drawn) = if matches!(role.as_str(), "AXTextField" | "AXSecureTextField") {
        let element = focused.as_ref()?;
        let clicked = click.and_then(|click| hit_test(system, click)).as_ref() == Some(element);
        let kind = field_kind(element.0, &role, clicked)?;
        (kind, field_rect(element.0), None)
    } else {
        let click = click.filter(|c| c.manual)?;
        if !container(&role) {
            return None;
        }
        let window = window.as_ref()?;
        let bounds = field_rect(window.0);
        if pid_of(window.0) != Some(pid)
            || !(bounds.x..bounds.x + bounds.width).contains(&click.x)
            || !(bounds.y..bounds.y + bounds.height).contains(&click.y)
        {
            return None;
        }
        let hit = hit_test(system, click)?;
        if !container(&string_attribute(hit.0, "AXRole")?)
            || !enabled(hit.0)
            || (hit != *window && attribute(hit.0, "AXWindow").as_ref() != Some(window))
        {
            return None;
        }
        let drawn = Drawn {
            window: window.clone(),
            bounds,
            hit,
        };
        (FieldKind::Unverified, click.anchor(), Some(drawn))
    };
    let title = window
        .and_then(|window| string_attribute(window.0, "AXTitle"))
        .or_else(|| string_attribute(app.0, "AXTitle"))
        .unwrap_or_default();
    Some(FocusedField {
        rect,
        target: Target {
            focused,
            pid,
            click: click.filter(|_| kind == FieldKind::Unverified),
            drawn,
        },
        root: pid as isize,
        program,
        title,
        kind,
    })
}

pub fn watch(
    app: tauri::AppHandle,
    is_enabled: Box<dyn Fn() -> bool + Send + Sync>,
    on_change: Box<dyn Fn(FocusChange) + Send + Sync>,
) {
    thread::spawn(move || {
        let mut system = None;
        let (send, events) = mpsc::channel();
        let mut monitoring = false;
        let mut previous = None;
        let mut click: Option<Click> = None;
        loop {
            let enabled = is_enabled() && !needs_permission(false);
            if enabled != monitoring {
                let sender = enabled.then(|| send.clone());
                if app
                    .run_on_main_thread(move || click::monitor(sender))
                    .is_err()
                {
                    return;
                }
                monitoring = enabled;
            }
            if !enabled {
                system = None;
                if previous.take().is_some() {
                    on_change(FocusChange::Elsewhere);
                }
                click = None;
                events.try_iter().for_each(drop);
                thread::sleep(Duration::from_secs(1));
                continue;
            }

            if system.is_none() {
                system = Owned::new(unsafe { AXUIElementCreateSystemWide() });
            }
            let Some(system) = system.as_ref() else {
                thread::sleep(Duration::from_secs(1));
                continue;
            };
            let event = events.recv_timeout(Duration::from_millis(300)).ok();
            let latest = events.try_iter().last().or(event);
            if let Some(new_click) = latest {
                click = new_click;
            }
            click = click.filter(|c| c.current());
            // Le type peut changer sans changer l’identité du nœud AX.
            let field = inspect(system.0, click);
            let key = field.as_ref().map(|f| (f.target.clone(), f.kind, f.rect));
            let repeated = latest.flatten().is_some_and(|c| {
                field.as_ref().is_some_and(|f| {
                    f.target.pid == c.pid
                        && (f.rect.x..f.rect.x + f.rect.width).contains(&c.x)
                        && (f.rect.y..f.rect.y + f.rect.height).contains(&c.y)
                })
            });
            if field.is_none()
                || field
                    .as_ref()
                    .is_some_and(|f| f.kind != FieldKind::Unverified)
            {
                click = None;
            }
            if key != previous || repeated {
                previous = key;
                on_change(field.map_or(FocusChange::Elsewhere, FocusChange::Field));
            }
        }
    });
}

/// Ne réactive jamais une application quittée entre la proposition et le clic.
pub fn fill(
    target: &Target,
    kind: FieldKind,
    value: &str,
    current: &dyn Fn() -> bool,
) -> Result<(), String> {
    if needs_permission(false) {
        return Err(
            "Autorisez Clave dans Réglages Système › Confidentialité et sécurité › Accessibilité."
                .into(),
        );
    }
    let system = Owned::new(unsafe { AXUIElementCreateSystemWide() })
        .ok_or_else(|| "Accessibilité indisponible.".to_string())?;
    // Relire aussi le point cliqué pour un champ AX sans libellé. Ne jamais
    // déduire le type du champ de la valeur demandée par la fenêtre.
    if !current()
        || !inspect(system.0, target.click)
            .is_some_and(|field| field.kind == kind && field.target == *target)
    {
        return Err(CHANGED.into());
    }
    let active = || {
        active_app(system.0)
            .filter(|(_, pid)| *pid == target.pid)
            .map(|(app, _)| app)
            .filter(|app| {
                read_attribute(app.0, "AXFocusedUIElement")
                    .is_ok_and(|focused| focused == target.focused)
            })
    };
    if let Some(drawn) = &target.drawn {
        let click = target.click.ok_or(CHANGED)?;
        return click::insert(target.pid, value, || {
            active().is_some_and(|app| {
                attribute(app.0, "AXFocusedWindow").as_ref() == Some(&drawn.window)
            }) && current()
                && click.current()
        });
    }
    let element = target.focused.as_ref().ok_or(CHANGED)?;
    if active().is_none() || !current() || target.click.is_some_and(|click| !click.current()) {
        return Err(CHANGED.into());
    }
    let text = cf_string(value);
    if !set_attribute(element.0, "AXValue", text.0) {
        return Err("Cette application a refusé le remplissage du champ.".to_string());
    }
    Ok(())
}
