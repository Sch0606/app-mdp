//! Remplissage dans les applications de bureau (BETA).
//!
//! Quand un champ e-mail, identifiant ou mot de passe d’une autre application
//! reçoit le focus, Clave affiche une petite fenêtre de suggestions près de ce
//! champ, avec les comptes enregistrés pour cette application. Le champ est
//! repéré grâce à l’accessibilité du système :
//!
//! * Windows : UI Automation et MSAA (windows.rs), ou clic sur une zone
//!   de saisie dessinée par l’application (windows_click.rs) ;
//! * macOS : API d’accessibilité (`macos.rs`), avec la permission
//!   « Accessibilité » de Réglages Système ;
//! * Linux : AT-SPI sur D-Bus (`linux.rs`).
//!
//! Les navigateurs sont ignorés : l’extension Clave s’en charge déjà.
//! Ce fichier rassemble la partie commune ; chaque module système se limite à
//! observer le focus et à remplir le champ.
//!
//! La vue des suggestions est préparée cachée dès l’activation. Tauri
//! gère la fenêtre, sauf sur macOS où un NSPanel non activant accueille
//! temporairement la vue pour préserver le focus de l’autre application.

use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::autofill::{AutofillAccount, AutofillRuntime};
use crate::store::CategoryMap;

#[cfg(any(test, target_os = "macos"))]
mod macos_fields;
#[cfg(target_os = "macos")]
mod macos_panel;
mod matching;
use matching::{accounts_for_app, classify_field, display_name, is_ignored_program};

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod os;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod os;
#[cfg(windows)]
#[path = "windows.rs"]
mod os;
#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
#[path = "unsupported.rs"]
mod os;

/// Vrai sur les systèmes où le remplissage des applications est disponible.
pub const SUPPORTED: bool = os::SUPPORTED;

/// Étiquette de la fenêtre de suggestions.
pub const POPUP_LABEL: &str = "desktop-autofill";
/// Événement envoyé à la fenêtre de suggestions quand elles changent.
pub const SUGGESTION_EVENT: &str = "suggestion-application";

/// Une suggestion expire si elle n’est pas utilisée assez vite.
const SUGGESTION_TTL: Duration = Duration::from_secs(120);

/// Dimensions de la fenêtre de suggestions, en pixels logiques ; elles
/// suivent la mise en page de `DesktopAutofillPopup.jsx`.
const POPUP_WIDTH: f64 = 340.0;
const POPUP_HEADER: f64 = 46.0;
const POPUP_ROW: f64 = 56.0;
const POPUP_MANUAL_ROW: f64 = 92.0;
const POPUP_PADDING: f64 = 12.0;
const POPUP_MAX_ROWS: usize = 4;
const POPUP_GAP: f64 = 6.0;

fn popup_height(rows: usize, manual: bool) -> f64 {
    let row = if manual { POPUP_MANUAL_ROW } else { POPUP_ROW };
    POPUP_HEADER + row * rows.clamp(1, POPUP_MAX_ROWS) as f64 + POPUP_PADDING
}

/// Rectangle à l’écran, dans l’unité du champ visé.
#[derive(Debug, Clone, Copy, PartialEq)]
struct ScreenRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Coin haut gauche de la fenêtre de suggestions : sous le champ, au-dessus
/// s’il n’y a pas la place, sans déborder de la zone de travail de l’écran.
fn popup_origin(
    field: ScreenRect,
    width: f64,
    height: f64,
    gap: f64,
    area: Option<ScreenRect>,
) -> (f64, f64) {
    let mut x = field.x;
    let mut y = field.y + field.height + gap;
    if let Some(area) = area {
        let bottom = area.y + area.height;
        if y + height > bottom && field.y - gap - height >= area.y {
            y = field.y - gap - height;
        }
        x = x.clamp(area.x, (area.x + area.width - width).max(area.x));
        y = y.clamp(area.y, (bottom - height).max(area.y));
    }
    (x, y)
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FieldKind {
    Username,
    Password,
    /// Zone de texte sans type accessible. Le choix de la valeur est obligatoire.
    Unverified,
}

/// La valeur choisie et la nature observée du champ restent distinctes.
/// Un choix manuel ne peut jamais modifier un champ reconnu par le système.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FillValue {
    Username,
    Password,
}

impl FieldKind {
    fn resolve(self, choice: Option<FillValue>) -> Result<FillValue, String> {
        match (self, choice) {
            (Self::Username, None) => Ok(FillValue::Username),
            (Self::Password, None) => Ok(FillValue::Password),
            (Self::Unverified, Some(value)) => Ok(value),
            (Self::Unverified, None) => Err("Choisissez l’identifiant ou le mot de passe.".into()),
            _ => Err(CHANGED.into()),
        }
    }
}

/// Position du champ à l’écran. `physical` : pixels de l’écran (Windows,
/// Linux) ; sinon points logiques (macOS). La taille de la fenêtre de
/// suggestions suit l’échelle de l’écran où elle s’affiche, jamais celle de
/// l’application visée (souvent 100 % pour les applications anciennes).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(crate) struct FieldRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub physical: bool,
}

