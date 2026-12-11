//! Remplissage dans les applications de bureau (BETA).
//!
//! Quand un champ e-mail, identifiant ou mot de passe d’une autre application
//! reçoit le focus, Clave affiche une petite fenêtre de suggestions près de ce
//! champ, avec les comptes enregistrés pour cette application. Le champ est
//! repéré grâce à l’accessibilité du système :
//!
//! * Windows : MSAA (`windows.rs`), valeur tapée au clavier ;
//! * macOS : API d’accessibilité (`macos.rs`), avec la permission
//!   « Accessibilité » de Réglages Système ;
//! * Linux : AT-SPI sur D-Bus (`linux.rs`).
//!
//! Les navigateurs sont ignorés : l’extension Clave s’en charge déjà.
//! Ce fichier rassemble la partie commune ; chaque module système se limite à
//! observer le focus et à remplir le champ.
//!
//! La fenêtre de suggestions est préparée (cachée) dès que l’option est
//! active, puis placée, affichée et masquée uniquement par les API de Tauri :
//! piloter la fenêtre directement par le système désynchronisait son état et
//! elle pouvait ne plus s’afficher ou ne plus se masquer.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::autofill::{compact_name, normalized_host, site_key, AutofillAccount, AutofillRuntime};
use crate::store::CategoryMap;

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
const POPUP_WIDTH: f64 = 300.0;
const POPUP_HEADER: f64 = 44.0;
const POPUP_ROW: f64 = 48.0;
const POPUP_PADDING: f64 = 10.0;
const POPUP_MAX_ROWS: usize = 4;
const POPUP_GAP: f64 = 6.0;

fn popup_height(rows: usize) -> f64 {
    POPUP_HEADER + POPUP_ROW * rows.min(POPUP_MAX_ROWS) as f64 + POPUP_PADDING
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
}

/// Position du champ à l’écran. `physical` : pixels de l’écran (Windows,
/// Linux) ; sinon points logiques (macOS). La taille de la fenêtre de
/// suggestions suit l’échelle de l’écran où elle s’affiche, jamais celle de
/// l’application visée (souvent 100 % pour les applications anciennes).
#[derive(Debug, Clone, Copy, Default)]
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
    pub app: String,
    pub field: FieldKind,
    pub locked: bool,
    pub accounts: Vec<AutofillAccount>,
}

#[derive(Clone)]
struct Pending {
    target: os::Target,
    root: isize,
    suggestion: DesktopSuggestion,
    at: Instant,
}

/// État partagé entre l’observateur de focus et les commandes Tauri.
#[derive(Default)]
pub struct DesktopAutofill {
    pending: Mutex<Option<Pending>>,
    /// Dernier compte choisi dans une fenêtre : proposé en premier pour le
    /// champ suivant (identifiant puis mot de passe).
    last_choice: Mutex<Option<(isize, String, usize)>>,
}

impl DesktopAutofill {
    pub fn suggestion(&self) -> Option<DesktopSuggestion> {
        self.pending
            .lock()
            .ok()?
            .as_ref()
            .map(|pending| pending.suggestion.clone())
    }

    pub fn clear(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            *pending = None;
        }
    }
}

/// Programmes dont les champs sont déjà gérés par l’extension, qui ne
/// désignent pas une application précise ou qui demandent le mot de passe du
/// système (jamais rempli par Clave).
const IGNORED_PROGRAMS: &[&str] = &[
    // Navigateurs
    "chrome",
    "msedge",
    "firefox",
    "brave",
    "opera",
    "opera_gx",
    "vivaldi",
    "arc",
    "iexplore",
    "librewolf",
    "waterfox",
    "chromium",
    "thorium",
    "safari",
    "google chrome",
    "microsoft edge",
    "brave browser",
    "orion",
    "zen",
    "zen browser",
    "firefox developer edition",
    "google-chrome",
    "chromium-browser",
    "brave-browser",
    "epiphany",
    "falkon",
    "konqueror",
    "firefox-esr",
    "floorp",
    // Clave
    "clave",
    // Interface et invites d’authentification du système
    "explorer",
    "searchhost",
    "startmenuexperiencehost",
    "shellexperiencehost",
    "lockapp",
    "credentialuibroker",
    "consent",
    "logonui",
    "loginwindow",
    "systemuiserver",
    "securityagent",
    "coreautha",
    "universalaccessauthwarn",
    "gnome-shell",
    "plasmashell",
    "gcr-prompter",
    "pinentry",
    "pinentry-gnome3",
    "pinentry-qt",
    "polkit-gnome-authentication-agent-1",
    "polkit-kde-authentication-agent-1",
    "ksecretd",
    "kwalletd5",
    "kwalletd6",
];

