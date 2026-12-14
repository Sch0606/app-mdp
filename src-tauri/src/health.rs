use crate::{
    autofill::normalized_host,
    store::PasswordEntry,
    vault_view::{reference, Scoped},
};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize)]
pub struct Indicator {
    level: &'static str,
    label: &'static str,
    score: u32,
    reused: bool,
    stale: bool,
}
#[derive(Serialize)]
struct Pair {
    keep: String,
    drop: String,
    domain: String,
    password_differs: bool,
    notes_differ: bool,
    totp_differs: bool,
}
#[derive(Serialize)]
pub struct Report {
    pub score: u32,
    alerts: u64,
    label: &'static str,
    pub indicators: HashMap<String, Indicator>,
    pairs: Vec<Pair>,
    truncated: bool,
}

fn strength(e: &PasswordEntry) -> u8 {
    if e.mdp.is_empty() {
        return 0;
    }
    let score = u8::from(zxcvbn::zxcvbn(&e.mdp, &[&e.plateforme, &e.email, &e.site]).score());
    let lower = zeroize::Zeroizing::new(e.mdp.to_lowercase());
    let predictable = [
        "password",
        "motdepasse",
        "azerty",
        "qwerty",
        "admin",
        "welcome",
        "bonjour",
        "iloveyou",
    ]
    .iter()
    .any(|s| lower.starts_with(s))
        || [
            "0123", "1234", "2345", "3456", "abcd", "bcde", "azerty", "qwerty", "asdf", "clave",
        ]
        .iter()
        .any(|s| lower.contains(s))
        || lower.as_bytes().windows(4).any(|s| {
            (s.starts_with(b"19") || s.starts_with(b"20")) && s[2..].iter().all(u8::is_ascii_digit)
        })
        || lower
            .chars()
            .zip(lower.chars().skip(1))
            .zip(lower.chars().skip(2))
            .any(|((a, b), c)| a == b && b == c);
    if predictable && score > 1 {
        score - 1
    } else {
        score
    }
}

pub fn analyze(
    data: Scoped,
    key: &[u8],
    now: u64,
    valid: impl Fn() -> Result<(), String>,
) -> Result<Report, String> {
    let mut counts = HashMap::new();
    for e in data.0.values().flatten().filter(|e| !e.mdp.is_empty()) {
        *counts.entry(e.mdp.as_str()).or_insert(0usize) += 1;
    }
    let mut groups: HashMap<(String, String), Vec<(&PasswordEntry, String)>> = HashMap::new();
    let mut indicators = HashMap::new();
    let mut truncated = false;
    let mut pairs = Vec::new();
    let (mut weak, mut reused, mut stale, mut sum) = (0u64, 0u64, 0u64, 0u64);
    for (category, entries) in &data.0 {
        for (index, e) in entries.iter().enumerate() {
            valid()?;
            let reference = reference(key, category, index, e);
            let (level, label, score) = match strength(e) {
                4 => ("very-strong", "Très fort", 100),
                3 => ("strong", "Fort", 78),
                2 => ("medium", "Moyen", 55),
                _ => ("weak", "Faible", if e.mdp.is_empty() { 0 } else { 24 }),
            };
            let duplicate = counts.get(e.mdp.as_str()).is_some_and(|&n| n > 1);
            let old = e.updated_at > 0 && now.saturating_sub(e.updated_at) > 90 * 86400;
            weak += u64::from(level == "weak");
            reused += u64::from(duplicate);
            stale += u64::from(old);
            sum += score as u64;
            indicators.insert(
                reference.clone(),
                Indicator {
                    level,
                    label,
                    score,
                    reused: duplicate,
                    stale: old,
                },
            );
            if !e.email.trim().is_empty() {
                if let Ok(domain) = normalized_host(&e.site) {
                    let group = groups
                        .entry((domain.clone(), e.email.trim().to_lowercase()))
                        .or_default();
                    for (prev, id) in group.iter() {
                        if pairs.len() >= 10000 {
                            truncated = true;
                            break;
                        }
                        let (keep, drop) = if e.updated_at > prev.updated_at {
                            (&reference, id)
                        } else {
                            (id, &reference)
                        };
                        pairs.push(Pair {
                            keep: keep.clone(),
                            drop: drop.clone(),
                            domain: domain.clone(),
                            password_differs: e.mdp != prev.mdp,
                            notes_differ: e.notes != prev.notes,
                            totp_differs: e.totp_secret != prev.totp_secret,
                        });
                    }
                    group.push((e, reference));
                }
            }
        }
    }
    let n = indicators.len() as u64;
    let round = |x: u64| (x + n / 2) / n.max(1);
    let score = if n == 0 {
        100
    } else {
        round(sum).saturating_sub(round(reused * 20) + round(stale * 15) + round(weak * 8)) as u32
    };
    let label = match score {
        90.. => "Très bon",
        75.. => "Bon",
        50.. => "Moyen",
        _ => "À renforcer",
    };
    valid()?;
    Ok(Report {
        alerts: weak + stale + reused,
        score,
        label,
        indicators,
        pairs,
        truncated,
    })
}