/// Champ candidat signalé par le module système.
pub(crate) struct FocusedField {
    /// De quoi retrouver le champ pour le remplir.
    pub target: os::Target,
    /// Identifiant de la fenêtre ou de l’application visée.
    pub root: isize,
    /// Nom du programme (exécutable ou application).
    pub program: String,
    /// Titre de la fenêtre ou nom affiché de l’application.
    pub title: String,
    pub kind: FieldKind,
    pub rect: FieldRect,
}

/// Ce que le module système signale à chaque changement de focus.
pub(crate) enum FocusChange {
    /// Un champ e-mail, identifiant ou mot de passe a reçu le focus.
    Field(FocusedField),
    /// Le focus est passé ailleurs : la suggestion n’a plus lieu d’être.
    Elsewhere,
}

/// Ce que la fenêtre de suggestions affiche. Ne contient jamais de mot de passe.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSuggestion {
    pub id: u32,
    pub app: String,
    pub field: FieldKind,
    pub locked: bool,
    pub accounts: Vec<AutofillAccount>,
}

struct Pending<T> {
    target: T,
    root: isize,
    rect: FieldRect,
    suggestion: DesktopSuggestion,
    // Identité locale des accès proposés, jamais envoyée à la vue web.
    versions: Vec<EntryVersion>,
    at: Instant,
    filling: bool,
}

#[derive(Clone, PartialEq, Eq)]
struct EntryVersion {
    site: String,
    created: u64,
    updated: u64,
}

impl From<&crate::store::PasswordEntry> for EntryVersion {
    fn from(entry: &crate::store::PasswordEntry) -> Self {
        Self {
            site: entry.site.clone(),
            created: entry.created_at,
            updated: entry.updated_at,
        }
    }
}

struct Selection<T> {
    target: T,
    field: FieldKind,
    value: FillValue,
    account: AutofillAccount,
    version: EntryVersion,
}

struct LastChoice {
    root: isize,
    account: AutofillAccount,
    at: Instant,
}

/// Une génération par changement de focus. Une lecture lente du coffre,
/// un clic ou une réponse tardive ne s’appliquent qu’à cette génération.
struct Session<T> {
    revision: u32,
    pending: Option<Pending<T>>,
    last_choice: Option<LastChoice>,
}

impl<T> Default for Session<T> {
    fn default() -> Self {
        Self {
            revision: 0,
            pending: None,
            last_choice: None,
        }
    }
}

impl<T: Clone> Session<T> {
    fn invalidate(&mut self) -> u32 {
        self.revision = self.revision.wrapping_add(1);
        self.pending = None;
        self.revision
    }

    fn current(&self, id: u32) -> bool {
        self.pending
            .as_ref()
            .is_some_and(|p| p.suggestion.id == id && p.at.elapsed() < SUGGESTION_TTL)
    }

    fn begin_fill(
        &mut self,
        id: u32,
        category: &str,
        index: usize,
        choice: Option<FillValue>,
    ) -> Result<Selection<T>, String> {
        let pending = self
            .pending
            .as_mut()
            .filter(|p| p.suggestion.id == id)
            .ok_or_else(|| EXPIRED.to_string())?;
        if pending.at.elapsed() >= SUGGESTION_TTL || pending.suggestion.locked || pending.filling {
            return Err(EXPIRED.to_string());
        }
        let (account, version) = pending
            .suggestion
            .accounts
            .iter()
            .zip(&pending.versions)
            .find(|(a, _)| a.category == category && a.index == index)
            .ok_or_else(|| "Ce compte ne figure pas parmi les suggestions.".to_string())?;
        let field = pending.suggestion.field;
        let value = field.resolve(choice)?;
        if value == FillValue::Username && account.username.trim().is_empty() {
            return Err("Ce compte n’a pas d’identifiant.".into());
        }
        pending.filling = true;
        Ok(Selection {
            target: pending.target.clone(),
            field,
            value,
            account: account.clone(),
            version: version.clone(),
        })
    }

    fn finish_fill(&mut self, id: u32, selection: Selection<T>, success: bool) -> bool {
        let Some(pending) = self.pending.as_mut().filter(|p| p.suggestion.id == id) else {
            return false;
        };
        if !success {
            pending.filling = false;
            return false;
        }
        self.last_choice = (selection.value == FillValue::Username).then(|| LastChoice {
            root: pending.root,
            account: selection.account,
            at: Instant::now(),
        });
        self.invalidate();
        true
    }
}

const EXPIRED: &str = "Suggestion expirée. Sélectionnez de nouveau le champ.";
const CHANGED: &str = "Le champ a changé. Sélectionnez-le de nouveau.";

#[derive(Default)]
pub struct DesktopAutofill(Mutex<Session<os::Target>>);

impl DesktopAutofill {
    pub fn suggestion(&self) -> Option<DesktopSuggestion> {
        let session = self.0.lock().ok()?;
        let pending = session.pending.as_ref()?;
        session
            .current(pending.suggestion.id)
            .then(|| pending.suggestion.clone())
    }
}

/// Un changement d’ordre ou d’identité dans le coffre annule la préférence.
fn prefer_last_choice(accounts: &mut [AutofillAccount], choice: &AutofillAccount) {
    if let Some(position) = accounts.iter().position(|account| account == choice) {
        accounts[..=position].rotate_right(1);
    }
}

