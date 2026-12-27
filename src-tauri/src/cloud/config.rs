//! Même contrôle avant incorporation au binaire et à l’ouverture du client Auth.
pub fn is_publishable(key: &str) -> bool {
    key.strip_prefix("sb_publishable_").is_some_and(|suffix| {
        (16..=128).contains(&suffix.len())
            && suffix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    })
}
