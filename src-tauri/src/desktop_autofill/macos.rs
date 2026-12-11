//! macOS : champ repéré par l’API d’accessibilité (élément ayant le focus,
//! relevé régulièrement), valeur écrite directement dans le champ
//! (`AXValue`), ou tapée au clavier si l’application refuse.
//!
//! Exige la permission Réglages Système › Confidentialité et sécurité ›
//! Accessibilité.

use std::{
    ffi::c_void,
    sync::{Mutex, OnceLock},
    thread,
    time::Duration,
};

use super::{classify_field, FieldKind, FieldRect, FocusChange, FocusedField};

pub const SUPPORTED: bool = true;

type CFTypeRef = *const c_void;
type CFStringRef = *const c_void;
type AXUIElementRef = *const c_void;
type AXError = i32;

const AX_SUCCESS: AXError = 0;
const AX_VALUE_CG_POINT: u32 = 1;
const AX_VALUE_CG_SIZE: u32 = 2;
const UTF8: u32 = 0x0800_0100;
const HID_EVENT_TAP: u32 = 0;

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
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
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
    fn AXValueGetValue(value: CFTypeRef, value_type: u32, out: *mut c_void) -> u8;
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

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventCreateKeyboardEvent(source: *const c_void, keycode: u16, key_down: bool)
        -> CFTypeRef;
    fn CGEventKeyboardSetUnicodeString(event: CFTypeRef, length: usize, text: *const u16);
    fn CGEventPost(tap: u32, event: CFTypeRef);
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
        (!value.is_null()).then_some(Self(value))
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

fn attribute(element: CFTypeRef, name: &str) -> Option<Owned> {
    let name = cf_string(name);
    let mut value: CFTypeRef = std::ptr::null();
    let error = unsafe { AXUIElementCopyAttributeValue(element, name.0, &mut value) };
    if error == AX_SUCCESS {
        Owned::new(value)
    } else {
        None
    }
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
    let path = String::from_utf8_lossy(&buffer[..length as usize]).into_owned();
    path.split('/')
        .find_map(|part| part.strip_suffix(".app"))
        .map(str::to_string)
        .or_else(|| path.rsplit('/').next().map(str::to_string))
        .unwrap_or_default()
}

pub fn needs_permission(prompt: bool) -> bool {
    unsafe {
        let options = if prompt {
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks as *const c_void,
                &kCFTypeDictionaryValueCallBacks as *const c_void,
            )
        } else {
            std::ptr::null()
        };
        let trusted = AXIsProcessTrustedWithOptions(options) != 0;
        if !options.is_null() {
            CFRelease(options);
        }
        !trusted
    }
}