/// Vrai si Clave attend encore une autorisation du système (macOS :
/// Réglages Système › Confidentialité et sécurité › Accessibilité).
pub fn needs_permission() -> bool {
    os::needs_permission(false)
}

// La réponse à la demande système est asynchrone. Ne mémoriser que la demande,
// jamais l’autorisation, qui peut être accordée ou révoquée à tout moment.
fn request_once(requested: &OnceLock<()>, check: impl Fn(bool) -> bool) {
    if check(false) && requested.set(()).is_ok() {
        check(true);
    }
}

pub fn request_permission_on_activation() {
    static REQUESTED: OnceLock<()> = OnceLock::new();
    request_once(&REQUESTED, os::needs_permission);
}

/// N’installe l’observateur qu’à la première activation, y compris si le
/// réglage a été restauré au démarrage.
pub fn start(app: AppHandle) {
    static STARTED: OnceLock<()> = OnceLock::new();
    if !app.state::<AutofillRuntime>().desktop_enabled() || STARTED.set(()).is_err() {
        return;
    }
    prepare_popup(&app);
    let timer = app.clone();
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(1));
        let state = timer.state::<DesktopAutofill>();
        let Ok(mut session) = state.0.lock() else {
            return;
        };
        if session
            .last_choice
            .as_ref()
            .is_some_and(|c| c.at.elapsed() >= SUGGESTION_TTL)
        {
            session.last_choice = None;
        }
        if session
            .pending
            .as_ref()
            .is_some_and(|p| p.at.elapsed() >= SUGGESTION_TTL)
        {
            session.invalidate();
            drop(session);
            sync_popup(&timer);
        }
    });
    let watched = app.clone();
    os::watch(
        #[cfg(target_os = "macos")]
        app.clone(),
        Box::new(move || watched.state::<AutofillRuntime>().desktop_enabled()),
        Box::new(move |change| on_focus(&app, change)),
    );
}

fn on_focus(app: &AppHandle, change: FocusChange) {
    let state = app.state::<DesktopAutofill>();
    let revision = {
        let Ok(mut session) = state.0.lock() else {
            return;
        };
        let visible = session.pending.is_some();
        let revision = session.invalidate();
        drop(session);
        if visible {
            sync_popup(app);
        }
        revision
    };
    let FocusChange::Field(field) = change else {
        return;
    };
    let runtime = app.state::<AutofillRuntime>();
    if !runtime.desktop_enabled() || is_ignored_program(&field.program) {
        return;
    }
    let loaded = match runtime.store().lock() {
        Ok(store) => store.load_for_autofill(),
        Err(_) => return,
    };
    let login = matching::login_context(&field.program, &field.title);
    let (locked, categories) = match loaded {
        Ok(categories) => (false, categories),
        Err(crate::store::StoreError::Locked) if field.kind != FieldKind::Unverified || login => {
            (true, CategoryMap::new())
        }
        Err(_) => return,
    };
    let categories = crate::vault_view::Scoped(categories);
    let mut accounts = accounts_for_app(&categories, &field.program, &field.title, field.kind);
    if !locked && accounts.is_empty() && !login {
        return;
    }
    if app.get_webview_window(POPUP_LABEL).is_none()
        && (!runtime.desktop_enabled() || prepare_popup(app).is_none())
    {
        return;
    }

    let Ok(mut session) = state.0.lock() else {
        return;
    };
    if session.revision != revision || !runtime.desktop_enabled() {
        return;
    }
    if matches!(field.kind, FieldKind::Password | FieldKind::Unverified) {
        if let Some(choice) = &session.last_choice {
            if choice.root == field.root && choice.at.elapsed() < SUGGESTION_TTL {
                prefer_last_choice(&mut accounts, &choice.account);
            }
        }
    }
    let versions = accounts
        .iter()
        .map(|account| EntryVersion::from(&categories[&account.category][account.index]))
        .collect();
    drop(categories);
    session.pending = Some(Pending {
        target: field.target,
        root: field.root,
        rect: field.rect,
        suggestion: DesktopSuggestion {
            id: revision,
            app: display_name(&field.program, &field.title),
            field: field.kind,
            locked,
            accounts,
        },
        versions,
        at: Instant::now(),
        filling: false,
    });
    drop(session);
    sync_popup(app);
}

/// Sérialise l’affichage sur le fil de la fenêtre. Une tâche déjà en file
/// relit l’état courant, y compris si le coffre vient de se verrouiller.
fn sync_popup(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window(POPUP_LABEL) else {
            #[cfg(target_os = "macos")]
            macos_panel::hide();
            return;
        };
        let state = handle.state::<DesktopAutofill>();
        let current = state.0.lock().ok().and_then(|session| {
            let pending = session.pending.as_ref()?;
            Some((pending.suggestion.clone(), pending.rect))
        });
        if let Some((suggestion, rect)) = current {
            let manual = suggestion.field == FieldKind::Unverified
                && !suggestion.locked
                && !suggestion.accounts.is_empty();
            let height = popup_height(suggestion.accounts.len(), manual);
            let _ = window.emit_to(POPUP_LABEL, SUGGESTION_EVENT, suggestion);
            #[cfg(target_os = "macos")]
            macos_panel::show(&window, rect, height);
            #[cfg(not(target_os = "macos"))]
            place_popup(&window, &rect, height);
        } else {
            #[cfg(target_os = "macos")]
            macos_panel::hide();
            #[cfg(not(target_os = "macos"))]
            let _ = window.hide();
            let _ = window.emit_to(POPUP_LABEL, SUGGESTION_EVENT, None::<DesktopSuggestion>);
        }
    });
}

