//! Première association de deux coffres indépendants. Conserver les versions
//! des champs, y compris les suppressions, sans confondre deux accès homonymes.
use super::*;

impl Ledger {
    pub(in crate::store) fn associate(
        local: &VaultState,
        remote: &VaultState,
    ) -> Result<VaultState> {
        let other = remote.causal.as_ref().ok_or(INVALID)?;
        let ours = local.causal.as_ref().ok_or(INVALID)?;
        // Des auteurs ou des objets de catalogue communs ne sont pas deux
        // historiques indépendants. Ne jamais interpréter l’un comme le
        // successeur de l’autre sur la seule foi d’un numéro de version.
        if ours.space == other.space
            || ours.author == other.author
            || ours.clock.contains_key(&other.author)
            || other.clock.contains_key(&ours.author)
            || ours.clock.keys().any(|id| other.clock.contains_key(id))
            || ours
                .categories
                .keys()
                .any(|id| other.categories.contains_key(id))
            || ours.tags.keys().any(|id| other.tags.contains_key(id))
        {
            return Err(INVALID);
        }
        let groups: BTreeSet<_> = other
            .retired_groups
            .iter()
            .chain(remote.trashed_categories.iter().map(|g| &g.id))
            .collect();
        if ours
            .retired_groups
            .iter()
            .chain(local.trashed_categories.iter().map(|g| &g.id))
            .any(|id| groups.contains(id))
        {
            return Err(INVALID);
        }
        let mut branch = local.clone();
        branch
            .causal
            .as_mut()
            .ok_or(INVALID)?
            .space
            .clone_from(&other.space);
        branch.separate_entries(remote)?;
        branch.separate_categories(remote)?;
        branch.separate_tags(remote)?;
        Self::merge(&branch, remote)
    }
}

impl VaultState {
    // Lors de l’association, réserver les noms du premier ordinateur avant
    // que merge_catalog ne départage les homonymes par identifiant aléatoire.
    fn separate_tags(&mut self, remote: &Self) -> Result<()> {
        let mut names: BTreeSet<_> = self.tags.union(&remote.tags).cloned().collect();
        let mut renamed = BTreeMap::new();
        let ours = self.causal.as_mut().ok_or(INVALID)?;
        for label in ours.tags.values_mut().filter(|l| l.version.live()) {
            label.original = None;
            if !remote.tags.contains(&label.name) {
                continue;
            }
            let mut number = 2;
            let name = loop {
                let suffix = format!("-{number}");
                let prefix: String = label
                    .name
                    .chars()
                    .take(MAX_TAG_LENGTH - suffix.len())
                    .collect();
                let candidate = format!("{prefix}{suffix}");
                if names.insert(candidate.clone()) {
                    break candidate;
                }
                number += 1;
            };
            self.tags.remove(&label.name);
            self.tags.insert(name.clone());
            if let Some(color) = self.tag_colors.remove(&label.name) {
                self.tag_colors.insert(name.clone(), color);
            }
            renamed.insert(label.name.clone(), name.clone());
            label.name = name;
        }
        for entry in self.categories.values_mut().flatten() {
            for tag in &mut entry.tags {
                if let Some(name) = renamed.get(tag) {
                    tag.clone_from(name);
                }
            }
        }
        Ok(())
    }

    fn separate_entries(&mut self, remote: &Self) -> Result<()> {
        // Deux migrations d’une même ancienne sauvegarde peuvent avoir gardé
        // les mêmes filiations, même si les coffres ont ensuite divergé.
        let mut reserved = remote.reserved_lineages();
        let ids = self.reserved_lineages();
        let collisions: Vec<_> = ids.intersection(&reserved).cloned().collect();
        reserved.extend(ids);
        let mut replacements = BTreeMap::new();
        let ours = self.causal.as_mut().ok_or(INVALID)?;
        for id in collisions {
            let fresh = PasswordStore::fresh_lineage(&mut reserved);
            if let Some(row) = ours.rows.remove(&id) {
                ours.rows.insert(fresh.clone(), row);
            }
            if let Some(event) = ours.purged.remove(&id) {
                ours.purged.insert(fresh.clone(), event);
            }
            replacements.insert(id, fresh);
        }
        for entry in self
            .categories
            .values_mut()
            .flatten()
            .chain(self.trash.iter_mut().map(|item| &mut item.entry))
            .chain(self.history.iter_mut().map(|record| &mut record.entry))
        {
            if let Some(fresh) = replacements.get(&entry.lineage) {
                entry.lineage.clone_from(fresh);
            }
        }
        let mut history: BTreeSet<_> = remote.history.iter().map(|r| r.id.clone()).collect();
        for record in &mut self.history {
            if !history.insert(record.id.clone()) {
                record.id = PasswordStore::fresh_lineage(&mut history);
            }
        }
        Ok(())
    }

    fn separate_categories(&mut self, remote: &Self) -> Result<()> {
        // Réserver d’abord tous les noms, y compris les suffixes déjà choisis
        // par l’utilisateur. Le premier ordinateur garde ses libellés.
        let mut names: BTreeSet<_> = self
            .categories
            .keys()
            .chain(remote.categories.keys())
            .cloned()
            .collect();
        let mut renamed = BTreeMap::new();
        let ours = self.causal.as_mut().ok_or(INVALID)?;
        for label in ours.categories.values_mut().filter(|l| l.version.live()) {
            label.original = None;
            if !remote.categories.contains_key(&label.name) {
                continue;
            }
            let mut number = 2;
            let name = loop {
                let suffix = format!(" ({number})");
                let prefix: String = label.name.chars().take(60 - suffix.len()).collect();
                let candidate = format!("{prefix}{suffix}");
                if names.insert(candidate.clone()) {
                    break candidate;
                }
                number += 1;
            };
            let entries = self.categories.remove(&label.name).ok_or(INVALID)?;
            self.categories.insert(name.clone(), entries);
            renamed.insert(label.name.clone(), name.clone());
            label.name = name;
        }
        // Une catégorie supprimée en bloc est indépendante de son homonyme.
        let mut grouped = BTreeSet::new();
        for item in &mut self.trash {
            if item.group.is_some() {
                grouped.insert(&item.entry.lineage);
            } else if let Some(name) = renamed.get(&item.categorie) {
                item.categorie.clone_from(name);
            }
        }
        for record in &mut self.history {
            if !grouped.contains(&record.entry.lineage) {
                if let Some(name) = renamed.get(&record.categorie) {
                    record.categorie.clone_from(name);
                }
            }
        }
        Ok(())
    }
}
