//! Linux : champ repéré par AT-SPI (bus d’accessibilité sur D-Bus), valeur
//! écrite directement dans le champ (interface `EditableText`), ce qui
//! fonctionne aussi sous Wayland. Sous Wayland, la position des champs n’est
//! pas connue : la fenêtre de suggestions s’affiche alors au centre.

use std::{collections::HashMap, thread, time::Duration};

use zbus::{
    blocking::{connection::Builder, Connection, MessageIterator, Proxy},
    message::Type as MessageType,
    zvariant::{OwnedObjectPath, OwnedValue},
    MatchRule,
};

use super::{classify_field, FieldKind, FieldRect, FocusChange, FocusedField};

pub const SUPPORTED: bool = true;

const ACCESSIBLE: &str = "org.a11y.atspi.Accessible";
const COMPONENT: &str = "org.a11y.atspi.Component";
const EDITABLE_TEXT: &str = "org.a11y.atspi.EditableText";

// Rôles et états AT-SPI (atspi-constants.h).
const ROLE_PASSWORD_TEXT: u32 = 40;
const ROLE_TEXT: u32 = 61;
const ROLE_ENTRY: u32 = 79;
const STATE_DEFUNCT: u32 = 6;
const STATE_EDITABLE: u32 = 7;
const STATE_FOCUSED: u32 = 12;
const STATE_SENSITIVE: u32 = 24;
const STATE_READ_ONLY: u32 = 43;
const COORD_TYPE_SCREEN: u32 = 0;

/// Champ visé : nom de l’application sur le bus et chemin de l’objet.
#[derive(Clone)]
pub struct Target {
    bus: Connection,
    bus_name: String,
    path: String,
}

pub fn needs_permission(_prompt: bool) -> bool {
    false
}

/// Ouvre le bus d’accessibilité et demande aux applications d’exposer leurs
/// champs (propriété `IsEnabled`, celle qu’activent les lecteurs d’écran).
fn accessibility_bus() -> zbus::Result<Connection> {
    let session = Connection::session()?;
    let status = Proxy::new(&session, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Status")?;
    if !status.get_property::<bool>("IsEnabled").unwrap_or(false) {
        let _ = status.set_property("IsEnabled", true);
    }
    let launcher = Proxy::new(&session, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus")?;
    let address: String = launcher.call("GetAddress", &())?;
    Builder::address(address.as_str())?.build()
}

fn proxy<'a>(
    bus: &'a Connection,
    target: &'a Target,
    interface: &'static str,
) -> zbus::Result<Proxy<'a>> {
    Proxy::new(
        bus,
        target.bus_name.as_str(),
        target.path.as_str(),
        interface,
    )
}

fn has_state(states: &[u32], state: u32) -> bool {
    states
        .get((state / 32) as usize)
        .is_some_and(|word| word & (1 << (state % 32)) != 0)
}

fn field_kind(bus: &Connection, target: &Target) -> Option<FieldKind> {
    let accessible = proxy(bus, target, ACCESSIBLE).ok()?;
    let role: u32 = accessible.call("GetRole", &()).ok()?;
    if !matches!(role, ROLE_PASSWORD_TEXT | ROLE_TEXT | ROLE_ENTRY) {
        return None;
    }
    let states: Vec<u32> = accessible.call("GetState", &()).ok()?;
    if !has_state(&states, STATE_FOCUSED)
        || has_state(&states, STATE_DEFUNCT)
        || !has_state(&states, STATE_EDITABLE)
        || !has_state(&states, STATE_SENSITIVE)
        || has_state(&states, STATE_READ_ONLY)
    {
        return None;
    }
    let mut name = accessible
        .get_property::<String>("Name")
        .unwrap_or_default();
    name.push(' ');
    name.push_str(
        &accessible
            .get_property::<String>("Description")
            .unwrap_or_default(),
    );
    if let Ok(attributes) = accessible.call::<_, _, HashMap<String, String>>("GetAttributes", &()) {
        for key in ["placeholder-text", "id", "name"] {
            if let Some(value) = attributes.get(key) {
                name.push(' ');
                name.push_str(value);
            }
        }
    }
    classify_field(&name, role == ROLE_PASSWORD_TEXT)
}

fn field_rect(bus: &Connection, target: &Target) -> FieldRect {
    let extents = proxy(bus, target, COMPONENT).and_then(|component| {
        component.call::<_, _, (i32, i32, i32, i32)>("GetExtents", &(COORD_TYPE_SCREEN,))
    });
    match extents {
        // Sous Wayland, les coordonnées « écran » valent souvent 0 ou -1.
        Ok((x, y, width, height)) if width > 0 && height > 0 && (x > 0 || y > 0) => FieldRect {
            x: f64::from(x),
            y: f64::from(y),
            width: f64::from(width),
            height: f64::from(height),
            physical: true,
        },
        _ => FieldRect::default(),
    }
}

fn pid_of(bus: &Connection, bus_name: &str) -> Option<u32> {
    let dbus = Proxy::new(
        bus,
        "org.freedesktop.DBus",
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
    )
    .ok()?;
    dbus.call("GetConnectionUnixProcessID", &(bus_name,)).ok()
}

/// Nom de l’exécutable (`/proc/<pid>/exe`), à défaut `/proc/<pid>/comm`.
fn program_of(pid: u32) -> String {
    std::fs::read_link(format!("/proc/{pid}/exe"))
        .ok()
        .and_then(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
        })
        .or_else(|| std::fs::read_to_string(format!("/proc/{pid}/comm")).ok())
        .map(|name| name.trim().to_string())
        .unwrap_or_default()
}

