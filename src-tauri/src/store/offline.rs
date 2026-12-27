//! Fusion causale locale. Aucun transport, fichier, IPC ou sérialiseur.
//! Les valeurs et opérations n’implémentent pas Debug.
use super::{PasswordEntry, TagColor, MAX_TAGS};
use std::collections::{BTreeMap, BTreeSet};
use zeroize::Zeroizing;

mod entry;
pub(crate) use entry::{Change, EntryMerge};

#[cfg(test)]
mod tests;

type Actor = u32;
type Clock = BTreeMap<Actor, u64>;
pub(crate) type Heads = BTreeSet<Version>;
type Fields = BTreeMap<Field, Value>;
type Patch = BTreeMap<Field, Option<Value>>;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub(crate) struct Version(Actor, u64);

impl Version {
    fn known(self, clock: &Clock) -> bool {
        clock.get(&self.0).copied().unwrap_or_default() >= self.1
    }
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
enum Object {
    Entry(String),
    Category(u64),
    Tag(u64),
}

// Un chemin technique ne contient jamais un libellé saisi par l’utilisateur.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Field {
    Present,
    Title,
    Login,
    Password,
    Site,
    Icon,
    Notes,
    Totp,
    Favorite,
    Category,
    Tag(u64),
    Created,
    Updated,
    Accessed,
    Name,
    Color,
    Custom(u64),
    Key(u64),
    Content(u64),
    Private(u64),
}

impl Field {
    fn parent(self) -> Option<Field> {
        match self {
            Self::Key(id) | Self::Content(id) | Self::Private(id) => Some(Self::Custom(id)),
            Self::Present => None,
            _ => Some(Self::Present),
        }
    }

    fn counterpart(self) -> Option<Field> {
        match self {
            Self::Site => Some(Self::Icon),
            Self::Icon => Some(Self::Site),
            _ => None,
        }
    }
}

#[derive(Clone, PartialEq, Eq)]
enum Value {
    Text(Zeroizing<String>),
    Flag(bool),
    Number(u64),
    Color(TagColor),
    Birth(Version),
}

