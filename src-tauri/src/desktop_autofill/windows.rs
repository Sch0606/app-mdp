//! Windows : champ repéré par MSAA (événement de focus), valeur tapée au
//! clavier dans l’application visée, ramenée au premier plan si besoin.

use std::{
    mem::{size_of, ManuallyDrop},
    sync::OnceLock,
    thread,
    time::{Duration, Instant},
};

use windows::{
    core::{Interface, PWSTR},
    Win32::{
        Foundation::{CloseHandle, HWND},
        System::{
            Com::{CoInitializeEx, IDispatch, COINIT_APARTMENTTHREADED},
            Threading::{
                GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
            Variant::{VariantClear, VARIANT, VT_DISPATCH, VT_I4},
        },
        UI::{
            Accessibility::{
                AccessibleChildren, AccessibleObjectFromEvent, IAccessible, SetWinEventHook,
                HWINEVENTHOOK, ROLE_SYSTEM_TEXT,
            },
            Input::KeyboardAndMouse::{
                SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
                KEYEVENTF_UNICODE, VIRTUAL_KEY,
            },
            WindowsAndMessaging::{
                DispatchMessageW, GetAncestor, GetForegroundWindow, GetMessageW, GetWindowLongW,
                GetWindowTextW, GetWindowThreadProcessId, SetForegroundWindow, TranslateMessage,
                EVENT_OBJECT_FOCUS, GA_ROOT, GWL_EXSTYLE, MSG, STATE_SYSTEM_PROTECTED,
                STATE_SYSTEM_READONLY, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
                WS_EX_NOACTIVATE,
            },
        },
    },
};

use super::{classify_field, is_ignored_program, FieldKind, FieldRect, FocusChange, FocusedField};

pub const SUPPORTED: bool = true;

/// Fenêtre principale de l’application visée.
pub type Target = isize;

/// État « grisé » d’un objet accessible (oleacc.h).
const STATE_SYSTEM_UNAVAILABLE: u32 = 0x1;
/// L’objet lui-même, et non l’un de ses éléments simples.
const CHILDID_SELF: i32 = 0;
/// Chromium, Electron et CEF signalent souvent le focus sur le document :
/// nombre de sauts `accFocus` suivis pour atteindre le champ.
const FOCUS_HOPS: usize = 4;
/// Recherche d’un champ mot de passe voisin : ancêtres remontés, profondeur
/// explorée sous chacun et nombre d’éléments lus au plus.
const NEIGHBOUR_ANCESTORS: usize = 3;
const NEIGHBOUR_DEPTH: usize = 2;
const NEIGHBOUR_BUDGET: usize = 80;
const NEIGHBOUR_MAX_CHILDREN: i32 = 50;

struct Watcher {
    is_enabled: Box<dyn Fn() -> bool + Send + Sync>,
    on_change: Box<dyn Fn(FocusChange) + Send + Sync>,
}

static WATCHER: OnceLock<Watcher> = OnceLock::new();

/// Lance l’observateur de focus dans son propre fil.
pub fn watch(
    is_enabled: Box<dyn Fn() -> bool + Send + Sync>,
    on_change: Box<dyn Fn(FocusChange) + Send + Sync>,
) {
    if WATCHER
        .set(Watcher {
            is_enabled,
            on_change,
        })
        .is_err()
    {
        return;
    }
    thread::spawn(|| unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let hook = SetWinEventHook(
            EVENT_OBJECT_FOCUS,
            EVENT_OBJECT_FOCUS,
            None,
            Some(on_focus),
            0,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        );
        if hook.is_invalid() {
            eprintln!("Remplissage des applications indisponible : observateur de focus refusé.");
            return;
        }
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    });
}

pub fn needs_permission(_prompt: bool) -> bool {
    false
}

/// VARIANT libéré à la fin de sa portée (références COM, chaînes).
struct OwnedVariant(VARIANT);