/// Noms de programme trop génériques pour retrouver un compte : seul le titre
/// de la fenêtre compte alors.
const GENERIC_PROGRAMS: &[&str] = &[
    "applicationframehost",
    "java",
    "javaw",
    "python",
    "pythonw",
    "python3",
    "electron",
    "dotnet",
    "msedgewebview2",
    "rundll32",
    "dllhost",
    "launcher",
    "app",
    "client",
    "setup",
    "node",
    "bwrap",
    "wine",
    "wine64preloader",
    "mono",
    "gjs",
    "flatpakspawn",
];

pub fn is_ignored_program(program: &str) -> bool {
    IGNORED_PROGRAMS.contains(&program.trim().to_lowercase().as_str())
}

const USERNAME_HINTS: &[&str] = &[
    "mail",
    "courriel",
    "identifiant",
    "utilisateur",
    "user",
    "login",
    "pseudo",
    "compte",
    "account",
    "sign in",
    "connexion",
];

/// Nature du champ qui reçoit le focus, d’après son nom accessible et son
/// état « protégé » (champ masqué).
pub fn classify_field(name: &str, protected: bool) -> Option<FieldKind> {
    if protected {
        return Some(FieldKind::Password);
    }
    let name = name.to_lowercase();
    if name.contains("mot de passe") || name.contains("password") {
        return Some(FieldKind::Password);
    }
    USERNAME_HINTS
        .iter()
        .any(|hint| name.contains(hint))
        .then_some(FieldKind::Username)
}

/// Nom d’application affiché dans les suggestions.
pub fn display_name(program: &str, title: &str) -> String {
    let title = title.trim();
    if !title.is_empty() && title.chars().count() <= 40 {
        return title.to_string();
    }
    let mut chars = program.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => "cette application".to_string(),
    }
}

/// Clés comparables d’une entrée du coffre : son nom et le nom de son site.
fn entry_keys(plateforme: &str, site: &str) -> Vec<String> {
    let mut keys = vec![compact_name(plateforme)];
    if let Ok(host) = normalized_host(site) {
        let domain = site_key(&host).unwrap_or(host);
        keys.push(compact_name(domain.split('.').next().unwrap_or_default()));
    }
    keys.retain(|key| key.len() >= 4);
    keys.dedup();
    keys
}

/// Comptes du coffre qui correspondent à une application, du plus sûr au
/// moins sûr : le nom du programme d’abord (`Discord.exe` ↔ « Discord »),
/// puis le titre de la fenêtre (« Connexion à Steam » ↔ « Steam »).
pub fn accounts_for_app(
    categories: &CategoryMap,
    program: &str,
    title: &str,
) -> Vec<AutofillAccount> {
    let program = compact_name(program);
    let program = if GENERIC_PROGRAMS.contains(&program.as_str()) {
        String::new()
    } else {
        program
    };
    let title = compact_name(title);
    let mut matches = Vec::new();

    for (category, entries) in categories {
        for (index, entry) in entries.iter().enumerate() {
            if entry.mdp.is_empty() {
                continue;
            }
            let score = entry_keys(&entry.plateforme, &entry.site)
                .iter()
                .map(|key| {
                    if !program.is_empty()
                        && (program.contains(key.as_str())
                            || (program.len() >= 4 && key.contains(program.as_str())))
                    {
                        2
                    } else if title.contains(key.as_str()) {
                        1
                    } else {
                        0
                    }
                })
                .max()
                .unwrap_or(0);
            if score > 0 {
                matches.push((
                    score,
                    AutofillAccount {
                        category: category.clone(),
                        index,
                        label: entry.plateforme.clone(),
                        username: entry.email.clone(),
                    },
                ));
            }
        }
    }

    matches.sort_by(|left, right| right.0.cmp(&left.0));
    matches.into_iter().map(|(_, account)| account).collect()
}

