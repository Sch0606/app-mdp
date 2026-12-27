//! Index causal du document v6. Les valeurs sont exclusivement celles de
//! VaultState. Une publication locale compare deux états complets sous verrou.
//! Une fusion réunit au contraire les versions déjà attribuées, sans redater
//! les valeurs reçues. Aucun export métier ne contient cet index.
use super::*;

mod association;
mod merge;
mod restore;
#[cfg(test)]
mod tests;

type Clock = BTreeMap<String, u64>;
type Result<T> = std::result::Result<T, StoreError>;
const INVALID: StoreError = StoreError::InvalidVersion;

fn covers(a: &Clock, b: &Clock) -> bool {
    b.iter().all(|(id, n)| a.get(id).is_some_and(|v| v >= n))
}

fn join(a: &mut Clock, b: &Clock) {
    for (id, n) in b {
        let v = a.entry(id.clone()).or_default();
        *v = (*v).max(*n);
    }
}

fn next(n: u64) -> Result<u64> {
    n.checked_add(1).ok_or(INVALID)
}

fn identity() -> String {
    // L'ordre ASCII hexadécimal fixe est l'ordre des 16 octets.
    data_encoding::HEXLOWER.encode(&OsRng.gen::<[u8; 16]>())
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    author: String,
    number: u64,
    seen: Clock,
}

impl Event {
    fn observes(&self, other: &Self) -> bool {
        self.seen
            .get(&other.author)
            .is_some_and(|v| *v >= other.number)
    }

    fn validate(&self, clock: &Clock) -> Result<()> {
        if self.number == 0
            || !covers(clock, &self.seen)
            || self.seen.get(&self.author).copied().unwrap_or_default() != self.number - 1
            || clock.get(&self.author).is_none_or(|n| *n < self.number)
        {
            return Err(INVALID);
        }
        Ok(())
    }
}

/// Une suppression conserve le dernier numéro de chaque auteur. Le maximum
/// de rang inclut les écritures écartées par une suppression concurrente.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Register {
    event: Event,
    rank: u64,
    high: u64,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    removed: Clock,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_removal: Option<(u64, Event)>,
}

impl Register {
    fn new(event: &Event) -> Self {
        Self {
            event: event.clone(),
            rank: 1,
            high: 1,
            removed: Clock::new(),
            last_removal: None,
        }
    }

    fn write(&mut self, event: &Event, remove: bool) -> Result<()> {
        self.high = next(self.high)?;
        self.rank = self.high;
        self.event = event.clone();
        if remove {
            self.removed.insert(event.author.clone(), event.number);
            self.last_removal = Some((self.rank, event.clone()));
        }
        Ok(())
    }

    fn live(&self) -> bool {
        covers(&self.event.seen, &self.removed)
    }

    fn order(&self) -> (u64, &str, u64) {
        (self.rank, &self.event.author, self.event.number)
    }

    fn validate(&self, clock: &Clock) -> Result<()> {
        self.event.validate(clock)?;
        if self.removed.is_empty() != self.last_removal.is_none() {
            return Err(INVALID);
        }
        if let Some((rank, e)) = &self.last_removal {
            e.validate(clock)?;
            if *rank > self.high || self.removed.get(&e.author) != Some(&e.number) {
                return Err(INVALID);
            }
        }
        if self.rank == 0
            || self.high < self.rank
            || !covers(clock, &self.removed)
            || self.removed.values().any(|n| *n == 0)
            || (!self.live() && self.removed.get(&self.event.author) != Some(&self.event.number))
        {
            return Err(INVALID);
        }
        Ok(())
    }