impl Drop for OwnedVariant {
    fn drop(&mut self) {
        // SAFETY : le VARIANT appartient à cette enveloppe et n’est plus lu.
        unsafe {
            let _ = VariantClear(&mut self.0);
        }
    }
}

fn child_variant(child: i32) -> VARIANT {
    let mut variant = VARIANT::default();
    // SAFETY : un VARIANT de type VT_I4 n’utilise que le champ `lVal`.
    unsafe {
        let inner = &mut *variant.Anonymous.Anonymous;
        inner.vt = VT_I4;
        inner.Anonymous.lVal = child;
    }
    variant
}

fn variant_i32(variant: &VARIANT) -> Option<i32> {
    // SAFETY : le type est vérifié avant de lire l’union.
    unsafe {
        let inner: &ManuallyDrop<_> = &variant.Anonymous.Anonymous;
        (inner.vt == VT_I4).then(|| inner.Anonymous.lVal)
    }
}

fn variant_accessible(variant: &VARIANT) -> Option<IAccessible> {
    // SAFETY : le type est vérifié avant de lire l’union ; la référence est
    // clonée, le VARIANT garde la sienne jusqu’à sa libération.
    unsafe {
        let inner: &ManuallyDrop<_> = &variant.Anonymous.Anonymous;
        if inner.vt != VT_DISPATCH {
            return None;
        }
        let dispatch: Option<IDispatch> = (*inner.Anonymous.pdispVal).clone();
        dispatch?.cast::<IAccessible>().ok()
    }
}

/// Élément accessible : un objet, ou l’un de ses éléments simples.
#[derive(Clone)]
struct Element {
    object: IAccessible,
    child: i32,
}

impl Element {
    fn id(&self) -> VARIANT {
        child_variant(self.child)
    }

    fn role(&self) -> Option<u32> {
        let role = OwnedVariant(unsafe { self.object.get_accRole(&self.id()) }.ok()?);
        variant_i32(&role.0).map(|role| role as u32)
    }

    fn state(&self) -> Option<u32> {
        let state = OwnedVariant(unsafe { self.object.get_accState(&self.id()) }.ok()?);
        variant_i32(&state.0).map(|state| state as u32)
    }

    fn name(&self) -> String {
        unsafe { self.object.get_accName(&self.id()) }
            .map(|name| name.to_string())
            .unwrap_or_default()
    }

    fn description(&self) -> String {
        unsafe { self.object.get_accDescription(&self.id()) }
            .map(|description| description.to_string())
            .unwrap_or_default()
    }

    fn is_text(&self) -> bool {
        self.role() == Some(ROLE_SYSTEM_TEXT)
    }

    fn is_password(&self) -> bool {
        self.is_text()
            && self
                .state()
                .is_some_and(|state| state & STATE_SYSTEM_PROTECTED != 0)
    }

    /// Élément qui a réellement le focus sous celui-ci, s’il en signale un.
    fn focused_descendant(&self) -> Option<Element> {
        if self.child != CHILDID_SELF {
            return None;
        }
        let focus = OwnedVariant(unsafe { self.object.accFocus() }.ok()?);
        if let Some(object) = variant_accessible(&focus.0) {
            return Some(Element {
                object,
                child: CHILDID_SELF,
            });
        }
        let child = variant_i32(&focus.0).filter(|child| *child != CHILDID_SELF)?;
        // Un enfant peut être un objet complet ou un élément simple.
        match unsafe { self.object.get_accChild(&child_variant(child)) }
            .ok()
            .and_then(|dispatch| dispatch.cast::<IAccessible>().ok())
        {
            Some(object) => Some(Element {
                object,
                child: CHILDID_SELF,
            }),
            None => Some(Element {
                object: self.object.clone(),
                child,
            }),
        }
    }

    fn parent(&self) -> Option<IAccessible> {
        if self.child != CHILDID_SELF {
            return Some(self.object.clone());
        }
        unsafe { self.object.accParent() }
            .ok()?
            .cast::<IAccessible>()
            .ok()
    }

