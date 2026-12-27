//! Jointure d'instantanés complets issus de la même base. Aucun delta
//! incomplet ni export de sauvegarde ne passe par ce chemin.
use super::*;

fn merge_catalog(left: &Catalog, right: &Catalog) -> Result<Catalog> {
    let mut result = left.clone();
    for (id, other) in right {
        let Some(label) = result.get_mut(id) else {
            result.insert(id.clone(), other.clone());
            continue;
        };
        if label.version.event == other.version.event
            && label.original.as_ref().unwrap_or(&label.name)
                != other.original.as_ref().unwrap_or(&other.name)
        {
            return Err(INVALID);
        }
        if label.version.merge(&other.version)? {
            label.name.clone_from(&other.name);
            label.original.clone_from(&other.original);
        }
        label.color.merge(&other.color)?;
    }
    // Ne jamais écraser une catégorie homonyme par insertion dans CategoryMap.
    let mut used = BTreeSet::new();
    for (id, label) in result.iter_mut().filter(|(_, l)| l.version.live()) {
        if let Some(original) = label.original.take() {
            label.name = original;
        }
        if !used.insert(label.name.clone()) {
            let prefix: String = label.name.chars().take(22).collect();
            label.original = Some(label.name.clone());
            label.name = format!("{}-{}", prefix, &id[..8]);
            if !used.insert(label.name.clone()) {
                return Err(INVALID);
            }
        }
    }
    Ok(result)
}

fn color(state: &VaultState, id: &str) -> Option<TagColor> {
    let label = state.causal.as_ref()?.tags.get(id)?;
    state.tag_colors.get(&label.name).copied()
}

fn merge_active(
    row: &mut Row,
    other: &Row,
    entry: &mut PasswordEntry,
    incoming: &PasswordEntry,
) -> Result<()> {
    let left_site = row.fields["site"].event.clone();
    let right_site = other.fields["site"].event.clone();
    macro_rules! field {
        ($name:ident, $empty:expr) => {{
            let key = stringify!($name);
            let reg = row.fields.get_mut(key).ok_or(INVALID)?;
            let remote = &other.fields[key];
            if reg.event == remote.event && *$name != incoming.$name {
                return Err(INVALID);
            }
            // Une icône appartient à une incarnation précise du site, même
            // si un ancien domaine est saisi une deuxième fois.
            if key != "icon_url" || left_site == right_site {
                if reg.merge(remote)? {
                    $name.clone_from(&incoming.$name);
                }
                if !reg.live() {
                    *$name = Default::default();
                }
            }
        }};
    }
    properties!(&mut *entry, field);
    if left_site != right_site && row.fields["site"].event == right_site {
        row.fields
            .insert("icon_url".into(), other.fields["icon_url"].clone());
        entry.icon_url.clone_from(&incoming.icon_url);
    }
    if row
        .fields
        .get_mut("category")
        .ok_or(INVALID)?
        .merge(&other.fields["category"])?
    {
        row.category.clone_from(&other.category);
    }
    for (id, link) in &other.links {
        if let Some(local) = row.links.get_mut(id) {
            local.merge(link)?;
        } else {
            row.links.insert(id.clone(), link.clone());
        }
    }
    Ok(())
}