    /// Renvoie le côté à lire. Une valeur effacée est représentée par le
    /// registre d'effacement lui-même, jamais par un ancien secret masqué.
    fn merge(&mut self, other: &Self) -> Result<bool> {
        let a = &self.event;
        let b = &other.event;
        if a.author == b.author && a.number == b.number {
            if a != b || self.rank != other.rank || self.live() != other.live() {
                return Err(INVALID);
            }
        } else if (a.observes(b) && (self.rank <= other.rank || !covers(&a.seen, &b.seen)))
            || (b.observes(a) && (other.rank <= self.rank || !covers(&b.seen, &a.seen)))
        {
            return Err(INVALID);
        }
        let mut removed = self.removed.clone();
        join(&mut removed, &other.removed);
        let admissible = |r: &Register| covers(&r.event.seen, &removed);
        let right = (admissible(other), other.order()) > (admissible(self), self.order());
        fn removal_order(r: &Register) -> Option<(u64, &str, u64)> {
            r.last_removal
                .as_ref()
                .map(|(rank, e)| (*rank, e.author.as_str(), e.number))
        }
        let take_removal = removal_order(other) > removal_order(self);
        if take_removal {
            self.last_removal.clone_from(&other.last_removal);
        }
        self.high = self.high.max(other.high);
        let cleared = !admissible(self) && !admissible(other);
        if cleared {
            (self.rank, self.event) = self.last_removal.clone().ok_or(INVALID)?;
        } else if right {
            self.event = other.event.clone();
            self.rank = other.rank;
        }
        self.removed = removed;
        Ok(if cleared { take_removal } else { right })
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Label {
    // Le libellé courant sert à joindre le catalogue métier aux identifiants.
    name: String,
    // Un suffixe d'affichage n'est pas un renommage. Garder la proposition
    // d'origine pour rejouer une branche avant résolution d'un homonyme.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    original: Option<String>,
    version: Register,
    color: Register,
}
type Catalog = BTreeMap<String, Label>;

fn by_name(catalog: &Catalog) -> BTreeMap<String, String> {
    catalog
        .iter()
        .filter(|(_, l)| l.version.live())
        .map(|(id, l)| (l.name.clone(), id.clone()))
        .collect()
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    life: Register,
    fields: BTreeMap<String, Register>,
    category: String,
    links: BTreeMap<String, Register>,
    // Une expiration conserve l'historique, à la différence d'une purge globale.
    expired: bool,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Ledger {
    space: String,
    author: String,
    clock: Clock,
    rows: BTreeMap<String, Row>,
    categories: Catalog,
    tags: Catalog,
    purged: BTreeMap<String, Event>,
    retired_groups: BTreeSet<String>,
}

pub(super) enum Rename<'a> {
    Category(&'a str, &'a str),
    Tag(&'a str, &'a str),
    DeleteCategory(&'a str),
}

fn update_catalog(
    catalog: &mut Catalog,
    names: BTreeSet<String>,
    rename: Option<(&str, &str)>,
    event: &Event,
) -> Result<()> {
    let mut existing = by_name(catalog);
    if let Some((old, new)) = rename {
        if old != new && !existing.contains_key(new) {
            let item = catalog
                .get_mut(&existing.remove(old).ok_or(INVALID)?)
                .ok_or(INVALID)?;
            item.name = new.into();
            item.original = None;
            item.version.write(event, false)?;
        }
    }
    for label in catalog.values_mut().filter(|l| l.version.live()) {
        if !names.contains(&label.name) {
            label.name.clear();
            label.original = None;
            label.version.write(event, true)?;
        }
    }
    let existing = by_name(catalog);
    for name in names {
        if !existing.contains_key(&name) {
            catalog.insert(
                identity(),
                Label {
                    name,
                    original: None,
                    version: Register::new(event),
                    color: Register::new(event),
                },
            );
        }
    }
    Ok(())
}

// Les deux parcours (delta et fusion) partagent cette liste exhaustive.
// Un nouveau champ du modèle force une décision de versionnement à la compilation.
macro_rules! properties {
    ($entry:expr, $visit:ident) => {{
        let PasswordEntry {
            lineage: _,
            plateforme,
            email,
            mdp,
            site,
            notes,
            totp_secret,
            icon_url,
            favorite,
            created_at,
            updated_at,
            last_accessed,
            tags: _,
        } = $entry;
        $visit!(plateforme, plateforme.is_empty());
        $visit!(email, email.is_empty());
        $visit!(mdp, mdp.is_empty());
        $visit!(site, site.is_empty());
        $visit!(notes, notes.is_empty());
        $visit!(totp_secret, totp_secret.is_empty());
        $visit!(icon_url, icon_url.is_empty());
        $visit!(favorite, false);
        $visit!(created_at, false);
        $visit!(updated_at, false);
        $visit!(last_accessed, false);
    }};
}
use properties;

impl Row {
    fn active(
        life: Register,
        entry: &PasswordEntry,
        category: String,
        tags: &BTreeMap<String, String>,
    ) -> Result<Self> {
        let mut fields = BTreeMap::new();
        macro_rules! seed {
            ($name:ident, $empty:expr) => {{
                let _ = $name;
                fields.insert(stringify!($name).into(), Register::new(&life.event));
            }};
        }
        properties!(entry, seed);
        fields.insert("category".into(), Register::new(&life.event));
        let mut links = BTreeMap::new();
        for tag in &entry.tags {
            links.insert(
                tags.get(tag).ok_or(INVALID)?.clone(),
                Register::new(&life.event),
            );
        }
        Ok(Self {
            life,
            category,
            fields,
            links,
            expired: false,
        })
    }

    fn edit(
        &mut self,
        old: &PasswordEntry,
        entry: &PasswordEntry,
        category: &str,
        tags: &BTreeMap<String, String>,
        event: &Event,
    ) -> Result<()> {
        macro_rules! update {
            ($name:ident, $empty:expr) => {{
                if old.$name != *$name
                    || (stringify!($name) == "icon_url" && old.site != entry.site)
                {
                    self.fields
                        .get_mut(stringify!($name))
                        .ok_or(INVALID)?
                        .write(event, $empty)?;
                }
            }};
        }
        properties!(entry, update);
        if self.category != category {
            self.category = category.into();
            self.fields
                .get_mut("category")
                .ok_or(INVALID)?
                .write(event, false)?;
        }
        let wanted = entry
            .tags
            .iter()
            .map(|t| tags.get(t).cloned().ok_or(INVALID))
            .collect::<Result<BTreeSet<_>>>()?;
        for (id, link) in &mut self.links {
            if link.live() != wanted.contains(id) {
                link.write(event, link.live())?;
            }
        }
        for id in wanted {
            self.links.entry(id).or_insert_with(|| Register::new(event));
        }
        Ok(())
    }
}

impl Ledger {
    pub(super) fn space(&self) -> &str {
        &self.space
    }

    pub(super) fn pristine(&self) -> bool {
        self.clock.len() == 1
            && self.clock.get(&self.author) == Some(&1)
            && self.rows.is_empty()
            && self.purged.is_empty()
            && self.categories.is_empty()
            && self.tags.is_empty()
            && self.retired_groups.is_empty()
    }

    pub(super) fn same_state(left: &VaultState, right: &VaultState) -> Result<bool> {
        let mut aligned = right.clone();
        aligned
            .causal
            .as_mut()
            .ok_or(INVALID)?
            .author
            .clone_from(&left.causal.as_ref().ok_or(INVALID)?.author);
        Ok(left == &aligned)
    }

    pub(super) fn fork(state: &mut VaultState) -> Result<()> {
        state.causal.as_mut().ok_or(INVALID)?.author = identity();
        Ok(())
    }
    pub(super) fn identities(&self) -> impl Iterator<Item = &String> {
        self.rows.keys().chain(self.purged.keys())
    }

    fn blank() -> Self {
        Self {
            space: identity(),
            author: identity(),
            clock: Clock::new(),
            rows: BTreeMap::new(),
            categories: Catalog::new(),
            tags: Catalog::new(),
            purged: BTreeMap::new(),
            retired_groups: BTreeSet::new(),
        }
    }

    fn issue(&mut self) -> Result<Event> {
        let number = next(self.clock.get(&self.author).copied().unwrap_or_default())?;
        let event = Event {
            author: self.author.clone(),
            number,
            seen: self.clock.clone(),
        };
        self.clock.insert(self.author.clone(), number);
        Ok(event)
    }

    pub(super) fn initialize(state: &mut VaultState) -> Result<()> {
        if state.causal.is_some() {
            return Err(INVALID);
        }
        let mut ids = state.reserved_lineages();
        for item in &mut state.trash {
            if item.entry.lineage.is_empty() {
                // Sans relation vérifiable, ne jamais rattacher les versions
                // d'un jumeau au hasard.
                if state.history.iter().any(|r| {
                    r.entry.lineage.is_empty()
                        && r.categorie == item.categorie
                        && r.entry.created_at == item.entry.created_at
                }) {
                    return Err(StoreError::AmbiguousHistory);
                }
                item.entry.lineage = PasswordStore::fresh_lineage(&mut ids);
            }
        }
        for item in &mut state.history {
            if item.entry.lineage.is_empty() {
                item.entry.lineage = PasswordStore::fresh_lineage(&mut ids);
            }
            if item.id.is_empty() {
                item.id = identity();
            }
        }
        Self::record(&VaultState::default(), state, None, &BTreeSet::new())?;
        Ok(())
    }

    pub(super) fn record(
        before: &VaultState,
        state: &mut VaultState,
        rename: Option<Rename<'_>>,
        expired: &BTreeSet<String>,
    ) -> Result<()> {
        if before.causal != state.causal {
            return Err(StoreError::StaleEntry);
        }
        let mut m = state.causal.take().unwrap_or_else(Self::blank);
        let event = m.issue()?;
        let (cat, tag) = match rename {
            Some(Rename::Category(a, b)) => (Some((a, b)), None),
            Some(Rename::Tag(a, b)) => (None, Some((a, b))),
            Some(Rename::DeleteCategory(name)) => {
                // La suppression du dernier « Perso » recrée immédiatement
                // une catégorie homonyme. L'ancienne identité doit disparaître.
                if let Some(id) = by_name(&m.categories).get(name) {
                    let label = m.categories.get_mut(id).ok_or(INVALID)?;
                    label.version.write(&event, true)?;
                    label.name.clear();
                    label.original = None;
                }
                (None, None)
            }
            None => (None, None),
        };
        let old_tags = by_name(&m.tags);
        update_catalog(
            &mut m.categories,
            state.categories.keys().cloned().collect(),
            cat,
            &event,
        )?;
        update_catalog(&mut m.tags, state.tags.clone(), tag, &event)?;
        let tags = by_name(&m.tags);
        for (name, id) in old_tags {
            let item = m.tags.get_mut(&id).ok_or(INVALID)?;
            let color = state.tag_colors.get(&item.name);
            if item.version.live() && before.tag_colors.get(&name) != color {
                item.color.write(&event, color.is_none())?;
            }
        }
        let categories = by_name(&m.categories);
        let previous: BTreeMap<_, _> = before
            .categories
            .values()
            .flatten()
            .map(|e| (&e.lineage, e))
            .collect();
        let mut present = BTreeSet::new();
        for (name, entries) in &state.categories {
            let category = categories.get(name).ok_or(INVALID)?;
            for entry in entries {
                let id = &entry.lineage;
                if !present.insert(id.clone()) || m.purged.contains_key(id) || id.is_empty() {
                    return Err(INVALID);
                }
                if let Some(old) = previous.get(id) {
                    m.rows
                        .get_mut(id)
                        .ok_or(INVALID)?
                        .edit(old, entry, category, &tags, &event)?;
                } else {
                    let life = if let Some(row) = m.rows.get_mut(id) {
                        if row.life.live()
                            || !state.history.iter().any(|r| {
                                r.entry.lineage == *id
                                    && matches!(
                                        r.action.as_str(),
                                        "restauration" | "restauration historique"
                                    )
                                    && !before.history.iter().any(|h| h.id == r.id)
                            })
                        {
                            return Err(INVALID);
                        }
                        row.life.write(&event, false)?;
                        row.life.clone()
                    } else {
                        Register::new(&event)
                    };
                    m.rows.insert(
                        id.clone(),
                        Row::active(life, entry, category.clone(), &tags)?,
                    );
                }
            }
        }
        for item in &state.trash {
            let id = &item.entry.lineage;
            if id.is_empty() || !present.insert(id.clone()) || m.purged.contains_key(id) {
                return Err(INVALID);
            }
            if !m.rows.contains_key(id) && before.causal.is_none() {
                m.rows.insert(
                    id.clone(),
                    Row {
                        life: Register::new(&event),
                        category: String::new(),
                        fields: BTreeMap::new(),
                        links: BTreeMap::new(),
                        expired: false,
                    },
                );
            }
            let row = m.rows.get_mut(id).ok_or(INVALID)?;
            if row.life.live() {
                row.life.write(&event, true)?;
                row.fields.clear();
                row.links.clear();
                row.category.clear();
            }
        }
        for item in &before.trash {
            let id = &item.entry.lineage;
            if !present.contains(id) {
                if expired.contains(id) {
                    m.rows.get_mut(id).ok_or(INVALID)?.expired = true;
                } else {
                    m.rows.remove(id);
                    m.purged.insert(id.clone(), event.clone());
                }
            }
        }
        for group in &before.trashed_categories {
            if !state.trashed_categories.iter().any(|g| g.id == group.id) {
                m.retired_groups.insert(group.id.clone());
            }
        }
        state.causal = Some(m);
        Self::validate(state)
    }

    pub(super) fn validate(state: &VaultState) -> Result<()> {
        let m = state.causal.as_ref().ok_or(INVALID)?;
        let valid_id =
            |s: &str| s.len() == 32 && data_encoding::HEXLOWER.decode(s.as_bytes()).is_ok();
        if !valid_id(&m.author)
            || !valid_id(&m.space)
            || m.clock.is_empty()
            || m.clock.iter().any(|(id, n)| !valid_id(id) || *n == 0)
        {
            return Err(INVALID);
        }
        let cats = by_name(&m.categories);
        let tags = by_name(&m.tags);
        if cats.keys().ne(state.categories.keys())
            || tags.keys().ne(state.tags.iter())
            || state.tag_colors.keys().any(|t| !tags.contains_key(t))
        {
            return Err(INVALID);
        }
        for catalog in [&m.categories, &m.tags] {
            if catalog.keys().any(|id| id.len() < 8 || !id.is_ascii()) {
                return Err(INVALID);
            }
            if by_name(catalog).len() != catalog.values().filter(|l| l.version.live()).count() {
                return Err(INVALID);
            }
            for label in catalog.values() {
                label.version.validate(&m.clock)?;
                label.color.validate(&m.clock)?;
            }
        }
        for event in m.purged.values() {
            event.validate(&m.clock)?;
        }
        let mut seen = BTreeSet::new();
        for (id, row) in &m.rows {
            row.life.validate(&m.clock)?;
            if id.is_empty() || m.purged.contains_key(id) || (row.expired && row.life.live()) {
                return Err(INVALID);
            }
            for r in row.fields.values().chain(row.links.values()) {
                r.validate(&m.clock)?;
            }
        }
        for (name, entries) in &state.categories {
            for e in entries {
                let row = m.rows.get(&e.lineage).ok_or(INVALID)?;
                if !seen.insert(&e.lineage) || !row.life.live() || row.category != cats[name] {
                    return Err(INVALID);
                }
                let expected = Row::active(row.life.clone(), e, row.category.clone(), &tags)?;
                if row.fields.keys().ne(expected.fields.keys())
                    || row
                        .links
                        .iter()
                        .filter(|(_, r)| r.live())
                        .map(|(id, _)| id)
                        .ne(expected.links.keys())
                {
                    return Err(INVALID);
                }
            }
        }
        let mut groups = BTreeSet::new();
        for g in &state.trashed_categories {
            if !groups.insert(&g.id) || m.retired_groups.contains(&g.id) {
                return Err(INVALID);
            }
        }
        for item in &state.trash {
            let row = m.rows.get(&item.entry.lineage).ok_or(INVALID)?;
            if !seen.insert(&item.entry.lineage)
                || row.life.live()
                || row.expired
                || item.group.as_ref().is_some_and(|id| !groups.contains(id))
            {
                return Err(INVALID);
            }
        }
        let mut history = BTreeSet::new();
        if m.rows
            .iter()
            .any(|(id, row)| !row.expired && !seen.contains(id))
            || state.history.iter().any(|r| {
                r.id.is_empty()
                    || !history.insert(&r.id)
                    || r.entry.lineage.is_empty()
                    || m.purged.contains_key(&r.entry.lineage)
            })
        {
            return Err(INVALID);
        }
        Ok(())
    }
}
