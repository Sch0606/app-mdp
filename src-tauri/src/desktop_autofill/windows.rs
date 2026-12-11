//! Windows : champ repéré par MSAA (événement de focus), valeur tapée au
//! clavier tant que l’application visée reste au premier plan.

use std::{
    mem::{size_of, ManuallyDrop},
    sync::OnceLock,
    thread,
};

use windows::{
    core::PWSTR,
    Win32::{
        Foundation::{CloseHandle, HWND, POINT},
        Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST},
        System::{
            Com::{CoInitializeEx, COINIT_APARTMENTTHREADED},
            Threading::{
                GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
            Variant::{VARIANT, VT_I4},
        },
        UI::{
            Accessibility::{
                AccessibleObjectFromEvent, IAccessible, SetWinEventHook, HWINEVENTHOOK,
                ROLE_SYSTEM_TEXT,
            },
            HiDpi::GetDpiForWindow,
            Input::KeyboardAndMouse::{
                SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
                KEYEVENTF_UNICODE, VIRTUAL_KEY,
            },
            WindowsAndMessaging::{
                DispatchMessageW, GetAncestor, GetForegroundWindow, GetMessageW, GetWindowTextW,
                GetWindowThreadProcessId, SetWindowPos, TranslateMessage, EVENT_OBJECT_FOCUS,
                GA_ROOT, HWND_TOPMOST, MSG, STATE_SYSTEM_PROTECTED, STATE_SYSTEM_READONLY,
                SWP_NOACTIVATE, SWP_SHOWWINDOW, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
            },
        },
    },
};

use super::{
    classify_field, popup_height, FieldRect, FocusChange, FocusedField, PopupWindow, POPUP_GAP,
    POPUP_WIDTH,
};

pub const SUPPORTED: bool = true;

/// Fenêtre principale de l’application visée.
pub type Target = isize;

/// État « grisé » d’un objet accessible (oleacc.h).
const STATE_SYSTEM_UNAVAILABLE: u32 = 0x1;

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
    if WATCHER.set(Watcher { is_enabled, on_change }).is_err() {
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

fn program_of(hwnd: HWND) -> Option<(u32, String)> {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if pid == 0 {
        return None;
    }
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut buffer = [0u16; 1024];
    let mut size = buffer.len() as u32;
    let result = unsafe {
        QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut size)
    };
    unsafe {
        let _ = CloseHandle(process);
    }
    result.ok()?;
    let path = String::from_utf16_lossy(&buffer[..size as usize]);
    let stem = std::path::Path::new(&path)
        .file_stem()?
        .to_string_lossy()
        .to_string();
    Some((pid, stem))
}

fn window_title(hwnd: HWND) -> String {
    let mut buffer = [0u16; 512];
    let length = unsafe { GetWindowTextW(hwnd, &mut buffer) }.max(0) as usize;
    String::from_utf16_lossy(&buffer[..length])
}

fn focused_field(hwnd: HWND, object: i32, child: i32) -> Option<(super::FieldKind, FieldRect)> {
    let mut accessible: Option<IAccessible> = None;
    let mut variant = VARIANT::default();
    unsafe {
        AccessibleObjectFromEvent(hwnd, object as u32, child as u32, &mut accessible, &mut variant)
    }
    .ok()?;
    let accessible = accessible?;
    let child = variant_i32(&variant).unwrap_or(0);
    let target = child_variant(child);

    let role = unsafe { accessible.get_accRole(&target) }.ok()?;
    if variant_i32(&role)? as u32 != ROLE_SYSTEM_TEXT {
        return None;
    }
    let state = variant_i32(&unsafe { accessible.get_accState(&target) }.ok()?)? as u32;
    if state & (STATE_SYSTEM_READONLY | STATE_SYSTEM_UNAVAILABLE) != 0 {
        return None;
    }
    let name = unsafe { accessible.get_accName(&target) }
        .map(|name| name.to_string())
        .unwrap_or_default();
    let kind = classify_field(&name, state & STATE_SYSTEM_PROTECTED != 0)?;

    let (mut left, mut top, mut width, mut height) = (0, 0, 0, 0);
    unsafe { accessible.accLocation(&mut left, &mut top, &mut width, &mut height, &target) }.ok()?;
    if width <= 0 || height <= 0 {
        return None;
    }
    let dpi = unsafe { GetDpiForWindow(hwnd) };
    Some((
        kind,
        FieldRect {
            x: f64::from(left),
            y: f64::from(top),
            width: f64::from(width),
            height: f64::from(height),
            physical: true,
            scale: if dpi == 0 { 1.0 } else { f64::from(dpi) / 96.0 },
        },
    ))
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
    let Some((pid, program)) = program_of(root) else { return };
    // Fenêtres de Clave (vues web comprises, rattachées à sa fenêtre
    // principale) : ignorées sans masquer la suggestion en cours.
    if pid == unsafe { GetCurrentProcessId() } {
        return;
    }
    let change = match focused_field(hwnd, object, child) {
        Some((kind, rect)) => FocusChange::Field(FocusedField {
            target: root.0 as isize,
            root: root.0 as isize,
            title: window_title(root),
            program,
            kind,
            rect,
        }),
        None => FocusChange::Elsewhere,
    };
    (watcher.on_change)(change);
}

/// Place la fenêtre de suggestions sous le champ (au-dessus s’il n’y a pas
/// la place), sans lui donner le focus.
pub fn show_popup(window: &PopupWindow, rect: &FieldRect, rows: usize) {
    let Ok(raw) = window.hwnd() else { return };
    let popup = HWND(raw.0 as _);
    let width = (POPUP_WIDTH * rect.scale).round() as i32;
    let height = (popup_height(rows) * rect.scale).round() as i32;
    let gap = (POPUP_GAP * rect.scale).round() as i32;
    let (left, top, bottom) = (rect.x as i32, rect.y as i32, (rect.y + rect.height) as i32);

    let mut x = left;
    let mut y = bottom + gap;
    let monitor = unsafe { MonitorFromPoint(POINT { x: left, y: top }, MONITOR_DEFAULTTONEAREST) };
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        let area = info.rcWork;
        if y + height > area.bottom {
            y = top - height - gap;
        }
        x = x.clamp(area.left, (area.right - width).max(area.left));
        y = y.max(area.top);
    }
    unsafe {
        let _ = SetWindowPos(
            popup,
            Some(HWND_TOPMOST),
            x,
            y,
            width,
            height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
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

/// Tape la valeur dans le champ, seulement si l’application visée est
/// toujours au premier plan.
pub fn fill(target: &Target, value: &str) -> Result<(), String> {
    let foreground = unsafe { GetAncestor(GetForegroundWindow(), GA_ROOT) };
    if foreground.0 as isize != *target {
        return Err("L’application visée n’est plus au premier plan.".to_string());
    }
    type_text(value)
}
