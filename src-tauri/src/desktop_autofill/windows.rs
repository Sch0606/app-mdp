//! Windows : UI Automation pour les contrôles modernes, MSAA pour les
//! applications plus anciennes. L’écriture vise toujours le contrôle identifié.

use std::{
    mem::ManuallyDrop,
    sync::{mpsc, OnceLock},
    thread,
    time::Duration,
};

use windows::{
    core::{Interface, BSTR, PWSTR},
    Win32::{
        Foundation::{CloseHandle, HWND},
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch, CLSCTX_INPROC_SERVER,
                COINIT_MULTITHREADED,
            },
            Ole::{
                SafeArrayDestroy, SafeArrayGetDim, SafeArrayGetElement, SafeArrayGetElemsize,
                SafeArrayGetLBound, SafeArrayGetUBound,
            },
            Threading::{
                GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
            Variant::{VariantClear, VARIANT, VT_DISPATCH, VT_I4},
        },
        UI::{
            Accessibility::{
                AccessibleChildren, AccessibleObjectFromEvent, CUIAutomation, IAccessible,
                IUIAutomation, IUIAutomationElement, IUIAutomationValuePattern, SetWinEventHook,
                UIA_EditControlTypeId, UIA_ValuePatternId, HWINEVENTHOOK, ROLE_SYSTEM_TEXT,
            },
            WindowsAndMessaging::{
                DispatchMessageW, GetAncestor, GetForegroundWindow, GetMessageW, GetWindowTextW,
                GetWindowThreadProcessId, TranslateMessage, EVENT_OBJECT_FOCUS,
                EVENT_SYSTEM_CAPTUREEND, EVENT_SYSTEM_FOREGROUND, GA_ROOT, MSG,
                STATE_SYSTEM_FOCUSED, STATE_SYSTEM_PROTECTED, STATE_SYSTEM_READONLY,
                WINEVENT_OUTOFCONTEXT,
            },
        },
    },
};

use super::{
    classify_field, is_ignored_program, FieldKind, FieldRect, FocusChange, FocusedField, CHANGED,
};

#[path = "windows_click.rs"]
mod click;
use click::TextClick;

pub const SUPPORTED: bool = true;

#[derive(Clone, Copy, PartialEq)]
struct FocusEvent {
    hwnd: isize,
    object: i32,
    child: i32,
}

#[derive(Clone, PartialEq)]
enum Control {
    Automation { pid: i32, id: Vec<i32> },
    Legacy { event: FocusEvent, rect: FieldRect },
    Drawn(TextClick),
}

#[derive(Clone, PartialEq)]
pub struct Target {
    root: isize,
    pid: u32,
    control: Control,
}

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

enum Event {
    Focus(FocusEvent),
    Foreground,
    CaptureEnd(isize),
}

static EVENTS: OnceLock<mpsc::Sender<Event>> = OnceLock::new();

/// L’observateur ne fait aucun appel COM dans le rappel Windows. Le fil
/// d’accessibilité regroupe les rafales et vérifie aussi le focus des
/// applications UIA qui n’émettent pas d’événement MSAA.
pub fn watch(
    is_enabled: Box<dyn Fn() -> bool + Send + Sync>,
    on_change: Box<dyn Fn(FocusChange) + Send + Sync>,
) {
    let (sender, events) = mpsc::channel();
    if EVENTS.set(sender).is_err() {
        return;
    }
    thread::spawn(|| unsafe {
        for event in [
            EVENT_OBJECT_FOCUS,
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_CAPTUREEND,
        ] {
            let hook = SetWinEventHook(
                event,
                event,
                None,
                Some(on_focus),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            );
            if hook.is_invalid() {
                eprintln!(
                    "Événements de focus indisponibles. Clave utilise l’accessibilité Windows."
                );
            }
        }
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    });
    thread::spawn(move || {
        let Ok(_com) = ComThread::start() else { return };
        let automation = automation();
        let mut previous = None;
        let mut legacy_event = None;
        let mut click = None;
        loop {
            let event = events.recv_timeout(Duration::from_millis(400)).ok();
            let pending = event.into_iter().chain(events.try_iter());
            if !is_enabled() {
                pending.for_each(drop);
                previous = None;
                legacy_event = None;
                click = None;
                continue;
            }
            let mut clicked = false;
            for event in pending {
                match event {
                    Event::Foreground => {
                        legacy_event = None;
                        click = None;
                    }
                    Event::Focus(event) => {
                        // La vue des suggestions peut émettre son propre événement
                        // sans prendre le premier plan à l’application.
                        if root_of(HWND(event.hwnd as _)) == unsafe { GetForegroundWindow() } {
                            legacy_event = Some(event);
                            click = None;
                        }
                    }
                    Event::CaptureEnd(hwnd) => {
                        let root = root_of(HWND(hwnd as _));
                        if root == unsafe { GetForegroundWindow() }
                            && process_id(root) != unsafe { GetCurrentProcessId() }
                        {
                            click = TextClick::capture(root);
                            clicked = click.is_some();
                        }
                    }
                }
            }
            click = click.filter(TextClick::active);
            let field = inspect(automation.as_ref(), legacy_event, click);
            if field
                .as_ref()
                .is_some_and(|field| field.kind != FieldKind::Unverified)
            {
                click = None;
            }
            let key = field.as_ref().map(|f| (f.target.clone(), f.kind, f.rect));
            if key != previous || (clicked && key.is_some()) {
                previous = key;
                on_change(field.map_or(FocusChange::Elsewhere, FocusChange::Field));
            }
        }
    });
}