/// Fenêtre de suggestions, préparée cachée dès que l’option est active, pour
/// s’afficher sans délai. Elle ne prend jamais le focus : l’application visée
/// garde son champ actif.
pub fn prepare_popup(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(window) = app.get_webview_window(POPUP_LABEL) {
        return Some(window);
    }
    let builder = WebviewWindowBuilder::new(
        app,
        POPUP_LABEL,
        WebviewUrl::App("index.html?fenetre=remplissage".into()),
    )
    .title("Clave — suggestions")
    .decorations(false)
    .resizable(false)
    .minimizable(false)
    .maximizable(false)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    .focusable(false)
    .shadow(true)
    .inner_size(POPUP_WIDTH, popup_height(1, false));
    #[cfg(target_os = "macos")]
    let builder = builder.accept_first_mouse(true);
    // Sous Windows, une vue web créée cachée reste dessinée (rectangle blanc)
    // tant qu’elle n’a jamais été affichée. Elle naît donc dans le coin
    // inférieur droit de l’écran principal (tao refuse une position hors
    // écran), d’où elle déborde ; puis un affichage hors écran, aussitôt
    // masqué, remet son état d’affichage en ordre sans rien montrer.
    #[cfg(target_os = "windows")]
    let builder = match screen_corner(app) {
        Some((x, y)) => builder.position(x, y),
        None => builder,
    };
    let window = builder
        .build()
        .map_err(|error| eprintln!("Fenêtre de suggestions indisponible : {error}"))
        .ok()?;
    #[cfg(target_os = "windows")]
    {
        let _ = window.set_position(tauri::PhysicalPosition::new(-32_000, -32_000));
        let _ = window.show();
        let _ = window.hide();
    }
    // Fenêtre créée après le démarrage (option activée plus tard) : même
    // protection contre les captures d’écran que les autres fenêtres.
    if let Some(protection) = app.try_state::<crate::screen_protection::ScreenProtectionRuntime>() {
        let status = protection.status();
        let _ = window.set_content_protected(status.supported && status.enabled);
    }
    Some(window)
}

/// Dernier pixel de l’écran principal, en points.
#[cfg(target_os = "windows")]
fn screen_corner(app: &AppHandle) -> Option<(f64, f64)> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let (position, size) = (monitor.position(), monitor.size());
    let scale = monitor.scale_factor();
    Some((
        (f64::from(position.x) + f64::from(size.width) - 1.0) / scale,
        (f64::from(position.y) + f64::from(size.height) - 1.0) / scale,
    ))
}

/// Ferme la fenêtre de suggestions quand l’option est désactivée.
pub fn close_popup(app: &AppHandle) {
    reset(app);
    if let Some(window) = app.get_webview_window(POPUP_LABEL) {
        let _ = window.destroy();
    }
}

/// Place la fenêtre sous le champ, dans l’écran qui le contient, puis
/// l’affiche sans l’activer. Sans position connue (certaines sessions
/// Wayland), elle s’affiche au centre de l’écran.
#[cfg(not(target_os = "macos"))]
fn place_popup(window: &WebviewWindow, rect: &FieldRect, height: f64) {
    use tauri::{LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize};

    if rect.width <= 0.0 || rect.height <= 0.0 {
        let _ = window.set_size(LogicalSize::new(POPUP_WIDTH, height));
        let _ = window.center();
        let _ = window.show();
        return;
    }
    let monitor = window
        .monitor_from_point(rect.x + rect.width / 2.0, rect.y + rect.height / 2.0)
        .ok()
        .flatten();
    let scale = monitor
        .as_ref()
        .map_or(1.0, |monitor| monitor.scale_factor());
    // Zone de travail (sans barre des tâches), dans l’unité du champ.
    let unit = if rect.physical { 1.0 } else { scale };
    let area = monitor.as_ref().map(|monitor| {
        let work = monitor.work_area();
        ScreenRect {
            x: f64::from(work.position.x) / unit,
            y: f64::from(work.position.y) / unit,
            width: f64::from(work.size.width) / unit,
            height: f64::from(work.size.height) / unit,
        }
    });
    let field = ScreenRect {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
    };
    // Position d’abord : en passant sur un écran d’une autre échelle, le
    // système redimensionne la fenêtre ; la taille vient donc ensuite.
    if rect.physical {
        let (width, height, gap) = (POPUP_WIDTH * scale, height * scale, POPUP_GAP * scale);
        let (x, y) = popup_origin(field, width, height, gap, area);
        let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
        let _ = window.set_size(PhysicalSize::new(
            width.round() as u32,
            height.round() as u32,
        ));
    } else {
        let (x, y) = popup_origin(field, POPUP_WIDTH, height, POPUP_GAP, area);
        let _ = window.set_position(LogicalPosition::new(x, y));
        let _ = window.set_size(LogicalSize::new(POPUP_WIDTH, height));
    }
    let _ = window.show();
}

