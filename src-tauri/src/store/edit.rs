use super::{
    normalize_tags,
    offline::{Change, EntryMerge, Field},
    PasswordEntry, PasswordStore, StoreError,
};
use crate::vault_view::Target;
// Deux propositions sur une même installation ne sont pas deux appareils.
// Le brouillon ne peut remplacer une valeur qu'il n'a jamais observée.
fn automatic(mut merge: EntryMerge) -> Result<PasswordEntry, StoreError> {
    for field in [
        Field::Title,
        Field::Login,
        Field::Password,
        Field::Notes,
        Field::Totp,
        Field::Icon,
    ] {
        if merge.has_conflict(field) {
            merge
                .choose(field, false)
                .map_err(|_| StoreError::EditConflict)?;
        }
    }
    merge
        .result()
        .map_err(|_| StoreError::EditConflict)?
        .ok_or(StoreError::StaleEntry)
}

#[cfg(test)]
mod tests;

impl PasswordStore {
    /// La référence actuelle autorise l’écriture. Celle du brouillon permet
    /// uniquement de retrouver sa base. Les deux portent sur le même état
    /// déchiffré sous le verrou du magasin, y compris lors de l’enregistrement.
    pub(crate) fn edit_selected(
        &self,
        target: Target,
        original: Option<&str>,
        edit: impl FnOnce(&PasswordEntry) -> PasswordEntry,
    ) -> Result<(), StoreError> {
        if target.reference.len() != 43 || original.is_some_and(|r| r.len() != 43) {
            return Err(StoreError::StaleEntry);
        }
        let state = self.load_state()?;
        let current = state
            .categories
            .get(&target.categorie)
            .and_then(|rows| rows.get(target.index))
            .filter(|row| target.matches(self, row, &target.reference))
            .ok_or(StoreError::StaleEntry)?;
        self.require_unlocked()?;
        let Some(reference) = original else {
            let entry = edit(current);
            return self.save_edit(state, target.categorie, target.index, entry);
        };

        // Une seule édition concurrente vérifiable. Ne jamais deviner une
        // base à partir d’une date, d’un site ou d’une ancienne restauration.
        if current.lineage.is_empty()
            || state
                .categories
                .values()
                .flatten()
                .filter(|row| row.lineage == current.lineage)
                .count()
                != 1
        {
            return Err(StoreError::StaleEntry);
        }
        let previous = state
            .history
            .iter()
            .rev()
            .find(|record| record.entry.lineage == current.lineage)
            .filter(|record| {
                record.action == "modification"
                    && record.categorie == target.categorie
                    && record.entry_index == target.index
                    && target.matches(self, &record.entry, reference)
            })
            .ok_or(StoreError::StaleEntry)?;
        let base = &previous.entry;
        // Les secrets omis dans le formulaire représentent la valeur de
        // départ. Ils ne constituent pas une nouvelle écriture du secret.
        let mut draft = edit(base);
        draft.lineage.clone_from(&base.lineage);
        draft.created_at = base.created_at;
        draft.updated_at = base.updated_at;
        draft.last_accessed = base.last_accessed;
        draft.favorite = base.favorite;
        draft.tags = normalize_tags(&draft.tags);
        // Ne pas rattacher automatiquement les secrets à une autre origine.
        // Un renommage du catalogue n’a pas d’identité durable en v4/v5.
        if current.site != base.site
            || draft.site != base.site
            || base.tags.iter().any(|tag| !state.tags.contains(tag))
        {
            draft.wipe();
            return Err(StoreError::EditConflict);
        }
        let comparison = EntryMerge::prepare(base, Change::Edit(current), Change::Edit(&draft));
        draft.wipe();
        let merged = automatic(comparison.map_err(|_| StoreError::EditConflict)?)?;
        self.require_unlocked()?;
        self.save_edit(state, target.categorie, target.index, merged)
    }
}