    fn location(&self) -> Option<FieldRect> {
        let (mut left, mut top, mut width, mut height) = (0, 0, 0, 0);
        unsafe {
            self.object
                .accLocation(&mut left, &mut top, &mut width, &mut height, &self.id())
        }
        .ok()?;
        (width > 0 && height > 0).then(|| FieldRect {
            x: f64::from(left),
            y: f64::from(top),
            width: f64::from(width),
            height: f64::from(height),
            physical: true,
        })
    }
}

/// Cherche un champ mot de passe sous `container`, sans dépasser `budget`.
fn contains_password(container: &IAccessible, depth: usize, budget: &mut usize) -> bool {
    let count = unsafe { container.accChildCount() }
        .unwrap_or(0)
        .clamp(0, NEIGHBOUR_MAX_CHILDREN);
    if count == 0 {
        return false;
    }
    let mut raw: Vec<VARIANT> = (0..count).map(|_| VARIANT::default()).collect();
    let mut obtained = 0i32;
    let listed = unsafe { AccessibleChildren(container, 0, &mut raw, &mut obtained) }.is_ok();
    let children: Vec<OwnedVariant> = raw.into_iter().map(OwnedVariant).collect();
    if !listed {
        return false;
    }
    for child in children.iter().take(obtained.max(0) as usize) {
        if *budget == 0 {
            return false;
        }
        *budget -= 1;
        let element = match variant_accessible(&child.0) {
            Some(object) => Element {
                object,
                child: CHILDID_SELF,
            },
            None => match variant_i32(&child.0) {
                Some(id) => Element {
                    object: container.clone(),
                    child: id,
                },
                None => continue,
            },
        };
        if element.is_password() {
            return true;
        }
        if depth > 1
            && element.child == CHILDID_SELF
            && contains_password(&element.object, depth - 1, budget)
        {
            return true;
        }
    }
    false
}

/// Vrai si un champ mot de passe se trouve dans le même formulaire : sert à
/// reconnaître un champ identifiant que l’application n’a pas nommé.
fn near_password_field(field: &Element) -> bool {
    let mut budget = NEIGHBOUR_BUDGET;
    let mut ancestor = field.parent();
    for _ in 0..NEIGHBOUR_ANCESTORS {
        let Some(container) = ancestor else {
            return false;
        };
        if contains_password(&container, NEIGHBOUR_DEPTH, &mut budget) {
            return true;
        }
        if budget == 0 {
            return false;
        }
        ancestor = Element {
            object: container,
            child: CHILDID_SELF,
        }
        .parent();
    }
    false
}

fn program_of(hwnd: HWND) -> Option<String> {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if pid == 0 {
        return None;
    }
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut buffer = [0u16; 1024];
    let mut size = buffer.len() as u32;
    let result = unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &mut size,
        )
    };
    unsafe {
        let _ = CloseHandle(process);
    }
    result.ok()?;
    let path = String::from_utf16_lossy(&buffer[..size as usize]);
    Some(
        std::path::Path::new(&path)
            .file_stem()?
            .to_string_lossy()
            .to_string(),
    )
}

fn never_activates(hwnd: HWND) -> bool {
    let style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
    style & WS_EX_NOACTIVATE.0 != 0
}

