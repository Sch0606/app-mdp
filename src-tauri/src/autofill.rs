use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use hmac::{Hmac, Mac};
use rand::{distributions::Alphanumeric, rngs::OsRng, Rng};
use sha2::Sha256;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};
use url::Url;

use crate::store::{CategoryMap, PasswordStore};

pub const AUTOFILL_PORT: u16 = 32191;
const MAX_BODY_BYTES: usize = 8 * 1024;
/// Durée de vie d’un défi émis par `/v1/hello`, et nombre maximal de défis en attente.
const NONCE_TTL: Duration = Duration::from_secs(60);
const MAX_PENDING_NONCES: usize = 64;
const SERVER_PROOF_LABEL: &str = "clave-server-v1";
const CLIENT_PROOF_LABEL: &str = "clave-client-v1";

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AutofillAccount {
    pub category: String,
    pub index: usize,
    pub label: String,
    pub username: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AutofillCredential {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CandidateAction {
    Save,
    Update,
    Saved,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialCandidate {
    pub origin: String,
    /// Vide sur une page de changement de mot de passe sans champ identifiant :
    /// le compte est alors retrouvé grâce à l’ancien mot de passe.
    #[serde(default)]
    pub username: String,
    pub password: String,
    /// Mot de passe actuel saisi dans un formulaire de changement de mot de passe.
    #[serde(default)]
    pub previous_password: String,
}

/// Décision prise pour une proposition d’enregistrement, avec l’entrée visée
/// quand le compte existe déjà dans le coffre.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CandidateResolution {
    pub action: CandidateAction,
    pub target: Option<(String, usize)>,
    pub label: Option<String>,
}

#[derive(Clone, Serialize)]
struct CandidateStatusResponse {
    action: CandidateAction,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
}

impl From<CandidateResolution> for CandidateStatusResponse {
    fn from(resolution: CandidateResolution) -> Self {
        Self {
            action: resolution.action,
            label: resolution.label,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutofillStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub token: String,
    /// Suggestions dans les champs des applications de bureau (BETA).
    pub desktop_enabled: bool,
    /// Faux sur les systèmes où ce remplissage n’existe pas encore.
    pub desktop_supported: bool,
    /// Vrai tant que le système n’a pas autorisé Clave (macOS : Accessibilité).
    pub desktop_needs_permission: bool,
    /// `windows`, `macos` ou `linux` : adapte les explications de l’interface.
    pub desktop_platform: &'static str,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AutofillConfig {
    enabled: bool,
    token: String,
    #[serde(default)]
    desktop_enabled: bool,
}

#[derive(Clone)]
pub struct AutofillRuntime {
    config_path: PathBuf,
    config: Arc<Mutex<AutofillConfig>>,
    store: Arc<Mutex<PasswordStore>>,
    running: Arc<AtomicBool>,
    nonces: Arc<Mutex<HashMap<String, Instant>>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HelloRequest {
    client_nonce: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HelloResponse {
    server_nonce: String,
    proof: String,
}

#[derive(Debug, Deserialize)]
struct OriginRequest {
    origin: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CredentialRequest {
    origin: String,
    category: String,
    index: usize,
}

#[derive(Serialize)]
struct ServerStatus {
    enabled: bool,
    unlocked: bool,
}

#[derive(Serialize)]
struct ErrorResponse<'a> {
    code: &'a str,
    message: &'a str,
}

fn fresh_token() -> String {
    OsRng
        .sample_iter(&Alphanumeric)
        .take(48)
        .map(char::from)
        .collect()
}

/// Hébergeurs multi-locataires : chaque sous-domaine appartient à un propriétaire
/// différent. Ils figurent déjà dans la section privée de la Public Suffix List ;
/// cette liste sert de seconde barrière et impose une correspondance d’hôte exacte.
const SHARED_HOSTING_SUFFIXES: &[&str] = &[
    "github.io",
    "gitlab.io",
    "herokuapp.com",
    "vercel.app",
    "netlify.app",
    "pages.dev",
    "workers.dev",
    "web.app",
    "firebaseapp.com",
    "appspot.com",
    "blogspot.com",
    "azurewebsites.net",
    "cloudfront.net",
    "onrender.com",
    "fly.dev",
    "amazonaws.com",
    "s3.amazonaws.com",
    "wixsite.com",
    "myshopify.com",
    "wordpress.com",
    "sharepoint.com",
    "glitch.me",
    "replit.app",
    "ngrok.io",
    "ngrok-free.app",
];

/// Services dont la connexion se fait sur un autre domaine que le service lui-même.
const SIGN_IN_ALIASES: &[(&str, &str)] = &[
    ("gmail.com", "google.com"),
    ("youtube.com", "google.com"),
    ("live.com", "microsoft.com"),
    ("outlook.com", "microsoft.com"),
    ("hotmail.com", "microsoft.com"),
    ("office.com", "microsoft.com"),
    ("microsoftonline.com", "microsoft.com"),
    ("icloud.com", "apple.com"),
];

fn host_of(url: &Url) -> Result<String, String> {
    let host = url
        .host_str()
        .ok_or_else(|| "Domaine introuvable.".to_string())?
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host.is_empty() {
        return Err("Domaine introuvable.".to_string());
    }
    Ok(host.strip_prefix("www.").unwrap_or(&host).to_string())
}

fn is_loopback_host(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "::1") || host.ends_with(".localhost")
}

/// Hôte d’une entrée du coffre (le schéma n’est pas imposé : une entrée saisie
/// sans `https://` reste utilisable, mais seule une page HTTPS pourra la recevoir).
pub(crate) fn normalized_host(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let url = Url::parse(&with_scheme).map_err(|_| "Origine invalide.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Origine non prise en charge.".to_string());
    }
    host_of(&url)
}

/// Hôte d’une page qui demande un remplissage. Seules les origines HTTPS sont
/// acceptées : une page HTTP peut être modifiée par n’importe quel intermédiaire
/// réseau et exfiltrer le mot de passe rempli. `http://localhost` n’est toléré
/// que dans les compilations de développement.
fn requested_host(origin: &str) -> Result<String, String> {
    let url = Url::parse(origin.trim()).map_err(|_| "Origine invalide.".to_string())?;
    let host = host_of(&url)?;
    match url.scheme() {
        "https" => Ok(host),
        "http" if cfg!(debug_assertions) && is_loopback_host(&host) => Ok(host),
        _ => Err("Le remplissage est réservé aux pages HTTPS.".to_string()),
    }
}

fn is_ip_literal(host: &str) -> bool {
    host.starts_with('[') || host.contains(':') || host.parse::<std::net::Ipv4Addr>().is_ok()
}

fn on_shared_hosting(host: &str) -> bool {
    SHARED_HOSTING_SUFFIXES
        .iter()
        .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")))
}

/// Domaine enregistrable selon la Public Suffix List (sections ICANN et privée).
/// Renvoie `None` quand l’hôte est lui-même un suffixe public, une adresse IP ou
/// un nom sans suffixe connu : seul l’hôte exact peut alors correspondre.
fn registrable_domain(host: &str) -> Option<String> {
    if is_ip_literal(host) || !host.contains('.') {
        return None;
    }
    let suffix = psl::suffix(host.as_bytes())?;
    if !suffix.is_known() {
        return None;
    }
    let domain = psl::domain(host.as_bytes())?;
    std::str::from_utf8(domain.as_bytes())
        .ok()
        .map(str::to_string)
}

pub(crate) fn site_key(host: &str) -> Option<String> {
    let domain = registrable_domain(host)?;
    Some(
        SIGN_IN_ALIASES
            .iter()
            .find(|(alias, _)| *alias == domain)
            .map(|(_, canonical)| canonical.to_string())
            .unwrap_or(domain),
    )
}

/// Un compte correspond au même hôte, ou au même domaine enregistrable
/// (`mail.google.com` ↔ `accounts.google.com`), jamais à un domaine voisin ni à un
/// autre locataire d’un hébergeur partagé.
fn site_matches(entry_site: &str, requested_host: &str) -> bool {
    let Ok(entry_host) = normalized_host(entry_site) else {
        return false;
    };
    if entry_host == requested_host {
        return true;
    }
    if on_shared_hosting(&entry_host) || on_shared_hosting(requested_host) {
        return false;
    }
    match (site_key(&entry_host), site_key(requested_host)) {
        (Some(entry), Some(requested)) => entry == requested,
        _ => false,
    }
}

pub fn matching_accounts(
    categories: &CategoryMap,
    origin: &str,
) -> Result<Vec<AutofillAccount>, String> {
    let requested_host = requested_host(origin)?;
    let mut matches = Vec::new();

    for (category, entries) in categories {
        for (index, entry) in entries.iter().enumerate() {
            if entry.mdp.is_empty()
                || entry.site.trim().is_empty()
                || !site_matches(&entry.site, &requested_host)
            {
                continue;
            }
            let exact = normalized_host(&entry.site).ok().as_deref() == Some(&requested_host);
            matches.push((
                !exact,
                AutofillAccount {
                    category: category.clone(),
                    index,
                    label: entry.plateforme.clone(),
                    username: entry.email.clone(),
                },
            ));
        }
    }

    matches.sort_by_key(|(inexact, _)| *inexact);
    Ok(matches.into_iter().map(|(_, account)| account).collect())
}

pub fn matching_accounts_from_store(
    store: &Mutex<PasswordStore>,
    origin: &str,
) -> Result<Vec<AutofillAccount>, String> {
    let categories = store
        .lock()
        .map_err(|_| "unavailable".to_string())?
        .load()
        .map_err(|_| "locked".to_string())?;
    matching_accounts(&categories, origin)
}

pub fn credential_for(
    categories: &CategoryMap,
    origin: &str,
    category: &str,
    index: usize,
) -> Result<AutofillCredential, String> {
    let requested_host = requested_host(origin)?;
    let entry = categories
        .get(category)
        .and_then(|entries| entries.get(index))
        .ok_or_else(|| "Compte introuvable.".to_string())?;
    if !site_matches(&entry.site, &requested_host) {
        return Err("Ce compte ne correspond pas à ce site.".to_string());
    }
    Ok(AutofillCredential {
        username: entry.email.clone(),
        password: entry.mdp.clone(),
    })
}

fn canonical_candidate_origin(value: &str) -> Result<(String, String), String> {
    let mut url = Url::parse(value).map_err(|_| "Origine invalide.".to_string())?;
    if url.scheme() != "https" {
        return Err("Seules les connexions HTTPS peuvent être enregistrées.".to_string());
    }
    let host = host_of(&url)?;
    url.set_path("/");
    url.set_query(None);
    url.set_fragment(None);
    Ok((url.to_string(), host))
}

/// Nom de service ramené à ses lettres et chiffres (« Epic Games » → « epicgames »).
pub(crate) fn compact_name(value: &str) -> String {
    value
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .collect::<String>()
        .to_ascii_lowercase()
}

/// Une entrée sans adresse exploitable (saisie à la main avec un simple nom)
/// peut correspondre au site par son nom : « Epic Games Launcher » ↔
/// `epicgames.com`. Le libellé du domaine doit être assez long pour ne pas
/// rapprocher des noms sans rapport (`x.com`).
fn name_matches_site(plateforme: &str, requested_host: &str) -> bool {
    let domain = site_key(requested_host).unwrap_or_else(|| requested_host.to_string());
    let label = compact_name(domain.split('.').next().unwrap_or_default());
    label.len() >= 4 && compact_name(plateforme).contains(&label)
}

struct SiteAccount<'a> {
    category: &'a str,
    index: usize,
    entry: &'a crate::store::PasswordEntry,
    exact: bool,
}

/// Choisit le compte visé parmi ceux d’un même site.
///
/// * L’identifiant désigne le compte ; s’il est connu, l’ancien mot de passe
///   (formulaire de changement) doit désigner le même compte, sinon la
///   proposition est refusée plutôt que de risquer de modifier un autre compte.
/// * Sans identifiant reconnu, seul un ancien mot de passe propre à un unique
///   compte du site permet de l’identifier.
/// * `strict` exige un seul compte possible (entrées rapprochées par leur nom).
fn select_account<'a, 'b>(
    accounts: &'b [SiteAccount<'a>],
    username: &str,
    previous_password: &str,
    strict: bool,
) -> Result<Option<&'b SiteAccount<'a>>, String> {
    let by_username: Vec<usize> = (0..accounts.len())
        .filter(|&i| {
            !username.is_empty()
                && accounts[i]
                    .entry
                    .email
                    .trim()
                    .eq_ignore_ascii_case(username)
        })
        .collect();
    let by_previous: Vec<usize> = (0..accounts.len())
        .filter(|&i| !previous_password.is_empty() && accounts[i].entry.mdp == previous_password)
        .collect();

    let chosen: Vec<usize> = if !by_username.is_empty() {
        if by_previous.is_empty() {
            by_username
        } else {
            let both: Vec<usize> = by_username
                .iter()
                .copied()
                .filter(|i| by_previous.contains(i))
                .collect();
            if both.is_empty() {
                return Err("ambiguous".to_string());
            }
            both
        }
    } else if by_previous.len() == 1 {
        by_previous
    } else if by_previous.len() > 1 {
        return Err("ambiguous".to_string());
    } else {
        return Ok(None);
    };

    if strict && chosen.len() > 1 {
        return Err("ambiguous".to_string());
    }
    // Plusieurs entrées pour le même identifiant : on privilégie l’adresse exacte,
    // puis la première, et une seule entrée est modifiée.
    let best = chosen
        .iter()
        .copied()
        .find(|&i| accounts[i].exact)
        .unwrap_or(chosen[0]);
    Ok(Some(&accounts[best]))
}

/// Identifie le compte du coffre concerné par une connexion ou un changement de
/// mot de passe, et l’action à proposer (enregistrer, mettre à jour, rien).
pub fn resolve_candidate(
    categories: &CategoryMap,
    candidate: &CredentialCandidate,
) -> Result<CandidateResolution, String> {
    let username = candidate.username.trim();
    let previous_password = candidate.previous_password.as_str();
    if candidate.password.is_empty() || (username.is_empty() && previous_password.is_empty()) {
        return Err("Identifiant ou mot de passe manquant.".to_string());
    }
    let (_, requested_host) = canonical_candidate_origin(&candidate.origin)?;

    let mut by_site = Vec::new();
    let mut by_name = Vec::new();
    for (category, entries) in categories {
        for (index, entry) in entries.iter().enumerate() {
            let account = |exact| SiteAccount {
                category,
                index,
                entry,
                exact,
            };
            match normalized_host(&entry.site) {
                Ok(host) if !entry.site.trim().is_empty() => {
                    if site_matches(&entry.site, &requested_host) {
                        by_site.push(account(host == requested_host));
                    }
                }
                _ => {
                    if name_matches_site(&entry.plateforme, &requested_host) {
                        by_name.push(account(false));
                    }
                }
            }
        }
    }

    let target = match select_account(&by_site, username, previous_password, false)? {
        Some(account) => Some(account),
        None => select_account(&by_name, username, previous_password, true)?,
    };

    match target {
        Some(account) => Ok(CandidateResolution {
            action: if account.entry.mdp == candidate.password {
                CandidateAction::Saved
            } else {
                CandidateAction::Update
            },
            target: Some((account.category.to_string(), account.index)),
            label: Some(account.entry.plateforme.clone()),
        }),
        // Un nouveau compte ne peut être créé sans identifiant.
        None if username.is_empty() => Err("Compte introuvable.".to_string()),
        None => Ok(CandidateResolution {
            action: CandidateAction::Save,
            target: None,
            label: None,
        }),
    }
}

#[cfg(test)]
pub fn candidate_status(
    categories: &CategoryMap,
    origin: &str,
    username: &str,
    password: &str,
) -> Result<CandidateAction, String> {
    resolve_candidate(
        categories,
        &CredentialCandidate {
            origin: origin.to_string(),
            username: username.to_string(),
            password: password.to_string(),
            previous_password: String::new(),
        },
    )
    .map(|resolution| resolution.action)
}

pub fn candidate_status_from_store(
    store: &Mutex<PasswordStore>,
    candidate: &CredentialCandidate,
) -> Result<CandidateResolution, String> {
    let categories = store
        .lock()
        .map_err(|_| "unavailable".to_string())?
        .load()
        .map_err(|_| "locked".to_string())?;
    resolve_candidate(&categories, candidate)
}

pub fn save_candidate(
    store: &Mutex<PasswordStore>,
    candidate: &CredentialCandidate,
) -> Result<CandidateResolution, String> {
    let (site, host) = canonical_candidate_origin(&candidate.origin)?;
    let guard = store.lock().map_err(|_| "unavailable".to_string())?;
    let categories = guard.load().map_err(|_| "locked".to_string())?;
    let resolution = resolve_candidate(&categories, candidate)?;

    match (&resolution.action, &resolution.target) {
        (CandidateAction::Saved, _) => Ok(resolution),
        (CandidateAction::Save, None) => {
            guard
                .add_password(
                    "Remplissage automatique".to_string(),
                    crate::store::PasswordEntry {
                        plateforme: registrable_domain(&host).unwrap_or_else(|| host.clone()),
                        email: candidate.username.trim().to_string(),
                        mdp: candidate.password.clone(),
                        site,
                        ..crate::store::PasswordEntry::default()
                    },
                )
                .map_err(|error| error.to_string())?;
            Ok(resolution)
        }
        (CandidateAction::Update, Some((category, index))) => {
            // Seul le mot de passe de l’entrée identifiée change : catégorie,
            // libellé, notes, étiquettes et favori sont conservés.
            let mut updated = categories
                .get(category)
                .and_then(|entries| entries.get(*index))
                .cloned()
                .ok_or_else(|| "Compte introuvable.".to_string())?;
            updated.mdp = candidate.password.clone();
            if updated.site.trim().is_empty() {
                updated.site = site;
            }
            guard
                .update_password(category.clone(), *index, updated)
                .map_err(|error| error.to_string())?;
            Ok(resolution)
        }
        _ => Err("Compte introuvable.".to_string()),
    }
}

impl AutofillRuntime {
    pub fn new(config_path: PathBuf, store: Arc<Mutex<PasswordStore>>) -> Self {
        let config = fs::read_to_string(&config_path)
            .ok()
            .and_then(|content| serde_json::from_str::<AutofillConfig>(&content).ok())
            .filter(|config| !config.token.is_empty())
            .unwrap_or_else(|| AutofillConfig {
                enabled: false,
                token: fresh_token(),
                desktop_enabled: false,
            });
        let runtime = Self {
            config_path,
            config: Arc::new(Mutex::new(config)),
            store,
            running: Arc::new(AtomicBool::new(false)),
            nonces: Arc::new(Mutex::new(HashMap::new())),
        };
        let _ = runtime.persist();
        runtime
    }

    pub fn status(&self) -> Result<AutofillStatus, String> {
        let config = self
            .config
            .lock()
            .map_err(|_| "Configuration de remplissage indisponible.".to_string())?;
        Ok(AutofillStatus {
            enabled: config.enabled,
            running: self.running.load(Ordering::Relaxed),
            port: AUTOFILL_PORT,
            token: config.token.clone(),
            desktop_enabled: config.desktop_enabled
                && crate::desktop_autofill::SUPPORTED,
            desktop_supported: crate::desktop_autofill::SUPPORTED,
            desktop_needs_permission: config.desktop_enabled
                && crate::desktop_autofill::needs_permission(false),
            desktop_platform: std::env::consts::OS,
        })
    }

    pub fn desktop_enabled(&self) -> bool {
        crate::desktop_autofill::SUPPORTED
            && self.config.lock().is_ok_and(|config| config.desktop_enabled)
    }

    pub fn set_desktop_enabled(&self, enabled: bool) -> Result<AutofillStatus, String> {
        if enabled && !crate::desktop_autofill::SUPPORTED {
            return Err("Le remplissage des applications n’est pas encore disponible sur ce système.".to_string());
        }
        self.config
            .lock()
            .map_err(|_| "Configuration de remplissage indisponible.".to_string())?
            .desktop_enabled = enabled;
        self.persist()?;
        if enabled {
            // macOS : affiche la demande d’accès à l’accessibilité si besoin.
            crate::desktop_autofill::needs_permission(true);
        }
        self.status()
    }

    pub fn store(&self) -> &Arc<Mutex<PasswordStore>> {
        &self.store
    }

    pub fn set_enabled(&self, enabled: bool) -> Result<AutofillStatus, String> {
        self.config
            .lock()
            .map_err(|_| "Configuration de remplissage indisponible.".to_string())?
            .enabled = enabled;
        self.persist()?;
        self.status()
    }

    pub fn rotate_token(&self) -> Result<AutofillStatus, String> {
        self.config
            .lock()
            .map_err(|_| "Configuration de remplissage indisponible.".to_string())?
            .token = fresh_token();
        self.persist()?;
        self.status()
    }

    fn token(&self) -> Option<String> {
        let config = self.config.lock().ok()?;
        config.enabled.then(|| config.token.clone())
    }

    /// Émet un défi à usage unique et prouve la connaissance du jeton
    /// sans jamais le transmettre.
    fn hello(&self, client_nonce: &str) -> Option<HelloResponse> {
        if !(16..=128).contains(&client_nonce.len())
            || !client_nonce.bytes().all(|byte| byte.is_ascii_alphanumeric())
        {
            return None;
        }
        let token = self.token()?;
        let server_nonce = fresh_token();
        let mut nonces = self.nonces.lock().ok()?;
        nonces.retain(|_, issued| issued.elapsed() < NONCE_TTL);
        if nonces.len() >= MAX_PENDING_NONCES {
            let oldest = nonces
                .iter()
                .min_by_key(|(_, issued)| **issued)
                .map(|(nonce, _)| nonce.clone());
            if let Some(oldest) = oldest {
                nonces.remove(&oldest);
            }
        }
        nonces.insert(server_nonce.clone(), Instant::now());
        let proof = data_encoding::HEXLOWER.encode(&sign(
            &token,
            &format!("{SERVER_PROOF_LABEL}|{client_nonce}|{server_nonce}"),
        ));
        Some(HelloResponse {
            server_nonce,
            proof,
        })
    }

    /// Vérifie la signature d’une requête : défi connu, non expiré, consommé une fois.
    fn verify(&self, nonce: &str, route: &str, body: &str, signature: &str) -> bool {
        let Some(token) = self.token() else {
            return false;
        };
        let fresh = self
            .nonces
            .lock()
            .ok()
            .and_then(|mut nonces| nonces.remove(nonce))
            .is_some_and(|issued| issued.elapsed() < NONCE_TTL);
        let Ok(signature) = data_encoding::HEXLOWER_PERMISSIVE.decode(signature.as_bytes()) else {
            return false;
        };
        let mut mac = hmac_for(&token);
        mac.update(format!("{CLIENT_PROOF_LABEL}|{nonce}|{route}|{body}").as_bytes());
        // Comparaison en temps constant.
        mac.verify_slice(&signature).is_ok() && fresh
    }

    fn persist(&self) -> Result<(), String> {
        let content = serde_json::to_vec_pretty(
            &*self
                .config
                .lock()
                .map_err(|_| "Configuration de remplissage indisponible.".to_string())?,
        )
        .map_err(|error| error.to_string())?;
        crate::store::write_private_file(&self.config_path, &content)
            .map_err(|error| error.to_string())
    }
}

fn hmac_for(token: &str) -> HmacSha256 {
    HmacSha256::new_from_slice(token.as_bytes()).expect("HMAC accepte toute longueur de clé")
}

fn sign(token: &str, message: &str) -> Vec<u8> {
    let mut mac = hmac_for(token);
    mac.update(message.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

fn header_value(request: &Request, name: &'static str) -> String {
    request
        .headers()
        .iter()
        .find(|header| header.field.equiv(name))
        .map(|header| header.value.as_str().to_string())
        .unwrap_or_default()
}

pub fn start_server(runtime: AutofillRuntime, app: AppHandle) {
    thread::spawn(move || {
        let Ok(server) = Server::http(("127.0.0.1", AUTOFILL_PORT)) else {
            runtime.running.store(false, Ordering::Relaxed);
            return;
        };
        runtime.running.store(true, Ordering::Relaxed);
        for request in server.incoming_requests() {
            handle_request(request, &runtime, &app);
        }
        runtime.running.store(false, Ordering::Relaxed);
    });
}

fn extension_origin(request: &Request) -> Option<String> {
    let origin = request
        .headers()
        .iter()
        .find(|header| header.field.equiv("Origin"))?
        .value
        .as_str()
        .to_string();
    if origin.starts_with("chrome-extension://") || origin.starts_with("extension://") {
        Some(origin)
    } else {
        None
    }
}

fn read_body(request: &mut Request) -> Result<String, String> {
    let declared = request
        .headers()
        .iter()
        .find(|header| header.field.equiv("Content-Length"))
        .and_then(|header| header.value.as_str().parse::<usize>().ok())
        .unwrap_or(0);
    if declared > MAX_BODY_BYTES {
        return Err("Requête trop volumineuse.".to_string());
    }
    let mut body = String::new();
    request
        .as_reader()
        .take((MAX_BODY_BYTES + 1) as u64)
        .read_to_string(&mut body)
        .map_err(|_| "Requête illisible.".to_string())?;
    if body.len() > MAX_BODY_BYTES {
        return Err("Requête trop volumineuse.".to_string());
    }
    Ok(body)
}

fn parse_json<T: for<'de> Deserialize<'de>>(body: &str) -> Result<T, String> {
    serde_json::from_str(body).map_err(|_| "Requête invalide.".to_string())
}

fn respond_json<T: Serialize>(request: Request, code: u16, value: &T, origin: &str) {
    let body = serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string());
    let mut response = Response::from_string(body).with_status_code(StatusCode(code));
    for (name, value) in [
        ("Content-Type", "application/json; charset=utf-8"),
        ("Access-Control-Allow-Origin", origin),
        (
            "Access-Control-Allow-Headers",
            "Content-Type, X-Clave-Nonce, X-Clave-Auth",
        ),
        ("Access-Control-Allow-Methods", "POST, OPTIONS"),
        ("Cache-Control", "no-store"),
    ] {
        if let Ok(header) = Header::from_bytes(name.as_bytes(), value.as_bytes()) {
            response.add_header(header);
        }
    }
    let _ = request.respond(response);
}

fn respond_error(
    request: Request,
    code: u16,
    error_code: &'static str,
    message: &'static str,
    origin: &str,
) {
    respond_json(
        request,
        code,
        &ErrorResponse {
            code: error_code,
            message,
        },
        origin,
    );
}

fn handle_request(mut request: Request, runtime: &AutofillRuntime, app: &AppHandle) {
    let Some(origin) = extension_origin(&request) else {
        let _ = request.respond(Response::empty(StatusCode(403)));
        return;
    };
    if request.method() == &Method::Options {
        respond_json(request, 204, &serde_json::json!({}), &origin);
        return;
    }
    let unauthorized = |request: Request| {
        respond_error(
            request,
            403,
            "unauthorized",
            "Extension non appairée.",
            &origin,
        )
    };
    if request.method() != &Method::Post {
        unauthorized(request);
        return;
    }
    let Ok(body) = read_body(&mut request) else {
        respond_error(
            request,
            400,
            "invalid_request",
            "Requête invalide.",
            &origin,
        );
        return;
    };
    let route = request.url().to_string();

    if route == "/v1/hello" {
        match parse_json::<HelloRequest>(&body)
            .ok()
            .and_then(|hello| runtime.hello(&hello.client_nonce))
        {
            Some(response) => respond_json(request, 200, &response, &origin),
            None => unauthorized(request),
        }
        return;
    }

    let nonce = header_value(&request, "X-Clave-Nonce");
    let signature = header_value(&request, "X-Clave-Auth");
    if !runtime.verify(&nonce, &route, &body, &signature) {
        unauthorized(request);
        return;
    }

    match route.as_str() {
        "/v1/status" => {
            let unlocked = runtime
                .store
                .lock()
                .ok()
                .map(|store| store.auth_status().unlocked)
                .unwrap_or(false);
            respond_json(
                request,
                200,
                &ServerStatus {
                    enabled: true,
                    unlocked,
                },
                &origin,
            );
        }
        "/v1/focus" => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            respond_json(request, 200, &serde_json::json!({ "ok": true }), &origin);
        }
        "/v1/matches" => {
            let Ok(payload) = parse_json::<OriginRequest>(&body) else {
                respond_error(
                    request,
                    400,
                    "invalid_request",
                    "Requête invalide.",
                    &origin,
                );
                return;
            };
            match matching_accounts_from_store(runtime.store.as_ref(), &payload.origin) {
                Ok(accounts) => respond_json(request, 200, &accounts, &origin),
                Err(code) if code == "locked" => respond_error(
                    request,
                    423,
                    "locked",
                    "Déverrouillez Clave pour continuer.",
                    &origin,
                ),
                Err(_) => respond_error(
                    request,
                    400,
                    "invalid_origin",
                    "Site non pris en charge.",
                    &origin,
                ),
            }
        }
        "/v1/credential" => {
            let Ok(payload) = parse_json::<CredentialRequest>(&body) else {
                respond_error(
                    request,
                    400,
                    "invalid_request",
                    "Requête invalide.",
                    &origin,
                );
                return;
            };
            let categories = runtime
                .store
                .lock()
                .ok()
                .and_then(|store| store.load().ok());
            let Some(categories) = categories else {
                respond_error(
                    request,
                    423,
                    "locked",
                    "Déverrouillez Clave pour continuer.",
                    &origin,
                );
                return;
            };
            match credential_for(
                &categories,
                &payload.origin,
                &payload.category,
                payload.index,
            ) {
                Ok(credential) => respond_json(request, 200, &credential, &origin),
                Err(_) => respond_error(
                    request,
                    404,
                    "not_found",
                    "Aucun compte sûr pour ce site.",
                    &origin,
                ),
            }
        }
        "/v1/candidate-status" => {
            let Ok(payload) = parse_json::<CredentialCandidate>(&body) else {
                respond_error(
                    request,
                    400,
                    "invalid_request",
                    "Identifiants incomplets.",
                    &origin,
                );
                return;
            };
            match candidate_status_from_store(runtime.store.as_ref(), &payload) {
                Ok(resolution) => respond_json(
                    request,
                    200,
                    &CandidateStatusResponse::from(resolution),
                    &origin,
                ),
                Err(code) if code == "locked" => respond_error(
                    request,
                    423,
                    "locked",
                    "Déverrouillez Clave pour continuer.",
                    &origin,
                ),
                Err(_) => respond_error(
                    request,
                    400,
                    "invalid_candidate",
                    "Cette connexion ne peut pas être enregistrée.",
                    &origin,
                ),
            }
        }
        "/v1/save-candidate" => {
            let Ok(payload) = parse_json::<CredentialCandidate>(&body) else {
                respond_error(
                    request,
                    400,
                    "invalid_request",
                    "Identifiants incomplets.",
                    &origin,
                );
                return;
            };
            match save_candidate(runtime.store.as_ref(), &payload) {
                Ok(resolution) => {
                    let status = CandidateStatusResponse::from(resolution);
                    let _ = app.emit("vault-changed", status.clone());
                    respond_json(request, 200, &status, &origin)
                }
                Err(code) if code == "locked" => respond_error(
                    request,
                    423,
                    "locked",
                    "Déverrouillez Clave pour continuer.",
                    &origin,
                ),
                Err(_) => respond_error(
                    request,
                    400,
                    "save_failed",
                    "Clave n’a pas pu enregistrer ce compte.",
                    &origin,
                ),
            }
        }
        _ => respond_error(request, 404, "not_found", "Route inconnue.", &origin),
    }
}

#[cfg(test)]
mod tests {
    use std::{collections::BTreeMap, sync::Mutex};

    use tempfile::tempdir;

    use crate::store::{CategoryMap, PasswordEntry, PasswordStore};

    use super::{
        candidate_status, credential_for, matching_accounts, matching_accounts_from_store,
        resolve_candidate, save_candidate, CandidateAction, CredentialCandidate,
    };

    fn vault() -> CategoryMap {
        BTreeMap::from([(
            "Personnel".to_string(),
            vec![
                PasswordEntry {
                    plateforme: "GitHub principal".into(),
                    email: "lea@example.fr".into(),
                    mdp: "secret-principal".into(),
                    site: "https://github.com/login".into(),
                    ..PasswordEntry::default()
                },
                PasswordEntry {
                    plateforme: "GitHub travail".into(),
                    email: "lea@work.fr".into(),
                    mdp: "secret-travail".into(),
                    site: "https://www.github.com/".into(),
                    ..PasswordEntry::default()
                },
                PasswordEntry {
                    plateforme: "Faux GitHub".into(),
                    email: "attacker@example.fr".into(),
                    mdp: "never".into(),
                    site: "https://github.com.evil.test/".into(),
                    ..PasswordEntry::default()
                },
                PasswordEntry {
                    plateforme: "GitHub sans mot de passe".into(),
                    email: "vide@example.fr".into(),
                    mdp: String::new(),
                    site: "https://github.com/".into(),
                    ..PasswordEntry::default()
                },
            ],
        )])
    }

    #[test]
    fn matches_only_the_exact_host_and_treats_www_as_equivalent() {
        let matches = matching_accounts(&vault(), "https://github.com/session").unwrap();

        assert_eq!(matches.len(), 2);
        assert_eq!(matches[0].label, "GitHub principal");
        assert_eq!(matches[1].username, "lea@work.fr");
    }

    #[test]
    fn matches_a_sign_in_subdomain_of_the_saved_site() {
        let matches = matching_accounts(&vault(), "https://accounts.github.com/").unwrap();

        assert_eq!(matches.len(), 2);
    }

    #[test]
    fn rejects_lookalike_and_shared_hosting_domains() {
        assert!(matching_accounts(&vault(), "https://github.com.evil.test/")
            .unwrap()
            .iter()
            .all(|account| account.label == "Faux GitHub"));
        assert!(matching_accounts(&vault(), "https://notgithub.com/")
            .unwrap()
            .is_empty());

        let pages = BTreeMap::from([(
            "Web".to_string(),
            vec![PasswordEntry {
                plateforme: "Blog".into(),
                email: "lea".into(),
                mdp: "secret".into(),
                site: "https://lea.github.io/".into(),
                ..PasswordEntry::default()
            }],
        )]);
        assert!(matching_accounts(&pages, "https://attacker.github.io/")
            .unwrap()
            .is_empty());
        assert_eq!(
            matching_accounts(&pages, "https://lea.github.io/login")
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn gmail_accounts_are_offered_on_the_google_sign_in_page() {
        let vault = BTreeMap::from([(
            "Mail".to_string(),
            vec![
                PasswordEntry {
                    plateforme: "Gmail".into(),
                    email: "lea@gmail.com".into(),
                    mdp: "secret-gmail".into(),
                    site: "gmail.com".into(),
                    ..PasswordEntry::default()
                },
                PasswordEntry {
                    plateforme: "Google pro".into(),
                    email: "lea@work.fr".into(),
                    mdp: "secret-pro".into(),
                    site: "https://accounts.google.co.uk/".into(),
                    ..PasswordEntry::default()
                },
            ],
        )]);

        let matches =
            matching_accounts(&vault, "https://accounts.google.com/v3/signin/identifier").unwrap();

        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].label, "Gmail");
        assert!(credential_for(&vault, "https://accounts.google.com/", "Mail", 0).is_ok());
        assert_eq!(
            candidate_status(
                &vault,
                "https://accounts.google.com/",
                "lea@gmail.com",
                "secret-gmail"
            )
            .unwrap(),
            CandidateAction::Saved
        );
    }

    #[test]
    fn refuses_to_fill_on_plain_http_pages() {
        assert!(matching_accounts(&vault(), "http://github.com/").is_err());
        assert!(credential_for(&vault(), "http://github.com/", "Personnel", 0).is_err());
        assert!(matching_accounts(&vault(), "ftp://github.com/").is_err());
        assert!(matching_accounts(&vault(), "github.com").is_err());
    }

    #[test]
    fn uses_the_public_suffix_list_for_registrable_domains() {
        let vault = BTreeMap::from([(
            "Perso".to_string(),
            vec![
                PasswordEntry {
                    plateforme: "Banque".into(),
                    email: "lea@example.fr".into(),
                    mdp: "uk".into(),
                    site: "https://bank.example.co.uk/".into(),
                    ..PasswordEntry::default()
                },
                PasswordEntry {
                    plateforme: "Mairie".into(),
                    email: "lea@example.fr".into(),
                    mdp: "jp".into(),
                    site: "https://city.kawasaki.jp/".into(),
                    ..PasswordEntry::default()
                },
                PasswordEntry {
                    plateforme: "Boutique".into(),
                    email: "lea@example.fr".into(),
                    mdp: "shop".into(),
                    site: "https://lea.myshopify.com/".into(),
                    ..PasswordEntry::default()
                },
            ],
        )]);
        assert_eq!(
            matching_accounts(&vault, "https://login.example.co.uk/").unwrap().len(),
            1
        );
        assert!(matching_accounts(&vault, "https://other.co.uk/").unwrap().is_empty());
        assert!(matching_accounts(&vault, "https://other.kawasaki.jp/")
            .unwrap()
            .is_empty());
        assert!(matching_accounts(&vault, "https://attacker.myshopify.com/")
            .unwrap()
            .is_empty());
        assert!(matching_accounts(&vault, "https://evil.s3.amazonaws.com/")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn ignores_accounts_without_a_saved_password() {
        let matches = matching_accounts(&vault(), "https://github.com/").unwrap();

        assert_eq!(matches.len(), 2);
        assert!(!matches
            .iter()
            .any(|account| account.username == "vide@example.fr"));
    }

    #[test]
    fn account_metadata_never_serializes_a_password() {
        let matches = matching_accounts(&vault(), "https://github.com/").unwrap();
        let json = serde_json::to_string(&matches).unwrap();

        assert!(!json.contains("secret-principal"));
        assert!(!json.contains("password"));
        assert!(!json.contains("mdp"));
    }

    #[test]
    fn credential_is_revalidated_against_the_request_origin() {
        let credential = credential_for(&vault(), "https://github.com/", "Personnel", 0).unwrap();
        assert_eq!(credential.username, "lea@example.fr");
        assert_eq!(credential.password, "secret-principal");

        assert!(credential_for(&vault(), "https://evil.test/", "Personnel", 0).is_err());
    }

    #[test]
    fn locked_store_never_exposes_account_metadata() {
        let directory = tempdir().unwrap();
        let mut password_store = PasswordStore::new(
            directory.path().join("vault.json"),
            directory.path().join("key"),
            directory.path().join("auth.json"),
        );
        password_store
            .setup_master_password("correct horse battery staple".into())
            .unwrap();
        password_store.lock();
        let store = Mutex::new(password_store);

        let error = matching_accounts_from_store(&store, "https://github.com/").unwrap_err();

        assert_eq!(error, "locked");
    }

    #[test]
    fn candidate_status_distinguishes_new_saved_and_updated_credentials() {
        assert_eq!(
            candidate_status(
                &vault(),
                "https://github.com/",
                "lea@example.fr",
                "secret-principal"
            )
            .unwrap(),
            CandidateAction::Saved
        );
        assert_eq!(
            candidate_status(
                &vault(),
                "https://github.com/",
                "lea@example.fr",
                "nouveau-secret"
            )
            .unwrap(),
            CandidateAction::Update
        );
        assert_eq!(
            candidate_status(
                &vault(),
                "https://github.com/",
                "nouveau@example.fr",
                "nouveau-secret"
            )
            .unwrap(),
            CandidateAction::Save
        );
    }

    #[test]
    fn candidate_status_rejects_incomplete_credentials() {
        let categories = vault();

        assert!(candidate_status(&categories, "https://example.com", "", "secret").is_err());
        assert!(
            candidate_status(&categories, "https://example.com", "lea@example.fr", "").is_err()
        );
        assert!(candidate_status(
            &categories,
            "http://example.com",
            "lea@example.fr",
            "secret"
        )
        .is_err());
    }

    #[test]
    fn save_candidate_creates_then_updates_the_matching_account() {
        let directory = tempdir().unwrap();
        let mut password_store = PasswordStore::new(
            directory.path().join("vault.json"),
            directory.path().join("key"),
            directory.path().join("auth.json"),
        );
        password_store
            .setup_master_password("correct horse battery staple".into())
            .unwrap();
        let store = Mutex::new(password_store);
        let mut candidate = CredentialCandidate {
            origin: "https://example.com".into(),
            username: "lea@example.fr".into(),
            password: "premier-secret".into(),
            ..CredentialCandidate::default()
        };

        assert_eq!(
            save_candidate(&store, &candidate).unwrap().action,
            CandidateAction::Save
        );
        let created = store.lock().unwrap().load().unwrap();
        assert_eq!(created["Remplissage automatique"][0].mdp, "premier-secret");
        assert_eq!(
            created["Remplissage automatique"][0].site,
            "https://example.com/"
        );

        candidate.password = "second-secret".into();
        assert_eq!(
            save_candidate(&store, &candidate).unwrap().action,
            CandidateAction::Update
        );
        let updated = store.lock().unwrap().load().unwrap();
        assert_eq!(updated["Remplissage automatique"].len(), 1);
        assert_eq!(updated["Remplissage automatique"][0].mdp, "second-secret");
    }

    fn store_with(categories: CategoryMap) -> (tempfile::TempDir, Mutex<PasswordStore>) {
        let directory = tempdir().unwrap();
        let mut password_store = PasswordStore::new(
            directory.path().join("vault.json"),
            directory.path().join("key"),
            directory.path().join("auth.json"),
        );
        password_store
            .setup_master_password("correct horse battery staple".into())
            .unwrap();
        for (category, entries) in categories {
            for entry in entries {
                password_store
                    .add_password(category.clone(), entry)
                    .unwrap();
            }
        }
        (directory, Mutex::new(password_store))
    }

    fn change(username: &str, previous: &str, password: &str) -> CredentialCandidate {
        CredentialCandidate {
            origin: "https://github.com".into(),
            username: username.into(),
            password: password.into(),
            previous_password: previous.into(),
        }
    }

    #[test]
    fn password_change_updates_the_existing_entry_in_its_own_category() {
        let (_directory, store) = store_with(vault());

        let result = save_candidate(&store, &change("", "secret-travail", "nouveau")).unwrap();

        assert_eq!(result.action, CandidateAction::Update);
        assert_eq!(result.label.as_deref(), Some("GitHub travail"));
        let saved = store.lock().unwrap().load().unwrap();
        assert!(!saved.contains_key("Remplissage automatique"));
        assert_eq!(saved["Personnel"].len(), 4);
        assert_eq!(saved["Personnel"][1].mdp, "nouveau");
        assert_eq!(saved["Personnel"][0].mdp, "secret-principal");
    }

    #[test]
    fn password_change_only_touches_the_account_named_by_the_username() {
        let (_directory, store) = store_with(vault());

        save_candidate(&store, &change("LEA@work.fr ", "", "nouveau")).unwrap();

        let saved = store.lock().unwrap().load().unwrap();
        assert_eq!(saved["Personnel"][0].mdp, "secret-principal");
        assert_eq!(saved["Personnel"][1].mdp, "nouveau");
    }

    #[test]
    fn conflicting_or_ambiguous_password_changes_are_refused() {
        let mut categories = vault();
        // L’identifiant désigne un compte, l’ancien mot de passe un autre.
        assert!(resolve_candidate(
            &categories,
            &change("lea@example.fr", "secret-travail", "nouveau")
        )
        .is_err());

        // Deux comptes partagent l’ancien mot de passe et aucun identifiant n’est connu.
        categories.get_mut("Personnel").unwrap()[1].mdp = "secret-principal".into();
        assert!(
            resolve_candidate(&categories, &change("", "secret-principal", "nouveau")).is_err()
        );
        // Ancien mot de passe inconnu et aucun identifiant : rien à créer.
        assert!(resolve_candidate(&categories, &change("", "inconnu", "nouveau")).is_err());
    }

    #[test]
    fn an_entry_saved_without_address_is_matched_by_its_name_and_username() {
        let categories = BTreeMap::from([(
            "Perso".to_string(),
            vec![
                PasswordEntry {
                    plateforme: "Epic Games Launcher".into(),
                    email: "lea@example.fr".into(),
                    mdp: "ancien".into(),
                    ..PasswordEntry::default()
                },
                PasswordEntry {
                    plateforme: "Epic Games second".into(),
                    email: "autre@example.fr".into(),
                    mdp: "ancien".into(),
                    ..PasswordEntry::default()
                },
            ],
        )]);
        let (_directory, store) = store_with(categories);
        let candidate = CredentialCandidate {
            origin: "https://store.epicgames.com".into(),
            username: "lea@example.fr".into(),
            password: "nouveau".into(),
            ..CredentialCandidate::default()
        };

        assert_eq!(
            save_candidate(&store, &candidate).unwrap().action,
            CandidateAction::Update
        );
        let saved = store.lock().unwrap().load().unwrap();
        assert!(!saved.contains_key("Remplissage automatique"));
        assert_eq!(saved["Perso"][0].mdp, "nouveau");
        assert_eq!(saved["Perso"][0].site, "https://store.epicgames.com/");
        assert_eq!(saved["Perso"][1].mdp, "ancien");

        // Un autre identifiant reste un nouveau compte.
        let other = CredentialCandidate {
            username: "nouveau@example.fr".into(),
            ..candidate
        };
        assert_eq!(
            save_candidate(&store, &other).unwrap().action,
            CandidateAction::Save
        );
    }
}

#[cfg(test)]
mod handshake_tests {
    use std::sync::{Arc, Mutex};

    use data_encoding::HEXLOWER;
    use tempfile::tempdir;

    use super::{sign, AutofillRuntime};
    use crate::store::PasswordStore;

    fn runtime() -> (tempfile::TempDir, AutofillRuntime) {
        let dir = tempdir().unwrap();
        let store = PasswordStore::new(
            dir.path().join("passwords.json"),
            dir.path().join("secret.key"),
            dir.path().join("auth.json"),
        );
        let runtime =
            AutofillRuntime::new(dir.path().join("autofill.json"), Arc::new(Mutex::new(store)));
        (dir, runtime)
    }

    fn client_signature(token: &str, nonce: &str, route: &str, body: &str) -> String {
        HEXLOWER.encode(&sign(
            token,
            &format!("clave-client-v1|{nonce}|{route}|{body}"),
        ))
    }

    #[test]
    fn disabled_autofill_never_answers_the_handshake() {
        let (_dir, runtime) = runtime();
        assert!(runtime.hello(&"c".repeat(32)).is_none());
    }

    #[test]
    fn handshake_proves_knowledge_of_the_token_without_sending_it() {
        let (_dir, runtime) = runtime();
        let token = runtime.set_enabled(true).unwrap().token;
        let client = "c".repeat(32);
        let hello = runtime.hello(&client).unwrap();
        assert_eq!(
            hello.proof,
            HEXLOWER.encode(&sign(
                &token,
                &format!("clave-server-v1|{client}|{}", hello.server_nonce)
            ))
        );
        assert!(!hello.proof.contains(&token));
        assert!(runtime.hello("trop-court").is_none());
    }

    #[test]
    fn signed_requests_are_bound_to_route_body_and_single_use() {
        let (_dir, runtime) = runtime();
        let token = runtime.set_enabled(true).unwrap().token;
        let body = r#"{"origin":"https://github.com"}"#;

        let first = runtime.hello(&"a".repeat(32)).unwrap().server_nonce;
        let wrong_route = client_signature(&token, &first, "/v1/credential", body);
        assert!(!runtime.verify(&first, "/v1/matches", body, &wrong_route));
        // Le défi est consommé même après un échec.
        let right = client_signature(&token, &first, "/v1/matches", body);
        assert!(!runtime.verify(&first, "/v1/matches", body, &right));

        let second = runtime.hello(&"b".repeat(32)).unwrap().server_nonce;
        let signature = client_signature(&token, &second, "/v1/matches", body);
        assert!(!runtime.verify(&second, "/v1/matches", "{}", &signature));
        let third = runtime.hello(&"d".repeat(32)).unwrap().server_nonce;
        let signature = client_signature(&token, &third, "/v1/matches", body);
        assert!(runtime.verify(&third, "/v1/matches", body, &signature));
        assert!(!runtime.verify(&third, "/v1/matches", body, &signature));

        let forged = client_signature("autre-jeton", &runtime.hello(&"e".repeat(32)).unwrap().server_nonce, "/v1/matches", body);
        assert!(!runtime.verify("inconnu", "/v1/matches", body, &forged));
    }
}
