//! Reconnaissance des champs et classement des comptes pour une application.

use super::FieldKind;
use crate::autofill::{compact_name, normalized_host, site_key, AutofillAccount};
use crate::store::{CategoryMap, PasswordEntry};
use std::collections::HashSet;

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
    "google-chrome-stable",
    "google-chrome-beta",
    "microsoft-edge",
    "microsoft-edge-stable",
    "brave-browser-stable",
    "chrome_proxy",
    "msedge_proxy",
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

fn executable_name(program: &str) -> String {
    let name = program.trim().to_lowercase();
    name.strip_suffix(".exe").unwrap_or(&name).to_string()
}

pub(super) fn is_ignored_program(program: &str) -> bool {
    let name = executable_name(program);
    name.is_empty() || IGNORED_PROGRAMS.contains(&name.as_str()) || name.starts_with("pinentry-")
}

/// Un libellé seul ne garantit pas que la saisie est masquée. Les champs
/// de recherche, de création de mot de passe et de code sont exclus, même
/// dans un formulaire de connexion.
pub(super) fn classify_field(name: &str, protected: bool) -> Option<FieldKind> {
    let lower = name.to_lowercase();
    let words: Vec<_> = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    let compact = compact_name(name);
    if words.iter().any(|w| {
        matches!(
            *w,
            "search"
                | "recherche"
                | "rechercher"
                | "otp"
                | "totp"
                | "pin"
                | "code"
                | "2fa"
                | "mfa"
                | "verification"
                | "vérification"
                | "confirmation"
                | "confirm"
                | "confirmer"
        )
    }) || [
        "onetime",
        "passcode",
        "pincode",
        "otpinput",
        "otpcode",
        "verificationcode",
        "newpassword",
        "confirmpassword",
        "nouveaumotdepasse",
        "confirmerlemotdepasse",
        "searchbox",
        "searchfield",
        "searchuser",
    ]
    .iter()
    .any(|hint| compact.contains(hint))
    {
        return None;
    }
    if protected {
        return Some(FieldKind::Password);
    }
    if compact.contains("password") || compact.contains("motdepasse") {
        return None;
    }
    let username = words.iter().any(|word| {
        matches!(
            *word,
            "mail"
                | "courriel"
                | "identifiant"
                | "utilisateur"
                | "user"
                | "login"
                | "pseudo"
                | "compte"
                | "account"
                | "connexion"
                | "phone"
                | "téléphone"
        )
    }) || [
        "email",
        "username",
        "userid",
        "loginid",
        "signin",
        "accountname",
        "identifiant",
        "nomdutilisateur",
    ]
    .iter()
    .any(|hint| compact.contains(hint));
    username.then_some(FieldKind::Username)
}

/// Les noms de certains processus auxiliaires diffèrent du nom du service.
fn epic_launcher(program: &str) -> bool {
    matches!(
        program,
        "epicgameslauncher" | "epicgamelauncher" | "epicwebhelper"
    )
}

/// Réserver les invites sans compte à un contexte de connexion identifiable.
/// Un curseur texte peut aussi désigner un éditeur ou une messagerie.
pub(super) fn login_context(program: &str, title: &str) -> bool {
    let name = compact_name(&executable_name(program));
    epic_launcher(&name)
        || name.ends_with("launcher")
        || title
            .to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .any(|word| matches!(word, "connexion" | "login" | "signin"))
}

/// Le nom de l’exécutable reste visible même si le titre de la fenêtre
/// est « Connexion » ou si l’application est hébergée par un autre programme.
pub(super) fn display_name(program: &str, title: &str) -> String {
    if epic_launcher(&compact_name(&executable_name(program))) {
        return "Epic Games".to_string();
    }
    let name = program.trim();
    let mut chars = name.chars();
    let program = match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect::<String>(),
        None => return "cette application".to_string(),
    };
    if GENERIC_PROGRAMS.contains(&compact_name(name).as_str()) && !title.trim().is_empty() {
        return format!("{program} · {}", title.trim());
    }
    program
}