fn process_id(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

fn window_title(hwnd: HWND) -> String {
    let mut buffer = [0u16; 512];
    let length = unsafe { GetWindowTextW(hwnd, &mut buffer) }.max(0) as usize;
    String::from_utf16_lossy(&buffer[..length])
}

fn focused_field(hwnd: HWND, object: i32, child: i32) -> Option<(FieldKind, FieldRect)> {
    let mut accessible: Option<IAccessible> = None;
    let mut variant = VARIANT::default();
    unsafe {
        AccessibleObjectFromEvent(
            hwnd,
            object as u32,
            child as u32,
            &mut accessible,
            &mut variant,
        )
    }
    .ok()?;
    let variant = OwnedVariant(variant);
    let mut element = Element {
        object: accessible?,
        child: variant_i32(&variant.0).unwrap_or(CHILDID_SELF),
    };
    // Fenêtre ou document signalé à la place du champ (applications
    // Chromium, Electron et CEF, fenêtre qui reprend le premier plan) : on
    // descend jusqu’à l’élément qui a vraiment le focus.
    for _ in 0..FOCUS_HOPS {
        if element.is_text() {
            break;
        }
        element = element.focused_descendant()?;
    }
    if !element.is_text() {
        return None;
    }
    let state = element.state()?;
    if state & (STATE_SYSTEM_READONLY | STATE_SYSTEM_UNAVAILABLE) != 0 {
        return None;
    }
    let name = element.name();
    let label = if name.trim().is_empty() {
        element.description()
    } else {
        name
    };
    let kind = classify_field(&label, state & STATE_SYSTEM_PROTECTED != 0)
        .or_else(|| near_password_field(&element).then_some(FieldKind::Username))?;
    Some((kind, element.location()?))
}

unsafe extern "system" fn on_focus(
    _hook: HWINEVENTHOOK,
    _event: u32,
    hwnd: HWND,
    object: i32,
    child: i32,
    _thread: u32,
    _time: u32,
) {
    let Some(watcher) = WATCHER.get() else { return };
    if hwnd.is_invalid() {
        return;
    }
    if !(watcher.is_enabled)() {
        (watcher.on_change)(FocusChange::Elsewhere);
        return;
    }
    let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
    let root = if root.is_invalid() { hwnd } else { root };
    // Fenêtres de Clave (vues web comprises, rattachées à ses fenêtres). La
    // fenêtre de suggestions ne prend jamais l’activation : un clic dedans ne
    // la masque pas. La fenêtre principale, elle, met fin à la suggestion.
    if process_id(root) == unsafe { GetCurrentProcessId() } {
        if !never_activates(root) {
            (watcher.on_change)(FocusChange::Elsewhere);
        }
        return;
    }
    // Le programme est celui qui possède le champ : une application du
    // Microsoft Store vit dans une fenêtre d’ApplicationFrameHost.
    let program = program_of(hwnd).or_else(|| program_of(root));
    let change = match program {
        Some(program) if !is_ignored_program(&program) => {
            match focused_field(hwnd, object, child) {
                Some((kind, rect)) => FocusChange::Field(FocusedField {
                    target: root.0 as isize,
                    root: root.0 as isize,
                    title: window_title(root),
                    program,
                    kind,
                    rect,
                }),
                None => FocusChange::Elsewhere,
            }
        }
        // Navigateur, Clave, invite du système, ou programme illisible
        // (application lancée en administrateur).
        _ => FocusChange::Elsewhere,
    };
    (watcher.on_change)(change);
}

fn type_text(text: &str) -> Result<(), String> {
    let mut inputs = Vec::with_capacity(text.len() * 4);
    for unit in text.encode_utf16() {
        for flags in [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP] {
            inputs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(0),
                        wScan: unit,
                        dwFlags: flags,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }
    }
    let sent = unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else {
        Err("Windows a refusé la saisie dans cette application.".to_string())
    }
}

fn is_foreground(target: Target) -> bool {
    unsafe { GetAncestor(GetForegroundWindow(), GA_ROOT) }.0 as isize == target
}

/// Tape la valeur dans le champ. Si un clic dans la fenêtre de suggestions a
/// fait passer Clave au premier plan, l’application visée y revient d’abord :
/// Windows lui rend alors le focus de son champ.
pub fn fill(target: &Target, value: &str) -> Result<(), String> {
    if !is_foreground(*target) {
        unsafe {
            let _ = SetForegroundWindow(HWND(*target as _));
        }
        let deadline = Instant::now() + Duration::from_millis(600);
        while !is_foreground(*target) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        if !is_foreground(*target) {
            return Err("L’application visée n’est plus au premier plan.".to_string());
        }
        thread::sleep(Duration::from_millis(80));
    }
    type_text(value)
}
