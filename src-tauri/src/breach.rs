//! Vérification des fuites via l'API « Pwned Passwords » de Have I Been Pwned.
//!
//! k-anonymat : chaque mot de passe est haché en SHA-1 sur l'appareil et seuls les
//! 5 premiers caractères hexadécimaux du hachage sont envoyés. L'API renvoie tous
//! les suffixes connus pour ce préfixe et la comparaison se fait localement.
//! Ni le mot de passe ni son hachage complet ne quittent l'appareil.

use std::{collections::HashMap, sync::Mutex, time::Duration};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::{
    unix_seconds,
    vault_view::{reference, Scoped},
    AppState,
};

const RANGE_ENDPOINT: &str = "https://api.pwnedpasswords.com/range/";
const PREFIX_LENGTH: usize = 5;
const MAX_AGE: u64 = 24 * 60 * 60;
const INVALID_RANGE: &str = "Réponse illisible de Have I Been Pwned.";

type RangeMap = HashMap<String, u64>;
pub(crate) type Cache = HashMap<String, Verdict>;

#[derive(Clone, Copy, Serialize, Deserialize)]
pub(crate) struct Verdict {
    count: u64,
    checked_at: u64,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Cache,
    Check,
    Refresh,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CompromisedEntry {
    pub reference: String,
    pub count: u64,
}

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BreachReport {
    pub compromised: Vec<CompromisedEntry>,
    pub checked: usize,
    pub missing: usize,
    pub requests: usize,
    pub checked_at: Option<u64>,
    pub expires_at: Option<u64>,
    pub cache_write_failed: bool,
}

pub fn sha1_hex_upper(password: &str) -> String {
    let digest = Sha1::digest(password.as_bytes());
    digest.iter().map(|byte| format!("{byte:02X}")).collect()
}

/// Une réponse vide ou invalide ne doit jamais devenir un résultat négatif en cache.
fn parse_range(body: &str) -> Result<RangeMap, String> {
    let mut range = RangeMap::new();
    for line in body.lines().filter(|line| !line.trim().is_empty()) {
        let (suffix, count) = line.trim().split_once(':').ok_or(INVALID_RANGE)?;
        if suffix.len() != 40 - PREFIX_LENGTH || !suffix.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(INVALID_RANGE.into());
        }
        let count = count.parse::<u64>().map_err(|_| INVALID_RANGE)?;
        if count > 0 {
            range.insert(suffix.to_ascii_uppercase(), count);
        }
    }
    if range.is_empty() {
        return Err(INVALID_RANGE.into());
    }
    Ok(range)
}

struct PasswordCheck {
    hash: Zeroizing<String>,
    references: Vec<String>,
}

// L’index est propre au coffre. Ni les préfixes HIBP, ni les empreintes SHA-1,
// ni les références de session ne sont inscrits dans le fichier de cache.
fn prepare(data: Scoped, view_key: &[u8], index_key: &[u8]) -> HashMap<String, PasswordCheck> {
    let mut passwords = HashMap::new();
    for (category, entries) in &data.0 {
        for (index, entry) in entries
            .iter()
            .enumerate()
            .filter(|(_, e)| !e.mdp.is_empty())
        {
            let mut mac = Hmac::<Sha256>::new_from_slice(index_key).expect("clé HMAC valide");
            mac.update(entry.mdp.as_bytes());
            let tag = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
            let check = passwords.entry(tag).or_insert_with(|| PasswordCheck {
                hash: Zeroizing::new(sha1_hex_upper(&entry.mdp)),
                references: Vec::new(),
            });
            check
                .references
                .push(reference(view_key, category, index, entry));
        }
    }
    passwords
}