/// À la fermeture du coffre, oublier aussi le compte choisi à l’étape précédente.
pub fn reset(app: &AppHandle) {
    let state = app.state::<DesktopAutofill>();
    if let Ok(mut session) = state.0.lock() {
        session.invalidate();
        session.last_choice = None;
    }
    sync_popup(app);
}

pub fn dismiss(app: &AppHandle, id: u32) -> bool {
    let state = app.state::<DesktopAutofill>();
    let Ok(mut session) = state.0.lock() else {
        return false;
    };
    if session.revision != id || session.pending.is_none() {
        return false;
    }
    session.invalidate();
    drop(session);
    sync_popup(app);
    true
}

fn selected_value<'a>(
    categories: &'a CategoryMap,
    account: &AutofillAccount,
    version: &EntryVersion,
    value: FillValue,
) -> Result<&'a str, String> {
    let entry = categories
        .get(&account.category)
        .and_then(|entries| entries.get(account.index))
        .filter(|entry| {
            entry.plateforme == account.label
                && entry.email == account.username
                && &EntryVersion::from(*entry) == version
                && !entry.mdp.is_empty()
        })
        .ok_or_else(|| "Ce compte a changé. Sélectionnez de nouveau le champ.".to_string())?;
    match value {
        FillValue::Username if entry.email.trim().is_empty() => {
            Err("Ce compte n’a pas d’identifiant.".to_string())
        }
        FillValue::Username => Ok(&entry.email),
        FillValue::Password => Ok(&entry.mdp),
    }
}