/// Champ visé : l’élément d’accessibilité et le processus de son application.
#[derive(Clone)]
pub struct Target {
    element: Owned,
    pid: i32,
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

fn field_kind(element: CFTypeRef) -> Option<FieldKind> {
    if string_attribute(element, "AXRole")? != "AXTextField" {
        return None;
    }
    if let Some(enabled) = attribute(element, "AXEnabled") {
        if unsafe { CFEqual(enabled.0, kCFBooleanTrue) } == 0 {
            return None;
        }
    }
    let secure = string_attribute(element, "AXSubrole").as_deref() == Some("AXSecureTextField");
    let name = [
        "AXTitle",
        "AXDescription",
        "AXPlaceholderValue",
        "AXIdentifier",
        "AXHelp",
    ]
    .iter()
    .filter_map(|name| string_attribute(element, name))
    .collect::<Vec<_>>()
    .join(" ");
    classify_field(&name, secure)
}

fn field_rect(element: CFTypeRef) -> FieldRect {
    let mut point = CGPoint::default();
    let mut size = CGSize::default();
    let known = unsafe {
        attribute(element, "AXPosition").is_some_and(|value| {
            AXValueGetValue(
                value.0,
                AX_VALUE_CG_POINT,
                (&mut point as *mut CGPoint).cast(),
            ) != 0
        }) && attribute(element, "AXSize").is_some_and(|value| {
            AXValueGetValue(value.0, AX_VALUE_CG_SIZE, (&mut size as *mut CGSize).cast()) != 0
        })
    };
    if !known {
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

/// Relève l’élément ayant le focus et signale chaque changement.
pub fn watch(
    is_enabled: Box<dyn Fn() -> bool + Send + Sync>,
    on_change: Box<dyn Fn(FocusChange) + Send + Sync>,
) {
    static STARTED: OnceLock<()> = OnceLock::new();
    if STARTED.set(()).is_err() {
        return;
    }
    thread::spawn(move || {
        let own_pid = std::process::id() as i32;
        let Some(system) = Owned::new(unsafe { AXUIElementCreateSystemWide() }) else {
            return;
        };
        let mut last: Option<Owned> = None;
        loop {
            if !is_enabled() || needs_permission(false) {
                last = None;
                thread::sleep(Duration::from_secs(2));
                continue;
            }
            thread::sleep(Duration::from_millis(300));

            let Some(app) = attribute(system.0, "AXFocusedApplication") else {
                continue;
            };
            let Some(pid) = pid_of(app.0) else { continue };
            // Clave lui-même (clic dans la fenêtre de suggestions) : on garde
            // la suggestion en cours.
            if pid == own_pid {
                continue;
            }
            enable_manual_accessibility(app.0, pid);
            let focused = attribute(app.0, "AXFocusedUIElement");
            let unchanged = match (&focused, &last) {
                (Some(focused), Some(last)) => unsafe { CFEqual(focused.0, last.0) != 0 },
                (None, None) => true,
                _ => false,
            };
            if unchanged {
                continue;
            }
            last = focused.clone();
            let change = focused
                .and_then(|element| {
                    let kind = field_kind(element.0)?;
                    let title = attribute(app.0, "AXFocusedWindow")
                        .and_then(|window| string_attribute(window.0, "AXTitle"))
                        .or_else(|| string_attribute(app.0, "AXTitle"))
                        .unwrap_or_default();
                    Some(FocusedField {
                        rect: field_rect(element.0),
                        target: Target { element, pid },
                        root: pid as isize,
                        program: program_of(pid),
                        title,
                        kind,
                    })
                })
                .map_or(FocusChange::Elsewhere, FocusChange::Field);
            on_change(change);
        }
    });
}

fn type_text(text: &str) -> Result<(), String> {
    let units: Vec<u16> = text.encode_utf16().collect();
    for chunk in units.chunks(16) {
        for key_down in [true, false] {
            let event =
                Owned::new(unsafe { CGEventCreateKeyboardEvent(std::ptr::null(), 0, key_down) })
                    .ok_or_else(|| {
                        "macOS a refusé la saisie dans cette application.".to_string()
                    })?;
            unsafe {
                CGEventKeyboardSetUnicodeString(event.0, chunk.len(), chunk.as_ptr());
                CGEventPost(HID_EVENT_TAP, event.0);
            }
        }
        thread::sleep(Duration::from_millis(8));
    }
    Ok(())
}

/// Écrit la valeur dans le champ. Si l’application refuse, la ramène au
/// premier plan avec le focus sur le champ, puis la tape au clavier.
pub fn fill(target: &Target, value: &str) -> Result<(), String> {
    let text = cf_string(value);
    if set_attribute(target.element.0, "AXValue", text.0) {
        return Ok(());
    }
    let Some(app) = Owned::new(unsafe { AXUIElementCreateApplication(target.pid) }) else {
        return Err("L’application visée est introuvable.".to_string());
    };
    unsafe {
        set_attribute(app.0, "AXFrontmost", kCFBooleanTrue);
        set_attribute(target.element.0, "AXFocused", kCFBooleanTrue);
    }
    thread::sleep(Duration::from_millis(200));
    let system = Owned::new(unsafe { AXUIElementCreateSystemWide() })
        .ok_or_else(|| "Accessibilité indisponible.".to_string())?;
    let frontmost = attribute(system.0, "AXFocusedApplication").and_then(|app| pid_of(app.0));
    let focused = attribute(app.0, "AXFocusedUIElement")
        .is_some_and(|element| unsafe { CFEqual(element.0, target.element.0) != 0 });
    if frontmost != Some(target.pid) || !focused {
        return Err("L’application visée n’est plus au premier plan.".to_string());
    }
    type_text(value)
}