fn text(s: &str) -> Value {
    Value::Text(Zeroizing::new(s.to_owned()))
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Error {
    Invalid,
    ReusedVersion,
    Conflict,
    Stale,
    Deleted,
    DuplicateKey,
    TooManyTags,
}

type Result<T> = std::result::Result<T, Error>;

// La déstructuration exhaustive impose de revoir le contrat à chaque nouveau
// champ du vrai modèle. Les noms d’étiquettes sont résolus dans le catalogue
// de la branche, jamais utilisés comme identifiants dans le journal.
fn project(
    entry: &PasswordEntry,
    category: u64,
    catalog: &BTreeMap<String, u64>,
) -> Result<(Object, Fields)> {
    use Field::*;
    let PasswordEntry {
        lineage,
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
        tags,
    } = entry;
    if lineage.is_empty() {
        return Err(Error::Invalid);
    }
    let mut fields = Fields::from([
        (Title, text(plateforme)),
        (Login, text(email)),
        (Category, Value::Number(category)),
        (Favorite, Value::Flag(*favorite)),
        (Created, Value::Number(*created_at)),
        (Updated, Value::Number(*updated_at)),
        (Accessed, Value::Number(*last_accessed)),
    ]);
    for (field, value) in [
        (Password, mdp),
        (Site, site),
        (Notes, notes),
        (Totp, totp_secret),
        (Icon, icon_url),
    ] {
        if !value.is_empty() {
            fields.insert(field, text(value));
        }
    }
    for name in tags {
        let id = catalog.get(name).ok_or(Error::Invalid)?;
        if fields.insert(Tag(*id), Value::Flag(true)).is_some() {
            return Err(Error::Invalid);
        }
    }
    Ok((Object::Entry(lineage.clone()), fields))
}

// Seuls les champs de deux états complets d’un MÊME objet sont comparés.
// L’absence de l’objet dans une livraison ne signifie jamais sa suppression.
fn diff(before: &Fields, after: &Fields) -> Patch {
    before
        .keys()
        .chain(after.keys())
        .filter(|field| before.get(field) != after.get(field))
        .map(|&field| (field, after.get(&field).cloned()))
        .collect()
}

#[derive(Clone, PartialEq, Eq)]
struct Operation {
    version: Version,
    seen: Clock,
    object: Object,
    // Les gardes de présence et de cohérence ne sont pas des champs modifiés.
    changed: BTreeSet<Field>,
    writes: Patch,
}

#[derive(Default)]
struct Replica {
    actor: Actor,
    clock: Clock,
    log: BTreeMap<Version, Operation>,
    pending: Heads,
    heads: BTreeMap<Object, BTreeMap<Field, Heads>>,
}

impl Replica {
    fn new(actor: Actor) -> Self {
        Self {
            actor,
            ..Self::default()
        }
    }

    // Destruction de l’état calculé puis reconstruction à partir des seules
    // opérations du scénario, y compris les livraisons encore en attente.
    fn replay(actor: Actor, log: impl IntoIterator<Item = Operation>) -> Result<Self> {
        let mut replica = Self::new(actor);
        for op in log {
            replica.receive(op)?;
        }
        Ok(replica)
    }

    fn receive(&mut self, op: Operation) -> Result<()> {
        let id = op.version;
        if let Some(old) = self.log.get(&id) {
            return if old == &op {
                Ok(())
            } else {
                Err(Error::ReusedVersion)
            };
        }
        if id.1 == 0 || op.seen.get(&id.0).copied().unwrap_or(0) != id.1 - 1 {
            return Err(Error::Invalid);
        }
        self.log.insert(id, op);
        self.pending.insert(id);
        // Une frontière ne progresse que par préfixes contigus. Une livraison
        // peut déverrouiller d’autres opérations, y compris d’autres auteurs.
        while let Some(next) = self.pending.iter().copied().find(|v| {
            self.log[v]
                .seen
                .iter()
                .all(|(&a, &n)| Version(a, n).known(&self.clock))
        }) {
            self.pending.remove(&next);
            let op = &self.log[&next];
            let registers = self.heads.entry(op.object.clone()).or_default();
            for &field in op.writes.keys() {
                let heads = registers.entry(field).or_default();
                heads.retain(|version| !version.known(&op.seen));
                heads.insert(next);
            }
            self.clock.insert(next.0, next.1);
        }
        Ok(())
    }

    fn versions(&self, object: &Object, field: Field) -> Heads {
        self.heads
            .get(object)
            .and_then(|fields| fields.get(&field))
            .cloned()
            .unwrap_or_default()
    }

    // Une opération ne recopie pas les anciens secrets. Ses prédécesseurs
    // exacts sont retrouvés par son contexte causal, même après résolution.
    fn previous(&self, version: Version, field: Field) -> Heads {
        let op = &self.log[&version];
        let candidates: Vec<_> = self
            .log
            .values()
            .filter(|old| {
                old.version.known(&op.seen)
                    && old.object == op.object
                    && old.writes.contains_key(&field)
            })
            .collect();
        candidates
            .iter()
            .filter(|old| !candidates.iter().any(|new| old.version.known(&new.seen)))
            .map(|old| old.version)
            .collect()
    }

    fn raw(&self, object: &Object, field: Field) -> Result<Option<&Value>> {
        let mut heads = self.versions(object, field).into_iter();
        let Some(first) = heads.next() else {
            return Ok(None);
        };
        let mut value = self.log[&first].writes[&field].as_ref();
        for version in heads {
            let other = self.log[&version].writes[&field].as_ref();
            if value == other {
                continue;
            }
            // Les dates calculées ne départagent jamais des valeurs métier.
            match (field, value, other) {
                (
                    Field::Updated | Field::Accessed,
                    Some(Value::Number(a)),
                    Some(Value::Number(b)),
                ) => {
                    if b > a {
                        value = other;
                    }
                }
                (Field::Created, Some(Value::Number(a)), Some(Value::Number(b))) => {
                    if b < a {
                        value = other;
                    }
                }
                _ => return Err(Error::Conflict),
            }
        }
        Ok(value)
    }

    fn read(&self, object: &Object, field: Field) -> Result<Option<&Value>> {
        if let Some(parent) = field.parent() {
            if self.read(object, parent)?.is_none() {
                return Ok(None);
            }
        }
        if let Some(other) = field.counterpart() {
            self.raw(object, other)?;
        }
        self.raw(object, field)
    }

    fn next(&self) -> Version {
        Version(
            self.actor,
            self.clock.get(&self.actor).copied().unwrap_or(0) + 1,
        )
    }

    fn create(&mut self, object: &Object, fields: Fields) -> Result<Operation> {
        if self.heads.contains_key(object) {
            return Err(Error::Invalid);
        }
        let mut patch = diff(&Fields::new(), &fields);
        patch.insert(Field::Present, Some(Value::Birth(self.next())));
        self.commit(object, patch, false)
    }

    fn edit(&mut self, object: &Object, patch: Patch) -> Result<Operation> {
        if patch.contains_key(&Field::Present) {
            return Err(Error::Invalid);
        }
        self.commit(object, patch, false)
    }

    fn delete(&mut self, object: &Object) -> Result<Operation> {
        self.commit(object, Patch::from([(Field::Present, None)]), false)
    }

    fn add_custom(
        &mut self,
        object: &Object,
        id: u64,
        key: &str,
        value: &str,
    ) -> Result<Operation> {
        use Field::*;
        if !self.versions(object, Custom(id)).is_empty() {
            return Err(Error::Invalid);
        }
        self.edit(
            object,
            Patch::from([
                (Custom(id), Some(Value::Birth(self.next()))),
                (Key(id), Some(text(key))),
                (Content(id), Some(text(value))),
                (Private(id), Some(Value::Flag(false))),
            ]),
        )
    }

    fn commit(&mut self, object: &Object, mut writes: Patch, resolving: bool) -> Result<Operation> {
        use Field::*;
        if !resolving {
            for (&field, value) in &writes {
                // Refuser une écriture ordinaire sur un conflit, y compris
                // une suppression qui masquerait des versions non arbitrées.
                if self.read(object, field)? == value.as_ref() {
                    return Err(Error::Invalid);
                }
                if value.is_none() && matches!(field, Present | Custom(_)) {
                    for &child in self.heads[object].keys() {
                        if field == Present || child.parent() == Some(field) {
                            self.read(object, child)?;
                        }
                    }
                }
            }
        }
        if writes.is_empty() {
            return Err(Error::Invalid);
        }
        let changed: BTreeSet<_> = writes.keys().copied().collect();
        for &field in &changed {
            // Les gardes font apparaître suppression / édition au niveau du
            // parent, sans supprimer les feuilles nécessaires à la reprise.
            let mut parent = field.parent();
            while let Some(p) = parent {
                if let std::collections::btree_map::Entry::Vacant(slot) = writes.entry(p) {
                    let live = self.read(object, p)?.ok_or(Error::Deleted)?;
                    slot.insert(Some(live.clone()));
                }
                parent = p.parent();
            }
            if let Some(other) = field.counterpart() {
                if let std::collections::btree_map::Entry::Vacant(slot) = writes.entry(other) {
                    let current = self.read(object, other)?;
                    if field == Site && current.is_some() {
                        return Err(Error::Invalid);
                    }
                    slot.insert(current.cloned());
                }
            }
        }
        let op = Operation {
            version: self.next(),
            seen: self.clock.clone(),
            object: object.clone(),
            changed,
            writes,
        };
        self.receive(op.clone())?;
        Ok(op)
    }

    fn resolve(
        &mut self,
        object: &Object,
        field: Field,
        expected: &Heads,
        choice: Version,
    ) -> Result<Operation> {
        if &self.versions(object, field) != expected || !expected.contains(&choice) {
            return Err(Error::Stale);
        }
        if !matches!(self.read(object, field), Err(Error::Conflict)) {
            return Err(Error::Invalid);
        }
        let selected = &self.log[&choice];
        let mut patch = Patch::from([(field, selected.writes[&field].clone())]);
        if let Some(other) = field.counterpart() {
            patch.insert(other, selected.writes[&other].clone());
        }
        // Deux créations sous le même identifiant : garder une branche entière.
        // Une suppression concurrente, elle, ne doit pas annuler les éditions.
        let births: BTreeSet<_> = expected
            .iter()
            .filter_map(|v| match self.log[v].writes[&field] {
                Some(Value::Birth(birth)) => Some(birth),
                _ => None,
            })
            .collect();
        if births.len() > 1 {
            // Reconstituer la branche choisie à sa frontière exacte. Ne pas
            // associer la clé d’un ajout à la valeur de l’autre ajout.
            let branch = Self::replay(
                self.actor,
                self.log
                    .values()
                    .filter(|op| op.version == choice || op.version.known(&selected.seen))
                    .cloned(),
            )?;
            for &child in self.heads[object].keys() {
                if child != field && (field == Field::Present || child.parent() == Some(field)) {
                    patch.insert(child, branch.read(object, child)?.cloned());
                }
            }
        }
        self.commit(object, patch, true)
    }

    // Avant toute projection, signaler les incohérences de collection sans
    // tronquer les liens ni écraser un libellé identique sous un autre ID.
    fn check_collection(&self, object: &Object) -> Result<()> {
        let mut names = BTreeSet::new();
        let mut tags = 0;
        for &field in self.heads.get(object).ok_or(Error::Invalid)?.keys() {
            match field {
                Field::Key(_) => {
                    if let Some(Value::Text(key)) = self.read(object, field)? {
                        if !names.insert(key.trim().to_lowercase()) {
                            return Err(Error::DuplicateKey);
                        }
                    }
                }
                Field::Tag(_) if self.read(object, field)?.is_some() => tags += 1,
                _ => {}
            }
        }
        if tags > MAX_TAGS {
            return Err(Error::TooManyTags);
        }
        Ok(())
    }
}