unsafe extern "system" fn on_focus(
    _hook: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    object: i32,
    child: i32,
    _thread: u32,
    _time: u32,
) {
    if let Some(sender) = EVENTS.get() {
        let _ = sender.send(match event {
            EVENT_OBJECT_FOCUS => Event::Focus(FocusEvent {
                hwnd: hwnd.0 as isize,
                object,
                child,
            }),
            EVENT_SYSTEM_CAPTUREEND => Event::CaptureEnd(hwnd.0 as isize),
            _ => Event::Foreground,
        });
    }
}

struct ComThread;

impl ComThread {
    fn start() -> Result<Self, String> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }
            .ok()
            .map(|_| Self)
            .map_err(|_| "Accessibilité Windows indisponible.".to_string())
    }
}

impl Drop for ComThread {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn automation() -> Option<IUIAutomation> {
    unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.ok()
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

fn root_of(hwnd: HWND) -> HWND {
    unsafe { GetAncestor(hwnd, GA_ROOT) }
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

fn legacy_field(event: FocusEvent) -> Option<(FieldKind, FieldRect, Element)> {
    let FocusEvent {
        hwnd,
        object,
        child,
    } = event;
    let hwnd = HWND(hwnd as _);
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
    if state & (STATE_SYSTEM_READONLY | STATE_SYSTEM_UNAVAILABLE) != 0
        || state & STATE_SYSTEM_FOCUSED == 0
    {
        return None;
    }
    let name = element.name();
    let label = if name.trim().is_empty() {
        element.description()
    } else {
        name
    };
    let protected = state & STATE_SYSTEM_PROTECTED != 0;
    let kind = classify_field(&label, protected).or_else(|| {
        (!protected && label.trim().is_empty() && near_password_field(&element))
            .then_some(FieldKind::Username)
    })?;
    Some((kind, element.location()?, element))
}

/// L’identifiant UIA est un tableau opaque d’entiers. On le copie pour ne
/// jamais transférer de référence COM entre l’observateur et la commande.
fn runtime_id(element: &IUIAutomationElement) -> Option<Vec<i32>> {
    // SAFETY : GetRuntimeId cède le tableau à l’appelant. Sa forme et la
    // taille des éléments sont vérifiées avant lecture, puis il est libéré.
    unsafe {
        let array = element.GetRuntimeId().ok()?;
        if array.is_null() {
            return None;
        }
        let result = (|| {
            if SafeArrayGetDim(array) != 1 || SafeArrayGetElemsize(array) != 4 {
                return None;
            }
            let start = SafeArrayGetLBound(array, 1).ok()?;
            let end = SafeArrayGetUBound(array, 1).ok()?;
            if !(0..128).contains(&end.checked_sub(start)?) {
                return None;
            }
            (start..=end)
                .map(|i| {
                    let mut value = 0i32;
                    SafeArrayGetElement(array, &i, (&mut value as *mut i32).cast()).ok()?;
                    Some(value)
                })
                .collect()
        })();
        let _ = SafeArrayDestroy(array);
        result
    }
}

fn automation_field(
    automation: &IUIAutomation,
    root: HWND,
) -> Option<(FieldKind, FieldRect, Control, IUIAutomationValuePattern)> {
    // SAFETY : les interfaces COM ne quittent pas ce fil initialisé en MTA.
    unsafe {
        let element = automation.GetFocusedElement().ok()?;
        if element.CurrentControlType().ok()? != UIA_EditControlTypeId
            || !element.CurrentHasKeyboardFocus().ok()?.as_bool()
            || !element.CurrentIsEnabled().ok()?.as_bool()
            || element.CurrentIsOffscreen().ok()?.as_bool()
        {
            return None;
        }
        let pattern = element
            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            .ok()?;
        if pattern.CurrentIsReadOnly().ok()?.as_bool() {
            return None;
        }
        let label = [
            element.CurrentName(),
            element.CurrentAutomationId(),
            element.CurrentHelpText(),
            element
                .CurrentLabeledBy()
                .and_then(|label| label.CurrentName()),
        ]
        .into_iter()
        .flatten()
        .map(|s| s.to_string())
        .collect::<Vec<_>>()
        .join(" ");
        let kind = classify_field(&label, element.CurrentIsPassword().ok()?.as_bool())?;
        let bounds = element.CurrentBoundingRectangle().ok()?;
        let rect = FieldRect {
            x: f64::from(bounds.left),
            y: f64::from(bounds.top),
            width: f64::from(bounds.right) - f64::from(bounds.left),
            height: f64::from(bounds.bottom) - f64::from(bounds.top),
            physical: true,
        };
        if rect.width <= 0.0 || rect.height <= 0.0 {
            return None;
        }
        let control = Control::Automation {
            pid: element.CurrentProcessId().ok()?,
            id: runtime_id(&element)?,
        };
        // Certains contrôles (WebView, applications du Store) appartiennent
        // à un autre processus. Vérifier la fenêtre qui les héberge.
        let native = element.CurrentNativeWindowHandle().ok()?;
        if !native.is_invalid() && root_of(native) != root {
            return None;
        }
        if !element.CurrentHasKeyboardFocus().ok()?.as_bool() {
            return None;
        }
        Some((kind, rect, control, pattern))
    }
}

fn inspect(
    automation: Option<&IUIAutomation>,
    event: Option<FocusEvent>,
    click: Option<TextClick>,
) -> Option<FocusedField> {
    let root = root_of(unsafe { GetForegroundWindow() });
    let pid = process_id(root);
    if root.is_invalid() || pid == 0 || pid == unsafe { GetCurrentProcessId() } {
        return None;
    }
    let mut program = program_of(root)?;
    if is_ignored_program(&program) {
        return None;
    }
    let event = event.filter(|e| root_of(HWND(e.hwnd as _)) == root);
    if program.eq_ignore_ascii_case("applicationframehost") {
        program = program_of(HWND(event?.hwnd as _))?;
        if is_ignored_program(&program) {
            return None;
        }
    }
    let (kind, rect, control) = if let Some((kind, rect, control, _)) =
        automation.and_then(|ui| automation_field(ui, root))
    {
        (kind, rect, control)
    } else if let Some((event, (kind, rect, _))) =
        event.and_then(|event| legacy_field(event).map(|field| (event, field)))
    {
        (kind, rect, Control::Legacy { event, rect })
    } else {
        let click = click?;
        if click.root != root.0 as isize || !click.opaque(automation?) {
            return None;
        }
        (FieldKind::Unverified, click.anchor(), Control::Drawn(click))
    };
    if root != root_of(unsafe { GetForegroundWindow() }) {
        return None;
    }
    Some(FocusedField {
        target: Target {
            root: root.0 as isize,
            pid,
            control,
        },
        root: root.0 as isize,
        title: window_title(root),
        program,
        kind,
        rect,
    })
}

pub fn fill(
    target: &Target,
    kind: FieldKind,
    value: &str,
    current: &dyn Fn() -> bool,
) -> Result<(), String> {
    let _com = ComThread::start()?;
    let active = || {
        let root = root_of(unsafe { GetForegroundWindow() });
        root.0 as isize == target.root && process_id(root) == target.pid && current()
    };
    if !active() {
        return Err(CHANGED.to_string());
    }
    let result = match &target.control {
        Control::Drawn(click) => {
            if kind != FieldKind::Unverified || !click.opaque(&automation().ok_or(CHANGED)?) {
                return Err(CHANGED.to_string());
            }
            return click.insert(value, &active);
        }
        Control::Automation { .. } => {
            let (now, _, control, pattern) = automation()
                .as_ref()
                .and_then(|ui| automation_field(ui, HWND(target.root as _)))
                .ok_or(CHANGED)?;
            if now != kind || control != target.control || !active() {
                return Err(CHANGED.to_string());
            }
            unsafe { pattern.SetValue(&BSTR::from(value)) }
        }
        Control::Legacy { event, rect } => {
            let (now, bounds, element) = legacy_field(*event).ok_or(CHANGED)?;
            if now != kind
                || bounds != *rect
                || root_of(HWND(event.hwnd as _)).0 as isize != target.root
                || !active()
            {
                return Err(CHANGED.to_string());
            }
            unsafe {
                element
                    .object
                    .put_accValue(&element.id(), &BSTR::from(value))
            }
        }
    };
    result.map_err(|_| "Cette application a refusé le remplissage du champ.".to_string())
}