/// Met en tête le compte choisi juste avant dans la même fenêtre.
fn prefer_last_choice(accounts: &mut [AutofillAccount], choice: Option<&(String, usize)>) {
    if let Some((category, index)) = choice {
        if let Some(position) = accounts
            .iter()
            .position(|account| &account.category == category && account.index == *index)
        {
            accounts[..=position].rotate_right(1);
        }
    }
}

/// Vrai si Clave attend encore une autorisation du système (macOS :
/// Réglages Système › Confidentialité et sécurité › Accessibilité).
/// `prompt` affiche la demande du système.
pub fn needs_permission(prompt: bool) -> bool {
    os::needs_permission(prompt)
}

/// Lance l’observateur de focus du système.
pub fn start(app: AppHandle) {
    if !SUPPORTED {
        return;
    }
    if app.state::<AutofillRuntime>().desktop_enabled() {
        prepare_popup(&app);
    }
    let watched = app.clone();
    os::watch(
        Box::new(move || watched.state::<AutofillRuntime>().desktop_enabled()),
        Box::new(move |change| on_focus(&app, change)),
    );
}

fn on_focus(app: &AppHandle, change: FocusChange) {
    let FocusChange::Field(field) = change else {
        hide_popup(app);
        return;
    };
    let runtime = app.state::<AutofillRuntime>();
    if !runtime.desktop_enabled() || is_ignored_program(&field.program) {
        hide_popup(app);
        return;
    }
    let state = app.state::<DesktopAutofill>();
    let loaded = runtime
        .store()
        .lock()
        .ok()
        .and_then(|store| store.load().ok());
    let (locked, mut accounts) = match loaded {
        Some(categories) => (
            false,
            accounts_for_app(&categories, &field.program, &field.title),
        ),
        None => (true, Vec::new()),
    };
    // Coffre verrouillé : on ne le signale que sur un champ mot de passe,
    // pour ne pas déranger dans chaque champ e-mail.
    if (locked && field.kind != FieldKind::Password) || (!locked && accounts.is_empty()) {
        hide_popup(app);
        return;
    }
    let choice = state
        .last_choice
        .lock()
        .ok()
        .and_then(|choice| choice.clone())
        .filter(|(root, _, _)| *root == field.root)
        .map(|(_, category, index)| (category, index));
    prefer_last_choice(&mut accounts, choice.as_ref());

    let suggestion = DesktopSuggestion {
        app: display_name(&field.program, &field.title),
        field: field.kind,
        locked,
        accounts,
    };
    let rows = if suggestion.locked {
        1
    } else {
        suggestion.accounts.len()
    };
    if let Ok(mut pending) = state.pending.lock() {
        *pending = Some(Pending {
            target: field.target,
            root: field.root,
            suggestion: suggestion.clone(),
            at: Instant::now(),
        });
    }
    let Some(window) = prepare_popup(app) else {
        return;
    };
    // Contenu d’abord, puis position et affichage : jamais d’ancienne
    // suggestion à l’écran.
    let _ = app.emit_to(POPUP_LABEL, SUGGESTION_EVENT, Some(suggestion));
    place_popup(&window, &field.rect, rows);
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
    .inner_size(POPUP_WIDTH, popup_height(1));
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
    app.state::<DesktopAutofill>().clear();
    if let Some(window) = app.get_webview_window(POPUP_LABEL) {
        let _ = window.destroy();
    }
}

/// Place la fenêtre sous le champ, dans l’écran qui le contient, puis
/// l’affiche sans l’activer. Sans position connue (certaines sessions
/// Wayland), elle s’affiche au centre de l’écran.
fn place_popup(window: &WebviewWindow, rect: &FieldRect, rows: usize) {
    use tauri::{LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize};

    let height = popup_height(rows);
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

pub fn hide_popup(app: &AppHandle) {
    app.state::<DesktopAutofill>().clear();
    if let Some(window) = app.get_webview_window(POPUP_LABEL) {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
            let _ = app.emit_to(POPUP_LABEL, SUGGESTION_EVENT, None::<DesktopSuggestion>);
        }
    }
}