fn check_passwords(
    passwords: HashMap<String, PasswordCheck>,
    cache: &mut Cache,
    mode: Mode,
    now: u64,
    mut fetch: impl FnMut(&str) -> Result<RangeMap, String>,
) -> Result<BreachReport, String> {
    cache.retain(|tag, verdict| {
        passwords.contains_key(tag)
            && now
                .checked_sub(verdict.checked_at)
                .is_some_and(|age| age < MAX_AGE)
    });
    let mut report = BreachReport::default();
    let mut pending: Vec<_> = passwords
        .iter()
        .filter(|(tag, _)| mode == Mode::Refresh || !cache.contains_key(*tag))
        .collect();
    if mode == Mode::Cache {
        report.missing = pending.len();
        pending.clear();
    }
    pending.sort_unstable_by_key(|(_, check)| &check.hash[..PREFIX_LENGTH]);
    for group in pending.chunk_by(|a, b| a.1.hash[..PREFIX_LENGTH] == b.1.hash[..PREFIX_LENGTH]) {
        let range = fetch(&group[0].1.hash[..PREFIX_LENGTH])?;
        report.requests += 1;
        for &(tag, check) in group {
            let count = range
                .get(&check.hash[PREFIX_LENGTH..])
                .copied()
                .unwrap_or(0);
            cache.insert(
                tag.clone(),
                Verdict {
                    count,
                    checked_at: now,
                },
            );
        }
    }
    for (tag, check) in passwords {
        let Some(&Verdict { count, checked_at }) = cache.get(&tag) else {
            continue;
        };
        report.checked += 1;
        report.checked_at = Some(report.checked_at.unwrap_or(checked_at).min(checked_at));
        if count > 0 {
            report.compromised.extend(
                check
                    .references
                    .into_iter()
                    .map(|reference| CompromisedEntry { reference, count }),
            );
        }
    }
    report.expires_at = report.checked_at.map(|t| t + MAX_AGE);
    Ok(report)
}

pub(super) fn check(state: &AppState, epoch: u64, mode: Mode) -> Result<BreachReport, String> {
    let client = std::cell::OnceCell::new();
    check_with(state, epoch, mode, |prefix| {
        let client = client
            .get_or_init(http_client)
            .as_ref()
            .map_err(Clone::clone)?;
        fetch_range(client, prefix)
    })
}

fn check_with(
    state: &AppState,
    epoch: u64,
    mode: Mode,
    mut fetch: impl FnMut(&str) -> Result<RangeMap, String>,
) -> Result<BreachReport, String> {
    // Un seul coffre par processus. En revenant dans Santé pendant une vérification,
    // relire son résultat dès qu’elle se termine, sans bloquer le verrouillage.
    static SCAN: Mutex<()> = Mutex::new(());
    let _scan = SCAN.lock().map_err(|_| "Vérification indisponible.")?;
    let (passwords, mut cache) = {
        let (data, view_key, index_key, cache) = {
            let store = state.active_session(epoch)?;
            let key = store.breach_index_key().map_err(|e| e.to_string())?;
            let data = Scoped(store.load().map_err(|e| e.to_string())?);
            (
                data,
                store.view_key.clone(),
                key,
                store.load_breach_cache().unwrap_or_default(),
            )
        };
        (prepare(data, &view_key[..], &index_key[..]), cache)
    };
    let initial_size = cache.len();
    let mut fetched = false;
    let result = check_passwords(passwords, &mut cache, mode, unix_seconds()?, |prefix| {
        drop(state.active_session(epoch)?);
        let range = fetch(prefix)?;
        fetched = true;
        Ok(range)
    });
    let store = state.active_session(epoch)?;
    // Sauver aussi les plages réussies si le réseau s’interrompt en cours de route.
    let changed = initial_size != cache.len() || fetched;
    let failed = changed && store.save_breach_cache(&cache).is_err();
    let mut report = result?;
    report.cache_write_failed = failed;
    Ok(report)
}

fn http_client() -> Result<reqwest::blocking::Client, String> {
    crate::pq_tls::client_builder()
        .timeout(Duration::from_secs(8))
        .user_agent("Clave-password-manager")
        .build()
        .map_err(|_| "Le service de vérification est indisponible.".to_string())
}

