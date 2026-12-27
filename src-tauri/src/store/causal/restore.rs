//! Restauration explicite. La jointure reste l’autorité pour les suppressions,
//! les espaces, les liens, l’historique, les incarnations et la corbeille.
use super::*;

impl Ledger {
    pub(in crate::store) fn restore(
        current: &VaultState,
        backup: &VaultState,
    ) -> Result<VaultState> {
        let joined = Self::merge(current, backup)?;
        let ledger = joined.causal.as_ref().ok_or(INVALID)?;
        let old = backup.causal.as_ref().ok_or(INVALID)?;
        let values: BTreeMap<_, _> = backup
            .categories
            .values()
            .flatten()
            .map(|entry| (&entry.lineage, entry))
            .collect();
        let mut result = joined.clone();
        for (category, entries) in &mut result.categories {
            for (index, entry) in entries.iter_mut().enumerate() {
                let Some(source) = values.get(&entry.lineage) else {
                    continue;
                };
                let now = &ledger.rows[&entry.lineage];
                let then = &old.rows[&entry.lineage];
                // Une valeur ne peut pas passer à un autre compte, site ou
                // cycle de vie, même si le libellé est redevenu identique.
                if now.life.event != then.life.event
                    || ["site", "email", "plateforme"]
                        .iter()
                        .any(|k| now.fields[*k].event != then.fields[*k].event)
                {
                    continue;
                }
                let previous = entry.clone();
                let eligible = |name: &str| {
                    let field = &now.fields[name];
                    field.live()
                        && then.fields[name].live()
                        && field.removed == then.fields[name].removed
                        && field.event.observes(&then.fields[name].event)
                };
                // Ne jamais réintroduire un champ effacé ni effacer une
                // valeur créée depuis la copie. Conserver les ajouts concurrents.
                for (field, target, saved) in [
                    ("mdp", &mut entry.mdp, &source.mdp),
                    ("notes", &mut entry.notes, &source.notes),
                    ("totp_secret", &mut entry.totp_secret, &source.totp_secret),
                ] {
                    if !saved.is_empty() && !target.is_empty() && eligible(field) {
                        target.clone_from(saved);
                    }
                }
                if entry != &previous {
                    entry.updated_at = PasswordStore::now();
                    result.history.push(ActivityRecord {
                        id: PasswordStore::new_lineage(),
                        categorie: category.clone(),
                        action: "modification".into(),
                        entry: previous,
                        timestamp: entry.updated_at,
                        entry_index: index,
                    });
                }
            }
        }
        // Émettre un successeur de la jointure, même pour deux contenus identiques.
        Self::record(&joined, &mut result, None, &BTreeSet::new())?;
        Ok(result)
    }
}