/// Réserve le clic une seule fois. Ni le verrou du coffre ni celui de la
/// session ne sont conservés pendant les appels d’accessibilité.
pub fn fill(
    app: &AppHandle,
    id: u32,
    category: &str,
    index: usize,
    choice: Option<FillValue>,
) -> Result<(), String> {
    let state = app.state::<DesktopAutofill>();
    let runtime = app.state::<AutofillRuntime>();
    if !runtime.desktop_enabled() {
        return Err(EXPIRED.to_string());
    }
    let selection = state
        .0
        .lock()
        .map_err(|_| EXPIRED.to_string())?
        .begin_fill(id, category, index, choice)?;
    let result = (|| {
        let categories = runtime
            .store()
            .lock()
            .map_err(|_| "Coffre indisponible.".to_string())?
            .load_for_autofill()
            .map_err(|_| "Déverrouillez Clave pour remplir ce champ.".to_string())?;
        // Un fournisseur d’accessibilité lent ne doit pas retenir toute
        // la copie déchiffrée du coffre.
        let categories = crate::vault_view::Scoped(categories);
        let value = zeroize::Zeroizing::new(
            selected_value(
                &categories,
                &selection.account,
                &selection.version,
                selection.value,
            )?
            .to_owned(),
        );
        drop(categories);
        let current =
            || runtime.desktop_enabled() && state.0.lock().is_ok_and(|session| session.current(id));
        if !current() {
            return Err(EXPIRED.to_string());
        }
        os::fill(&selection.target, selection.field, &value, &current)
    })();

    let hide = state
        .0
        .lock()
        .map_err(|_| EXPIRED.to_string())?
        .finish_fill(id, selection, result.is_ok());
    if hide {
        sync_popup(app);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::PasswordEntry;

    #[test]
    fn accessibility_checks_never_prompt_when_granted_or_repeat_pending_requests() {
        use std::cell::Cell;
        let requested = OnceLock::new();
        let missing = Cell::new(false);
        let prompts = Cell::new(0);
        let check = |prompt| {
            if prompt {
                prompts.set(prompts.get() + 1);
            }
            missing.get()
        };
        request_once(&requested, check);
        assert_eq!(prompts.get(), 0);
        missing.set(true);
        request_once(&requested, check);
        request_once(&requested, check);
        assert_eq!(prompts.get(), 1);
        missing.set(false);
        request_once(&requested, check);
        assert_eq!(prompts.get(), 1);
    }

    fn entry(plateforme: &str, site: &str, email: &str, mdp: &str) -> PasswordEntry {
        PasswordEntry {
            plateforme: plateforme.to_string(),
            site: site.to_string(),
            email: email.to_string(),
            mdp: mdp.to_string(),
            ..Default::default()
        }
    }

    fn vault() -> CategoryMap {
        let mut categories = CategoryMap::new();
        categories.insert(
            "Jeux".to_string(),
            vec![
                entry("Steam", "https://store.steampowered.com", "joueur", "a"),
                entry("Epic Games", "", "epic@exemple.fr", "b"),
                entry("Discord", "https://discord.com", "moi@exemple.fr", "c"),
                entry("Discord sans mot de passe", "https://discord.com", "x", ""),
            ],
        );
        categories
    }

    fn labels(accounts: &[AutofillAccount]) -> Vec<&str> {
        accounts
            .iter()
            .map(|account| account.label.as_str())
            .collect()
    }

    #[test]
    fn classifies_password_and_username_fields() {
        assert_eq!(classify_field("", true), Some(FieldKind::Password));
        assert_eq!(classify_field("Mot de passe", false), None);
        assert_eq!(
            classify_field("Adresse e-mail", false),
            Some(FieldKind::Username)
        );
        assert_eq!(
            classify_field("Nom d’utilisateur", false),
            Some(FieldKind::Username)
        );
        assert_eq!(classify_field("Rechercher", false), None);
        assert_eq!(classify_field("", false), None);
    }

    #[test]
    fn never_puts_passwords_in_visible_or_unrelated_fields() {
        for label in [
            "Password",
            "Login password",
            "Rechercher un utilisateur",
            "Search by email",
            "Mailing list",
        ] {
            assert_eq!(classify_field(label, false), None, "{label}");
        }
        for label in [
            "PIN",
            "OTP",
            "Code de vérification",
            "One-time code",
            "NewPassword",
            "Confirmer le mot de passe",
        ] {
            assert_eq!(classify_field(label, true), None, "{label}");
        }
        assert_eq!(
            classify_field("CurrentPassword", true),
            Some(FieldKind::Password)
        );
        assert_eq!(
            classify_field("UserNameInput", false),
            Some(FieldKind::Username)
        );
    }

    #[test]
    fn partial_names_and_arbitrary_window_titles_do_not_match() {
        for (program, title) in [
            ("notepad", "Steam"),
            ("SteamTools", "Steam"),
            ("FakeDiscord", "Connexion"),
            ("javaw", "Steampunk"),
            ("chrome.exe", "Discord"),
            ("", "Steam"),
        ] {
            assert!(
                accounts_for_app(&vault(), program, title, FieldKind::Password).is_empty(),
                "{program}"
            );
        }
        let accounts = accounts_for_app(&vault(), "Discord.exe", "Connexion", FieldKind::Password);
        assert_eq!(labels(&accounts), vec!["Discord"]);
    }

    #[test]
    fn drawn_fields_offer_matching_accounts_including_password_only_entries() {
        let mut categories = vault();
        let entries = categories.get_mut("Jeux").unwrap();
        entries.push(entry("Epic Game Launcher", "", "  ", "autre"));
        entries.push(entry(
            "Personnel",
            "https://accounts.epicgames.com",
            "perso",
            "autre",
        ));
        entries.push(entry("Epic Games - Pro", "", "pro", "autre"));
        entries.push(entry("Epicure", "", "test", "autre"));
        for program in ["EpicGamesLauncher.exe", "EpicWebHelper", "EpicGameLauncher"] {
            let accounts = accounts_for_app(&categories, program, "", FieldKind::Unverified);
            assert_eq!(
                labels(&accounts),
                vec![
                    "Epic Games",
                    "Epic Game Launcher",
                    "Personnel",
                    "Epic Games - Pro"
                ]
            );
            assert_eq!(display_name(program, ""), "Epic Games");
            let account = &accounts[1];
            let version = EntryVersion::from(&categories[&account.category][account.index]);
            assert!(selected_value(&categories, account, &version, FillValue::Username).is_err());
            assert_eq!(
                selected_value(&categories, account, &version, FillValue::Password).unwrap(),
                "autre"
            );
        }
        for program in ["notepad", "chrome", "electron", "EpicGamesTools"] {
            assert!(
                accounts_for_app(&categories, program, "Epic Games", FieldKind::Unverified)
                    .is_empty()
            );
        }
    }

    #[test]
    fn launcher_and_helper_names_recognize_whole_words_only() {
        let mut categories = vault();
        let entries = categories.get_mut("Jeux").unwrap();
        entries.push(entry("Riot Games", "", "riot", "autre"));
        entries.push(entry("Studio Plus - Pro", "", "studio", "autre"));
        entries.push(entry("Studio Plusieurs", "", "faux", "autre"));
        for (program, expected) in [
            ("RiotClientServices", "Riot Games"),
            ("StudioPlusDesktop", "Studio Plus - Pro"),
            ("SteamWebHelper", "Steam"),
        ] {
            let accounts = accounts_for_app(&categories, program, "", FieldKind::Unverified);
            assert_eq!(labels(&accounts), vec![expected]);
        }
        assert!(matching::login_context("EpicGamesLauncher.exe", ""));
        assert!(matching::login_context("Autre", "Connexion au service"));
        assert!(!matching::login_context("Notepad", "Reconnexion.txt"));
    }

    #[test]
    fn username_suggestions_exclude_missing_values_and_prefer_favorites() {
        let mut categories = vault();
        let entries = categories.get_mut("Jeux").unwrap();
        entries.push(entry("Compte local", "https://discord.com", "  ", "autre"));
        entries.push(PasswordEntry {
            favorite: true,
            ..entry("Studio", "https://discord.com", "studio", "test")
        });
        let usernames = accounts_for_app(&categories, "Discord", "", FieldKind::Username);
        assert_eq!(labels(&usernames), vec!["Studio", "Discord"]);
        let passwords = accounts_for_app(&categories, "Discord", "", FieldKind::Password);
        assert_eq!(
            labels(&passwords),
            vec!["Studio", "Discord", "Compte local"]
        );
    }

    fn session_for(id: u32) -> Session<()> {
        let categories = vault();
        Session {
            revision: id,
            last_choice: None,
            pending: Some(Pending {
                target: (),
                root: 42,
                rect: FieldRect::default(),
                suggestion: DesktopSuggestion {
                    id,
                    app: "Discord".into(),
                    field: FieldKind::Username,
                    locked: false,
                    accounts: accounts_for_app(&categories, "Discord", "", FieldKind::Username),
                },
                versions: vec![EntryVersion::from(&categories["Jeux"][2])],
                at: Instant::now(),
                filling: false,
            }),
        }
    }

    #[test]
    fn drawn_field_requires_a_fresh_choice_for_each_step() {
        let categories = vault();
        let step = |id| {
            let mut session = session_for(id);
            let pending = session.pending.as_mut().unwrap();
            pending.suggestion.field = FieldKind::Unverified;
            pending.suggestion.app = "Epic Games".into();
            pending.suggestion.accounts =
                accounts_for_app(&categories, "EpicGamesLauncher", "", FieldKind::Unverified);
            pending.versions = vec![EntryVersion::from(&categories["Jeux"][1])];
            session
        };
        let mut session = step(1);
        assert!(session.begin_fill(1, "Jeux", 1, None).is_err());
        let first = session
            .begin_fill(1, "Jeux", 1, Some(FillValue::Username))
            .unwrap();
        assert_eq!(
            selected_value(&categories, &first.account, &first.version, first.value).unwrap(),
            "epic@exemple.fr"
        );
        assert!(session
            .begin_fill(1, "Jeux", 1, Some(FillValue::Password))
            .is_err());

        assert!(session.finish_fill(1, first, true));
        assert!(session.last_choice.is_some());
        let mut second = step(2);
        second.last_choice = session.last_choice;
        assert!(second
            .begin_fill(1, "Jeux", 1, Some(FillValue::Password))
            .is_err());
        assert!(second.begin_fill(2, "Jeux", 1, None).is_err());
        let password = second
            .begin_fill(2, "Jeux", 1, Some(FillValue::Password))
            .unwrap();
        assert_eq!(password.field, FieldKind::Unverified);
        assert_eq!(
            selected_value(
                &categories,
                &password.account,
                &password.version,
                password.value
            )
            .unwrap(),
            "b"
        );
        assert!(second.finish_fill(2, password, true));
        assert!(second.last_choice.is_none());
    }

    #[test]
    fn recognized_fields_cannot_be_overridden_by_the_popup() {
        assert_eq!(
            FieldKind::Password.resolve(None).unwrap(),
            FillValue::Password
        );
        for kind in [FieldKind::Username, FieldKind::Password] {
            for choice in [FillValue::Username, FillValue::Password] {
                assert!(kind.resolve(Some(choice)).is_err());
            }
        }
        let mut session = session_for(1);
        assert!(session
            .begin_fill(1, "Jeux", 2, Some(FillValue::Password))
            .is_err());
        assert!(session.begin_fill(1, "Jeux", 2, None).is_ok());
    }

    #[test]
    fn selection_is_bound_to_the_field_and_consumed_only_once() {
        let mut session = session_for(8);
        assert!(session.begin_fill(7, "Jeux", 2, None).is_err());
        assert!(session.begin_fill(8, "Jeux", 0, None).is_err());
        let selection = session.begin_fill(8, "Jeux", 2, None).unwrap();
        assert!(session.begin_fill(8, "Jeux", 2, None).is_err());
        assert!(!session.finish_fill(8, selection, false));
        let retry = session.begin_fill(8, "Jeux", 2, None).unwrap();
        let account = retry.account.clone();
        assert!(session.finish_fill(8, retry, true));
        assert!(session.begin_fill(8, "Jeux", 2, None).is_err());
        assert_eq!(session.last_choice.unwrap().account, account);
    }

    #[test]
    fn old_or_expired_selections_cannot_hide_a_new_suggestion() {
        let mut previous = session_for(1);
        let selection = previous.begin_fill(1, "Jeux", 2, None).unwrap();
        previous.invalidate();
        assert!(!previous.current(1));
        let mut next = session_for(2);
        assert!(!next.finish_fill(1, selection, true));
        assert!(next.current(2));
        next.pending.as_mut().unwrap().at -= SUGGESTION_TTL;
        assert!(!next.current(2));
        assert!(next.begin_fill(2, "Jeux", 2, None).is_err());
    }

    #[test]
    fn rechecks_identity_and_version_before_reading_the_chosen_value() {
        let mut categories = vault();
        let Selection {
            value,
            account,
            version,
            ..
        } = session_for(1).begin_fill(1, "Jeux", 2, None).unwrap();
        assert_eq!(
            selected_value(&categories, &account, &version, value).unwrap(),
            "moi@exemple.fr"
        );
        categories.get_mut("Jeux").unwrap().swap(0, 2);
        assert!(selected_value(&categories, &account, &version, FillValue::Password).is_err());
        categories.get_mut("Jeux").unwrap().swap(0, 2);
        categories.get_mut("Jeux").unwrap()[2].site = "https://elsewhere.test".into();
        assert!(selected_value(&categories, &account, &version, FillValue::Password).is_err());
    }

    #[test]
    fn matches_accounts_by_program_name() {
        let accounts = accounts_for_app(&vault(), "Discord", "Discord", FieldKind::Password);
        assert_eq!(labels(&accounts), vec!["Discord"]);
        let accounts = accounts_for_app(&vault(), "EpicGamesLauncher", "", FieldKind::Password);
        assert_eq!(labels(&accounts), vec!["Epic Games"]);
    }

    #[test]
    fn matches_accounts_by_window_title_and_site_name() {
        let accounts =
            accounts_for_app(&vault(), "javaw", "Connexion à Steam", FieldKind::Password);
        assert_eq!(labels(&accounts), vec!["Steam"]);
        let accounts = accounts_for_app(&vault(), "steamwebhelper", "", FieldKind::Password);
        assert_eq!(labels(&accounts), vec!["Steam"]);
    }

    #[test]
    fn unrelated_or_generic_programs_get_no_suggestion() {
        assert!(accounts_for_app(
            &vault(),
            "notepad",
            "Sans titre - Bloc-notes",
            FieldKind::Password
        )
        .is_empty());
        assert!(
            accounts_for_app(&vault(), "ApplicationFrameHost", "", FieldKind::Password).is_empty()
        );
        assert!(accounts_for_app(&vault(), "python3", "", FieldKind::Password).is_empty());
    }

    #[test]
    fn browsers_system_prompts_and_clave_are_never_filled() {
        for program in [
            "chrome",
            "MSEdge",
            "Clave",
            "Safari",
            "Google Chrome",
            "firefox-esr",
            "SecurityAgent",
            "loginwindow",
            "gcr-prompter",
            "polkit-kde-authentication-agent-1",
        ] {
            assert!(is_ignored_program(program), "{program}");
        }
        assert!(!is_ignored_program("Discord"));
    }

    #[test]
    fn suggestion_never_serializes_a_password() {
        let suggestion = DesktopSuggestion {
            id: 1,
            app: "Discord".to_string(),
            field: FieldKind::Password,
            locked: false,
            accounts: accounts_for_app(&vault(), "Discord", "", FieldKind::Password),
        };
        let json = serde_json::to_string(&suggestion).unwrap();
        assert!(!json.contains("\"c\""));
        assert!(!json.to_lowercase().contains("mdp"));
    }

    #[test]
    fn the_account_chosen_for_the_username_comes_first_for_the_password() {
        let mut accounts = vec![
            AutofillAccount {
                category: "A".into(),
                index: 0,
                label: "Un".into(),
                username: "u".into(),
            },
            AutofillAccount {
                category: "A".into(),
                index: 1,
                label: "Deux".into(),
                username: "d".into(),
            },
            AutofillAccount {
                category: "A".into(),
                index: 2,
                label: "Trois".into(),
                username: "t".into(),
            },
        ];
        let choice = accounts[2].clone();
        prefer_last_choice(&mut accounts, &choice);
        assert_eq!(labels(&accounts), vec!["Trois", "Un", "Deux"]);
    }

    #[test]
    fn display_name_identifies_the_actual_program() {
        assert_eq!(display_name("discord", "Discord"), "Discord");
        assert_eq!(display_name("discord", ""), "Discord");
        assert_eq!(display_name("notepad", "Discord"), "Notepad");
    }

    #[test]
    fn popup_height_is_capped() {
        assert_eq!(popup_height(1, false), 114.0);
        assert_eq!(popup_height(0, false), 114.0);
        assert_eq!(popup_height(1, true), 150.0);
        assert_eq!(popup_height(9, false), popup_height(4, false));
        assert_eq!(popup_height(9, true), popup_height(4, true));
    }

    fn rect(x: f64, y: f64, width: f64, height: f64) -> ScreenRect {
        ScreenRect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn popup_opens_below_the_field() {
        let area = Some(rect(0.0, 0.0, 2560.0, 1392.0));
        let field = rect(294.0, 361.0, 356.0, 21.0);
        assert_eq!(
            popup_origin(field, 525.0, 179.0, 10.0, area),
            (294.0, 392.0)
        );
    }

    #[test]
    fn popup_opens_above_a_field_at_the_bottom_of_the_screen() {
        let area = Some(rect(0.0, 0.0, 1920.0, 1040.0));
        let field = rect(100.0, 1000.0, 200.0, 30.0);
        assert_eq!(popup_origin(field, 300.0, 200.0, 6.0, area), (100.0, 794.0));
    }

    #[test]
    fn popup_stays_inside_the_work_area() {
        let area = Some(rect(1920.0, 0.0, 1920.0, 1040.0));
        // Champ collé au bord droit du second écran : la fenêtre recule.
        let field = rect(3800.0, 20.0, 40.0, 20.0);
        assert_eq!(popup_origin(field, 300.0, 100.0, 6.0, area), (3540.0, 46.0));
        // Écran trop petit : coin haut gauche de la zone de travail.
        let tiny = Some(rect(0.0, 0.0, 200.0, 80.0));
        assert_eq!(
            popup_origin(rect(50.0, 30.0, 10.0, 10.0), 300.0, 100.0, 6.0, tiny),
            (0.0, 0.0)
        );
    }

    #[test]
    fn popup_without_known_screen_follows_the_field() {
        let field = rect(10.0, 20.0, 100.0, 30.0);
        assert_eq!(popup_origin(field, 300.0, 100.0, 6.0, None), (10.0, 56.0));
    }
}