/// Nom affiché par l’application (racine de son arbre d’accessibilité).
fn application_name(bus: &Connection, target: &Target) -> String {
    let Ok(accessible) = proxy(bus, target, ACCESSIBLE) else {
        return String::new();
    };
    let Ok((bus_name, path)) =
        accessible.call::<_, _, (String, OwnedObjectPath)>("GetApplication", &())
    else {
        return String::new();
    };
    let root = Target {
        bus: bus.clone(),
        bus_name,
        path: path.as_str().to_string(),
    };
    proxy(bus, &root, ACCESSIBLE)
        .and_then(|app| app.get_property::<String>("Name").map_err(Into::into))
        .unwrap_or_default()
}

/// Annonce au registre AT-SPI que Clave écoute les changements de focus :
/// certaines applications n’émettent rien sans écouteur déclaré.
fn register_focus_listener(bus: &Connection) {
    let Ok(registry) = Proxy::new(
        bus,
        "org.a11y.atspi.Registry",
        "/org/a11y/atspi/registry",
        "org.a11y.atspi.Registry",
    ) else {
        return;
    };
    let event = "object:state-changed:focused";
    let recent: zbus::Result<()> =
        registry.call("RegisterEvent", &(event, Vec::<String>::new(), ""));
    if recent.is_err() {
        let _: zbus::Result<()> = registry.call("RegisterEvent", &(event,));
    }
}

/// Première partie, commune à toutes les versions d’AT-SPI, d’un signal
/// `StateChanged` : nature de l’état et nouvelle valeur.
fn focus_state(message: &zbus::Message) -> Option<bool> {
    let body = message.body();
    let parsed = body
        .deserialize::<(String, i32, i32, OwnedValue, HashMap<String, OwnedValue>)>()
        .map(|(kind, detail, ..)| (kind, detail))
        .or_else(|_| {
            body.deserialize::<(String, i32, i32, OwnedValue, (String, OwnedObjectPath))>()
                .map(|(kind, detail, ..)| (kind, detail))
        });
    let (kind, detail) = parsed.ok()?;
    (kind == "focused").then_some(detail == 1)
}

pub fn watch(
    is_enabled: Box<dyn Fn() -> bool + Send + Sync>,
    on_change: Box<dyn Fn(FocusChange) + Send + Sync>,
) {
    thread::spawn(move || loop {
        if !is_enabled() {
            thread::sleep(Duration::from_secs(1));
            continue;
        }
        // Un redémarrage du bus ne doit pas obliger à relancer Clave.
        let _ = listen(&is_enabled, &on_change);
        on_change(FocusChange::Elsewhere);
        thread::sleep(Duration::from_secs(2));
    });
}

fn listen(is_enabled: &dyn Fn() -> bool, on_change: &dyn Fn(FocusChange)) -> zbus::Result<()> {
    let bus = accessibility_bus()?;
    let rule = MatchRule::builder()
        .msg_type(MessageType::Signal)
        .interface("org.a11y.atspi.Event.Object")?
        .member("StateChanged")?
        .build();
    let messages = MessageIterator::for_match_rule(rule, &bus, Some(64))?;
    register_focus_listener(&bus);
    let mut last: Option<Target> = None;
    for message in messages {
        let message = message?;
        if !is_enabled() {
            break;
        }
        let Some(gained) = focus_state(&message) else {
            continue;
        };
        let header = message.header();
        let (Some(sender), Some(path)) = (header.sender(), header.path()) else {
            continue;
        };
        let target = Target {
            bus: bus.clone(),
            bus_name: sender.to_string(),
            path: path.to_string(),
        };
        if !gained {
            // Un signal de perte retardé ne ferme pas la suggestion suivante.
            if last
                .as_ref()
                .is_some_and(|old| old.bus_name == target.bus_name && old.path == target.path)
            {
                last = None;
                on_change(FocusChange::Elsewhere);
            }
            continue;
        }
        let Some(pid) = pid_of(&bus, &target.bus_name) else {
            on_change(FocusChange::Elsewhere);
            continue;
        };
        if pid == std::process::id() {
            continue;
        }
        let program = program_of(pid);
        let kind = if super::is_ignored_program(&program) {
            None
        } else {
            field_kind(&bus, &target)
        };
        last = kind.map(|_| target.clone());
        on_change(match kind {
            Some(kind) => FocusChange::Field(FocusedField {
                rect: field_rect(&bus, &target),
                title: application_name(&bus, &target),
                program,
                root: pid as isize,
                target,
                kind,
            }),
            None => FocusChange::Elsewhere,
        });
    }
    Ok(())
}

pub fn fill(
    target: &Target,
    kind: FieldKind,
    value: &str,
    current: &dyn Fn() -> bool,
) -> Result<(), String> {
    let bus = &target.bus;
    let editable = proxy(bus, target, EDITABLE_TEXT).map_err(|_| super::CHANGED.to_string())?;
    if field_kind(bus, target) != Some(kind) || !current() {
        return Err(super::CHANGED.to_string());
    }
    let written: bool = editable
        .call("SetTextContents", &(value,))
        .map_err(|_| "Cette application n’accepte pas le remplissage automatique.".to_string())?;
    if written {
        Ok(())
    } else {
        Err("Cette application a refusé le remplissage.".to_string())
    }
}