/// Une correspondance doit porter sur un nom entier. Les suffixes sont
/// limités aux variantes courantes des clients et lanceurs de bureau.
fn program_matches(program: &str, key: &str) -> bool {
    if epic_launcher(program)
        && matches!(
            key,
            "epic" | "epicgame" | "epicgames" | "epicgamelauncher" | "epicgameslauncher"
        )
    {
        return true;
    }
    let key = match key {
        "steampowered" | "steamcommunity" => "steam",
        _ => key,
    };
    key.len() >= 3
        && (program == key
            || (key.len() >= 4
                && program.strip_prefix(key).is_some_and(|suffix| {
                    matches!(
                        suffix,
                        "launcher"
                            | "webhelper"
                            | "desktop"
                            | "app"
                            | "client"
                            | "clientservices"
                            | "win64shipping"
                            | "helper"
                            | "beta"
                            | "canary"
                            | "ptb"
                            | "x64"
                            | "64"
                            | "32"
                    )
                })))
}

/// Seuls les hôtes génériques (Java, Electron…) utilisent le titre. On
/// compare des groupes de mots entiers, jamais « Steam » dans « Steampunk ».
fn title_keys(program: &str, title: &str) -> HashSet<String> {
    let mut keys = HashSet::new();
    if GENERIC_PROGRAMS.contains(&program) {
        let words: Vec<_> = title
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .take(48)
            .collect();
        for size in 1..=4 {
            keys.extend(words.windows(size).map(|w| compact_name(&w.concat())));
        }
    }
    keys
}

fn match_score(program: &str, titles: &HashSet<String>, entry: &PasswordEntry) -> u8 {
    let label = compact_name(&entry.plateforme);
    let site = normalized_host(&entry.site)
        .ok()
        .and_then(|host| site_key(&host))
        .map(|domain| compact_name(domain.split('.').next().unwrap_or_default()))
        .unwrap_or_default();

    if GENERIC_PROGRAMS.contains(&program) {
        return u8::from(
            [label, site]
                .iter()
                .any(|key| key.len() >= 4 && titles.contains(key)),
        );
    }
    if program_matches(program, &site) || program_matches(program, &label) {
        return 3;
    }
    // « Discord pro », « Epic Games - Personnel » ou « Riot Games ».
    // Ne jamais associer le début d’un mot comme « Steampunk » à « Steam ».
    if program.len() >= 4 {
        let words: Vec<_> = entry
            .plateforme
            .split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .collect();
        if words.iter().any(|word| word.eq_ignore_ascii_case(program)) {
            return 2;
        }
        let mut prefix = String::new();
        for word in words.iter().take(4) {
            prefix.push_str(&compact_name(word));
            if prefix.len() >= 4 && prefix != "epic" && program_matches(program, &prefix) {
                return 2;
            }
        }
    }
    0
}

pub(super) fn accounts_for_app(
    categories: &CategoryMap,
    program: &str,
    title: &str,
    kind: FieldKind,
) -> Vec<AutofillAccount> {
    if is_ignored_program(program) {
        return Vec::new();
    }
    let program = compact_name(&executable_name(program));
    if kind == FieldKind::Unverified && GENERIC_PROGRAMS.contains(&program.as_str()) {
        return Vec::new();
    }
    let titles = title_keys(&program, title);
    let mut matches = Vec::new();
    for (category, entries) in categories {
        for (index, entry) in entries.iter().enumerate() {
            if entry.mdp.is_empty()
                || (kind == FieldKind::Username && entry.email.trim().is_empty())
            {
                continue;
            }
            let score = match_score(&program, &titles, entry);
            if score > 0 {
                matches.push((
                    (score, entry.favorite, entry.last_accessed),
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
    matches.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
    matches.into_iter().map(|(_, account)| account).collect()
}