impl Ledger {
    pub(in crate::store) fn merge(left: &VaultState, right: &VaultState) -> Result<VaultState> {
        Self::validate(left)?;
        Self::validate(right)?;
        let a = left.causal.as_ref().ok_or(INVALID)?;
        let b = right.causal.as_ref().ok_or(INVALID)?;
        if a.space != b.space
            || b.clock.get(&a.author).copied().unwrap_or_default()
                > a.clock.get(&a.author).copied().unwrap_or_default()
        {
            return Err(INVALID);
        }
        if a.clock == b.clock {
            let mut same_frontier = b.clone();
            same_frontier.author.clone_from(&a.author);
            if &same_frontier != a {
                return Err(INVALID);
            }
        }
        let mut m = a.clone();
        join(&mut m.clock, &b.clock);
        m.tags = merge_catalog(&a.tags, &b.tags)?;
        m.categories = merge_catalog(&a.categories, &b.categories)?;
        m.retired_groups.extend(b.retired_groups.iter().cloned());
        for (id, op) in &b.purged {
            let old = m.purged.entry(id.clone()).or_insert_with(|| op.clone());
            if (&op.author, op.number) > (&old.author, old.number) {
                *old = op.clone();
            }
        }
        let mut out = VaultState::default();
        for (id, label) in &m.tags {
            if !label.version.live() {
                continue;
            }
            out.tags.insert(label.name.clone());
            let side = |catalog: &Catalog| {
                catalog
                    .get(id)
                    .is_some_and(|l| l.color.event == label.color.event)
            };
            let value = match (side(&a.tags), side(&b.tags)) {
                (true, true) if color(left, id) != color(right, id) => return Err(INVALID),
                (true, _) => color(left, id),
                (_, true) => color(right, id),
                _ => None,
            };
            if let Some(value) = value.filter(|_| label.color.live()) {
                out.tag_colors.insert(label.name.clone(), value);
            }
        }
        for label in m.categories.values().filter(|l| l.version.live()) {
            out.categories.insert(label.name.clone(), vec![]);
        }
        let mut groups = BTreeMap::new();
        for g in left
            .trashed_categories
            .iter()
            .chain(&right.trashed_categories)
        {
            if !m.retired_groups.contains(&g.id) {
                groups.insert(g.id.clone(), g.clone());
            }
        }
        let mut history: BTreeMap<String, ActivityRecord> = BTreeMap::new();
        for h in left.history.iter().chain(&right.history) {
            if m.purged.contains_key(&h.entry.lineage) {
                continue;
            }
            let old = history.entry(h.id.clone()).or_insert_with(|| h.clone());
            if old.entry != h.entry || old.action != h.action || old.timestamp != h.timestamp {
                return Err(INVALID);
            }
            if h.categorie < old.categorie {
                old.categorie.clone_from(&h.categorie);
            }
            old.entry_index = DETACHED_INDEX;
        }
        let (av, bv) = (active_entries(left), active_entries(right));
        let mut positions = BTreeMap::new();
        m.rows.clear();
        for id in a.rows.keys().chain(b.rows.keys()).collect::<BTreeSet<_>>() {
            if m.purged.contains_key(id) {
                continue;
            }
            let (x, y) = (a.rows.get(id), b.rows.get(id));
            let (mut row, take_right) = match (x, y) {
                (Some(x), Some(y)) => {
                    let mut life = x.life.clone();
                    let take = life.merge(&y.life)?;
                    let mut chosen = if take { y } else { x }.clone();
                    if x.life.event == y.life.event {
                        chosen.expired |= x.expired || y.expired;
                    }
                    chosen.life = life;
                    (chosen, take)
                }
                (Some(x), None) => (x.clone(), false),
                (None, Some(y)) => (y.clone(), true),
                _ => return Err(INVALID),
            };
            if row.life.live() {
                let mut e =
                    (*if take_right { bv.get(id) } else { av.get(id) }.ok_or(INVALID)?).clone();
                if let (Some(x), Some(y)) = (x, y) {
                    if x.life.event == y.life.event {
                        merge_active(&mut row, y, &mut e, bv[id])?;
                    }
                }
                let mut names = Vec::new();
                // Une suppression séquentielle conserve le marqueur de retrait
                // du lien. L’effacer ici republierait un index différent à
                // horloge identique. Un lien concurrent encore actif disparaît.
                row.links.retain(|tag, link| {
                    !link.live() || m.tags.get(tag).is_some_and(|t| t.version.live())
                });
                for (tag, link) in &row.links {
                    if link.live() {
                        names.push(m.tags[tag].name.clone());
                    }
                }
                e.tags = names;
                let label = m.categories.get(&row.category).ok_or(INVALID)?;
                if !label.version.live() {
                    // Création inconnue de la suppression d'espace. L'espace
                    // d'origine reste supprimé, la fiche garde sa filiation.
                    let id = format!("repli-{}", row.category);
                    if !m.categories.contains_key(&id) {
                        let name = format!("Récupérés-{}", &row.category[..8]);
                        if out.categories.insert(name.clone(), vec![]).is_some() {
                            return Err(INVALID);
                        }
                        let reg = Register::new(&label.version.event);
                        m.categories.insert(
                            id.clone(),
                            Label {
                                name,
                                original: None,
                                version: reg.clone(),
                                color: reg,
                            },
                        );
                    }
                    row.category = id;
                }
                let name = &m.categories[&row.category].name;
                let entries = out.categories.get_mut(name).ok_or(INVALID)?;
                positions.insert(id.clone(), (name.clone(), entries.len()));
                entries.push(e);
            } else if !row.expired {
                let source = if take_right { right } else { left };
                let mut item =
                    if let Some(item) = source.trash.iter().find(|t| t.entry.lineage == *id) {
                        item.clone()
                    } else {
                        // Deux restaurations partielles peuvent chacune ignorer
                        // la suppression de l'autre. Aucune ne réactive la fiche.
                        let h = source
                            .history
                            .iter()
                            .rev()
                            .find(|h| h.entry.lineage == *id && h.action == "suppression")
                            .ok_or(INVALID)?;
                        TrashRecord {
                            categorie: h.categorie.clone(),
                            entry: h.entry.clone(),
                            timestamp: h.timestamp,
                            group: None,
                        }
                    };
                if item.group.as_ref().is_some_and(|g| !groups.contains_key(g)) {
                    item.group = None;
                }
                row.category.clear();
                row.fields.clear();
                row.links.clear();
                out.trash.push(item);
            }
            m.rows.insert(id.clone(), row);
        }
        let initially_grouped: BTreeSet<_> = left
            .trash
            .iter()
            .chain(&right.trash)
            .filter_map(|t| t.group.as_ref())
            .collect();
        groups.retain(|id, _| {
            if initially_grouped.contains(id)
                && !out.trash.iter().any(|t| t.group.as_ref() == Some(id))
            {
                m.retired_groups.insert(id.clone());
                return false;
            }
            true
        });
        out.trashed_categories = groups.into_values().collect();
        for mut record in history.into_values() {
            if let Some((name, index)) = positions.get(&record.entry.lineage) {
                record.categorie.clone_from(name);
                record.entry_index = *index;
            }
            out.history.push(record);
        }
        out.history.sort_by_key(|h| h.timestamp);
        out.causal = Some(m);
        Self::validate(&out)?;
        if covers(&a.clock, &b.clock) {
            // Le préfixe local est déjà complet. Ne pas réordonner les listes
            // ni réécrire le document lors d'un simple rejeu.
            return Ok(left.clone());
        }
        if covers(&b.clock, &a.clock) {
            // Conserver l'ordre métier de la branche descendante. Le contexte
            // reçu doit inclure toutes les purges déjà connues.
            if a.purged.keys().any(|id| !b.purged.contains_key(id))
                || a.rows
                    .keys()
                    .any(|id| !b.rows.contains_key(id) && !b.purged.contains_key(id))
            {
                return Err(INVALID);
            }
            let mut successor = right.clone();
            successor
                .causal
                .as_mut()
                .ok_or(INVALID)?
                .author
                .clone_from(&a.author);
            if successor.causal == out.causal {
                return Ok(successor);
            }
        }
        Ok(out)
    }
}

fn active_entries(s: &VaultState) -> BTreeMap<String, &PasswordEntry> {
    s.categories
        .values()
        .flatten()
        .map(|e| (e.lineage.clone(), e))
        .collect()
}

impl PasswordStore {
    /// Le remplissage ne doit pas transmettre un secret modifié sur une autre
    /// branche à une origine qu'il n'a jamais observée. Garder les indices.
    pub(crate) fn load_for_autofill(&self) -> Result<CategoryMap> {
        let mut state = self.load_state()?;
        let m = state.causal.as_ref().ok_or(INVALID)?;
        for entry in state.categories.values_mut().flatten() {
            let fields = &m.rows[&entry.lineage].fields;
            let site = &fields["site"].event;
            if [("mdp", &entry.mdp), ("totp_secret", &entry.totp_secret)]
                .into_iter()
                .any(|(key, value)| {
                    if value.is_empty() {
                        return false;
                    }
                    let secret = &fields[key].event;
                    site != secret && !site.observes(secret) && !secret.observes(site)
                })
            {
                entry.wipe();
                entry.site.clear();
                entry.email.clear();
                entry.plateforme.clear();
            }
        }
        Ok(std::mem::take(&mut state.categories))
    }
}
