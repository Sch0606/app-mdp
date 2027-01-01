use super::{PasswordEntry, PasswordStore};
use zeroize::{Zeroize, Zeroizing};

const SITE: &str = "https://portail.clave.fr";
const FAILED: &str = "La fiche Clave n’a pas pu être mise à jour. Vérifiez le coffre.";
const CONFLICT: &str = "Plusieurs fiches correspondent à ce compte. Vérifiez vos accès Clave.";

pub(crate) enum ClaveChange {
    Create(Zeroizing<String>),
    Password(Zeroizing<String>),
    Email(String),
    DisableTotp,
}

impl PasswordStore {
    /// Seule l’inscription volontaire peut créer un accès. Un changement de
    /// compte modifie uniquement le champ confirmé dans une fiche unique.
    pub(crate) fn save_clave_access(
        &self,
        email: &str,
        change: &ClaveChange,
    ) -> Result<bool, String> {
        self.require_unlocked().map_err(|_| FAILED)?;
        let state = self.load_state().map_err(|_| FAILED)?;
        let mut target = None;
        for (category, entries) in &state.categories {
            for (index, entry) in entries.iter().enumerate() {
                if !entry.plateforme.trim().eq_ignore_ascii_case("Clave") {
                    continue;
                }
                let address = entry.email.trim();
                if !address.eq_ignore_ascii_case(email) {
                    if matches!(change, ClaveChange::Email(next) if address.eq_ignore_ascii_case(next))
                    {
                        return Err(CONFLICT.into());
                    }
                    continue;
                }
                if matches!(change, ClaveChange::Create(_)) {
                    return Ok(false);
                }
                let site = entry.site.trim().trim_end_matches('/');
                if !matches!(
                    site,
                    "" | SITE | "https://clave.fr" | "https://www.clave.fr"
                ) {
                    return Err("Le site de cette fiche ne correspond pas à Clave.".into());
                }
                if target.is_some() {
                    return Err(CONFLICT.into());
                }
                target = Some((category.clone(), index));
            }
        }
        if let ClaveChange::Create(password) = change {
            drop(state);
            self.add_password(
                "Personnel".into(),
                PasswordEntry {
                    plateforme: "Clave".into(),
                    email: email.into(),
                    mdp: password.to_string(),
                    site: SITE.into(),
                    ..Default::default()
                },
            )
            .map_err(|_| FAILED)?;
            return Ok(true);
        }
        let Some((category, index)) = target else {
            return Ok(false);
        };
        let mut entry = state.categories[&category][index].clone();
        match change {
            ClaveChange::Email(next) if entry.email != *next => entry.email.clone_from(next),
            ClaveChange::Password(next) if entry.mdp != next.as_str() => {
                entry.mdp.zeroize();
                entry.mdp.push_str(next);
            }
            ClaveChange::DisableTotp if !entry.totp_secret.is_empty() => {
                entry.totp_secret.zeroize()
            }
            _ => {
                entry.wipe();
                return Ok(false);
            }
        }
        self.save_edit(state, category, index, entry)
            .map_err(|_| FAILED)?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn unlocked(path: &std::path::Path) -> PasswordStore {
        let mut store = PasswordStore::new(path.join("data"), path.join("key"), path.join("auth"));
        store
            .setup_master_password("mot-de-passe-de-test".into())
            .unwrap();
        store
    }

    const EMAIL: &str = "compte@example.invalid";
    const KEY: &str = "JBSWY3DPEHPK3PXP";

    fn create() -> ClaveChange {
        ClaveChange::Create(Zeroizing::new("mot de passe fictif".into()))
    }

    #[test]
    fn confirmed_changes_follow_the_same_entry_and_preserve_unrelated_data() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked(dir.path());
        assert_eq!(store.save_clave_access(EMAIL, &create()), Ok(true));
        assert_eq!(store.save_clave_access(EMAIL, &create()), Ok(false));
        let mut existing = store.load().unwrap()["Personnel"][0].clone();
        assert_eq!(existing.plateforme, "Clave");
        assert_eq!(existing.site, SITE);
        assert!(existing.mdp == "mot de passe fictif" && existing.totp_secret.is_empty());
        existing.notes = "Conserver".into();
        existing.tags = vec!["Mes accès".into()];
        existing.totp_secret = KEY.into();
        let lineage = existing.lineage.clone();
        store
            .update_password("Personnel".into(), 0, existing)
            .unwrap();
        store
            .save_clave_access("autre@example.invalid", &create())
            .unwrap();

        let next = "nouveau@example.invalid";
        let password = ClaveChange::Password(Zeroizing::new("autre mot de passe".into()));
        assert!(store
            .save_clave_access("Compte@example.invalid", &ClaveChange::Email(next.into()))
            .unwrap());
        assert!(!store.save_clave_access(EMAIL, &password).unwrap());
        assert!(store.save_clave_access(next, &password).unwrap());
        let before = store.load().unwrap();
        let updated = &before["Personnel"][0];
        assert!(
            updated.email == next
                && updated.mdp == "autre mot de passe"
                && updated.totp_secret == KEY
        );

        assert!(store
            .save_clave_access(next, &ClaveChange::DisableTotp)
            .unwrap());
        assert!(!store
            .save_clave_access(next, &ClaveChange::DisableTotp)
            .unwrap());
        let data = store.load().unwrap();
        let entries = &data["Personnel"];
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].lineage, lineage);
        assert_eq!(entries[0].tags, ["mes-accès"]);
        assert_eq!(entries[0].notes, "Conserver");
        assert!(
            entries[0].email == next
                && entries[0].mdp == "autre mot de passe"
                && entries[0].totp_secret.is_empty()
        );
        assert!(
            entries[1].email == "autre@example.invalid" && entries[1].mdp == "mot de passe fictif"
        );
    }

    #[test]
    fn changes_never_create_entries_or_replace_ambiguous_or_foreign_targets() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = unlocked(dir.path());
        let password = ClaveChange::Password(Zeroizing::new("nouveau".into()));
        assert!(!store.save_clave_access(EMAIL, &password).unwrap());
        assert!(!store
            .save_clave_access(EMAIL, &ClaveChange::DisableTotp)
            .unwrap());
        store.save_clave_access(EMAIL, &create()).unwrap();
        store
            .save_clave_access("autre@example.invalid", &create())
            .unwrap();
        assert!(store
            .save_clave_access(EMAIL, &ClaveChange::Email("autre@example.invalid".into()))
            .is_err());
        let mut entry = store.load().unwrap()["Personnel"][0].clone();
        store.add_password("Travail".into(), entry.clone()).unwrap();
        assert!(store.save_clave_access(EMAIL, &password).is_err());
        assert!(store.load().unwrap()["Personnel"][0].mdp == "mot de passe fictif");
        entry.site = "https://autre.example.invalid".into();
        entry.email = "tiers@example.invalid".into();
        store.add_password("Travail".into(), entry).unwrap();
        assert!(store
            .save_clave_access("tiers@example.invalid", &password)
            .is_err());
        store.lock();
        assert!(store.save_clave_access(EMAIL, &create()).is_err());
    }
}