fn fetch_range(client: &reqwest::blocking::Client, prefix: &str) -> Result<RangeMap, String> {
    if prefix.len() != PREFIX_LENGTH || !prefix.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Préfixe de hachage invalide.".to_string());
    }
    let response = client
        .get(format!("{RANGE_ENDPOINT}{prefix}"))
        // Le remplissage masque la taille réelle de la réponse sur le réseau.
        .header("Add-Padding", "true")
        .send()
        .map_err(|_| {
            "Impossible de joindre Have I Been Pwned. Vérifiez la connexion.".to_string()
        })?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(format!(
            "Have I Been Pwned a répondu avec l’erreur {}.",
            response.status().as_u16()
        ));
    }
    let body = crate::safe_fetch::read_limited(response, 2 * 1024 * 1024)
        .map_err(|_| "Réponse illisible de Have I Been Pwned.".to_string())?;
    parse_range(std::str::from_utf8(&body).map_err(|_| INVALID_RANGE)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{CategoryMap, PasswordEntry, PasswordStore};
    use std::sync::Arc;

    fn entry(mdp: &str) -> PasswordEntry {
        PasswordEntry {
            plateforme: "Service".into(),
            mdp: mdp.into(),
            ..Default::default()
        }
    }

    #[test]
    fn sha1_matches_the_reference_hash() {
        assert_eq!(
            sha1_hex_upper("password"),
            "5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8"
        );
    }

    #[test]
    fn parse_range_ignores_padding_but_rejects_unreliable_results() {
        let range = parse_range("1E4C9B93F3F0682250B6CF8331B7EE68FD8:3861493\r\n00000000000000000000000000000000000:0\n").unwrap();
        assert_eq!(range.len(), 1);
        assert_eq!(range["1E4C9B93F3F0682250B6CF8331B7EE68FD8"], 3_861_493);
        for invalid in [
            "",
            "<html>",
            "ABC:2",
            "00000000000000000000000000000000000:0",
            "1E4C9B93F3F0682250B6CF8331B7EE68FD8:42\nabcdef",
        ] {
            assert!(parse_range(invalid).is_err());
        }
    }

    fn lookup(prefix: &str) -> Result<RangeMap, String> {
        assert_eq!(prefix.len(), 5);
        if prefix == "5BAA6" {
            parse_range("1E4C9B93F3F0682250B6CF8331B7EE68FD8:42")
        } else {
            Ok(RangeMap::new())
        }
    }

    #[test]
    fn only_prefixes_are_sent_and_matches_are_local() {
        let mut categories = CategoryMap::new();
        categories.insert(
            "Perso".into(),
            vec![
                entry("password"),
                entry("Unique-Et-Long-2026!"),
                entry("password"),
            ],
        );
        categories.insert("Pro".into(), vec![entry(""), entry("password")]);

        let mut requested = Vec::new();
        let passwords = prepare(Scoped(categories), b"vue", b"index");
        let report = check_passwords(passwords, &mut Cache::new(), Mode::Check, 100, |prefix| {
            requested.push(prefix.to_string());
            lookup(prefix)
        })
        .unwrap();

        assert!(requested.iter().all(|prefix| prefix.len() == 5));
        assert_eq!(requested.iter().filter(|p| *p == "5BAA6").count(), 1);
        assert_eq!(report.checked, 2);
        assert_eq!(
            report.compromised,
            [("Perso", 0), ("Perso", 2), ("Pro", 1)].map(|(category, index)| CompromisedEntry {
                reference: reference(b"vue", category, index, &entry("password")),
                count: 42
            })
        );
    }

    fn passwords(values: &[&str]) -> HashMap<String, PasswordCheck> {
        prepare(
            Scoped(CategoryMap::from([(
                "Test".into(),
                values.iter().map(|p| entry(p)).collect(),
            )])),
            b"vue",
            b"index",
        )
    }

    #[test]
    fn reuses_positive_and_negative_results_and_only_fetches_changed_passwords() {
        let mut cache = Cache::new();
        let initial = || passwords(&["password", "unique"]);
        let cold = check_passwords(initial(), &mut cache, Mode::Cache, 100, |_| panic!()).unwrap();
        assert_eq!((cold.checked, cold.missing), (0, 2));
        let first = check_passwords(initial(), &mut cache, Mode::Check, 100, lookup).unwrap();
        assert_eq!((first.checked, first.requests), (2, 2));
        let moved = passwords(&["unique", "password", "password"]);
        let warm = check_passwords(moved, &mut cache, Mode::Check, 101, |_| panic!()).unwrap();
        assert_eq!(
            (warm.checked, warm.requests, warm.compromised.len()),
            (2, 0, 2)
        );
        assert_eq!(
            warm.compromised[0].reference,
            reference(b"vue", "Test", 1, &entry("password"))
        );
        let changed = || passwords(&["unique", "nouveau"]);
        let partial =
            check_passwords(changed(), &mut cache, Mode::Cache, 102, |_| panic!()).unwrap();
        assert_eq!((partial.checked, partial.missing, cache.len()), (1, 1, 1));
        assert!(partial.compromised.is_empty());
        let updated = check_passwords(changed(), &mut cache, Mode::Check, 103, lookup).unwrap();
        assert_eq!((updated.requests, updated.checked_at), (1, Some(100)));
        let expired =
            check_passwords(changed(), &mut cache, Mode::Check, 100 + MAX_AGE, lookup).unwrap();
        assert_eq!(expired.requests, 1);
        let refreshed =
            check_passwords(changed(), &mut cache, Mode::Refresh, 101 + MAX_AGE, lookup).unwrap();
        assert_eq!(refreshed.requests, 2);
        let rollback =
            check_passwords(changed(), &mut cache, Mode::Cache, 100, |_| panic!()).unwrap();
        assert_eq!(rollback.missing, 2);
    }

    #[test]
    fn failures_are_not_cached_and_a_retry_resumes_the_scan() {
        let mut cache = Cache::new();
        let inputs = || passwords(&["password", "secret"]);
        let mut calls = 0;
        let error = check_passwords(inputs(), &mut cache, Mode::Check, 100, |prefix| {
            calls += 1;
            if calls == 1 {
                lookup(prefix)
            } else {
                Err("hors ligne".into())
            }
        })
        .unwrap_err();
        assert_eq!(error, "hors ligne");
        assert_eq!(cache.len(), 1);
        let report = check_passwords(inputs(), &mut cache, Mode::Check, 101, lookup).unwrap();
        assert_eq!((report.checked, report.requests), (2, 1));
    }

    #[test]
    fn encrypted_cache_survives_reopening_but_not_tampering_or_lock_during_scan() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault");
        let file = path.with_extension("breaches");
        let open = || {
            PasswordStore::new(
                path.clone(),
                dir.path().join("key"),
                dir.path().join("auth"),
            )
        };
        let mut store = open();
        let master = "test local de cache";
        store.setup_master_password(master.into()).unwrap();
        store
            .add_password("Test".into(), entry("password"))
            .unwrap();
        let state = AppState {
            store: Arc::new(Mutex::new(store)),
            gate: Default::default(),
            unlock_guard: Default::default(),
        };
        let epoch = state.epoch().unwrap();
        let first = check_with(&state, epoch, Mode::Check, lookup).unwrap();
        let raw = std::fs::read_to_string(&file).unwrap();
        for value in [
            "password",
            &sha1_hex_upper("password"),
            "checked_at",
            &first.compromised[0].reference,
        ] {
            assert!(!raw.contains(value));
        }
        let mut reopened = open();
        reopened.unlock(master.into()).unwrap();
        *state.store.lock().unwrap() = reopened;
        let epoch = state.epoch().unwrap();
        let second = check_with(&state, epoch, Mode::Check, |_| panic!()).unwrap();
        assert_eq!(second.compromised[0].count, 42);
        assert_ne!(
            first.compromised[0].reference,
            second.compromised[0].reference
        );
        std::fs::write(&file, "cache illisible").unwrap();
        let cold = check_with(&state, epoch, Mode::Cache, |_| panic!()).unwrap();
        assert_eq!(cold.missing, 1);
        assert!(check_with(&state, epoch, Mode::Check, |prefix| {
            state.store.try_lock().unwrap().lock();
            lookup(prefix)
        })
        .is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "cache illisible");
        assert!(check_with(&state, epoch, Mode::Cache, |_| panic!()).is_err());
    }
}