/// Remplit le champ qui a reçu la suggestion avec l’identifiant ou le mot
/// de passe du compte choisi.
pub fn fill(app: &AppHandle, category: &str, index: usize) -> Result<(), String> {
    if !SUPPORTED {
        return Err(
            "Le remplissage des applications n’est pas disponible sur ce système.".to_string(),
        );
    }
    let state = app.state::<DesktopAutofill>();
    let pending = state
        .pending
        .lock()
        .map_err(|_| "Suggestion indisponible.".to_string())?
        .clone()
        .filter(|pending| pending.at.elapsed() < SUGGESTION_TTL)
        .ok_or_else(|| {
            "Cette suggestion a expiré. Cliquez de nouveau dans le champ.".to_string()
        })?;
    if !pending
        .suggestion
        .accounts
        .iter()
        .any(|account| account.category == category && account.index == index)
    {
        return Err("Ce compte n’a pas été proposé pour cette application.".to_string());
    }
    let entry = app
        .state::<AutofillRuntime>()
        .store()
        .lock()
        .map_err(|_| "Coffre indisponible.".to_string())?
        .load()
        .map_err(|_| "Déverrouillez Clave pour remplir ce champ.".to_string())?
        .get(category)
        .and_then(|entries| entries.get(index))
        .cloned()
        .ok_or_else(|| "Compte introuvable.".to_string())?;

    hide_popup(app);
    let value = match pending.suggestion.field {
        FieldKind::Username => &entry.email,
        FieldKind::Password => &entry.mdp,
    };
    os::fill(&pending.target, value)?;
    if let Ok(mut choice) = state.last_choice.lock() {
        *choice = match pending.suggestion.field {
            FieldKind::Username => Some((pending.root, category.to_string(), index)),
            FieldKind::Password => None,
        };
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::PasswordEntry;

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
        assert_eq!(
            classify_field("Mot de passe", false),
            Some(FieldKind::Password)
        );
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
    fn matches_accounts_by_program_name() {
        let accounts = accounts_for_app(&vault(), "Discord", "Discord");
        assert_eq!(labels(&accounts), vec!["Discord"]);
        let accounts = accounts_for_app(&vault(), "EpicGamesLauncher", "");
        assert_eq!(labels(&accounts), vec!["Epic Games"]);
    }

    #[test]
    fn matches_accounts_by_window_title_and_site_name() {
        let accounts = accounts_for_app(&vault(), "javaw", "Connexion à Steam");
        assert_eq!(labels(&accounts), vec!["Steam"]);
        let accounts = accounts_for_app(&vault(), "steamwebhelper", "");
        assert_eq!(labels(&accounts), vec!["Steam"]);
    }

    #[test]
    fn unrelated_or_generic_programs_get_no_suggestion() {
        assert!(accounts_for_app(&vault(), "notepad", "Sans titre - Bloc-notes").is_empty());
        assert!(accounts_for_app(&vault(), "ApplicationFrameHost", "").is_empty());
        assert!(accounts_for_app(&vault(), "python3", "").is_empty());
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
            app: "Discord".to_string(),
            field: FieldKind::Password,
            locked: false,
            accounts: accounts_for_app(&vault(), "Discord", ""),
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
        prefer_last_choice(&mut accounts, Some(&("A".to_string(), 2)));
        assert_eq!(labels(&accounts), vec!["Trois", "Un", "Deux"]);
    }

    #[test]
    fn display_name_prefers_a_short_window_title() {
        assert_eq!(display_name("discord", "Discord"), "Discord");
        assert_eq!(display_name("discord", ""), "Discord");
    }

    #[test]
    fn popup_height_is_capped() {
        assert_eq!(popup_height(1), 102.0);
        assert_eq!(popup_height(9), popup_height(4));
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
