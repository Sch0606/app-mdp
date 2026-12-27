//! Modèle de référence, uniquement compilé dans les tests de la phase 3.1.
//! Les opérations et le contrôle des dépendances viennent du moteur existant.
//! Seule la projection automatique est expérimentale. Aucun format sur disque.
use super::*;

mod scenarios;

fn union(clock: &mut Clock, other: &Clock) {
    for (&actor, &n) in other {
        let local = clock.entry(actor).or_default();
        *local = (*local).max(n);
    }
}

#[derive(Clone, PartialEq, Eq)]
struct Write {
    rank: u64,
    id: Version,
    seen: Clock,
    value: Value,
}

#[derive(Clone, Default, PartialEq, Eq)]
struct Register {
    // Le maximum subsiste même si une suppression écarte la valeur courante.
    high: u64,
    removed: Clock,
    current: Option<Write>,
}

impl Register {
    // Seulement sur l’état exact de l’auteur, avant tout échange.
    fn apply(&mut self, op: &Operation, value: &Option<Value>) {
        self.high = self.high.checked_add(1).unwrap();
        self.current = match value {
            Some(value) => Some(Write {
                rank: self.high,
                id: op.version,
                seen: op.seen.clone(),
                value: value.clone(),
            }),
            None => {
                self.removed.insert(op.version.0, op.version.1);
                None
            }
        };
    }

    fn join(&mut self, other: &Self) {
        self.high = self.high.max(other.high);
        union(&mut self.removed, &other.removed);
        // Une écriture reste visible si elle a vu TOUTES les suppressions.
        // À contexte de suppression égal, le rang croît strictement sur
        // chaque chaîne causale. L’identifiant départage les ex æquo.
        self.current = [self.current.as_ref(), other.current.as_ref()]
            .into_iter()
            .flatten()
            .filter(|w| {
                self.removed
                    .iter()
                    .all(|(&a, &n)| Version(a, n).known(&w.seen))
            })
            .max_by_key(|w| (w.rank, w.id))
            .cloned();
    }
}

// L’identité du parent change à la restauration d’une fiche, à la recréation
// d’un champ personnalisé et, pour une icône liée, au changement de site.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
enum Scope {
    Root,
    Parent(Version),
    // Deux périodes sans URL, séparées par un ajout puis un retrait du
    // site, ne doivent pas se transmettre leurs anciennes icônes.
    NoSite(Version, Clock),
}

type Path = (Object, Field, Scope);

#[derive(Clone, Default, PartialEq, Eq)]
struct Snapshot {
    clock: Clock,
    fields: BTreeMap<Path, Register>,
}

impl Snapshot {
    fn path(&self, object: &Object, field: Field) -> Option<Path> {
        let generation = match field.parent() {
            None => Scope::Root,
            Some(p) if field == Icon => {
                let entry = self.winner(object, p)?.id;
                let site = self
                    .fields
                    .get(&(object.clone(), Site, Scope::Parent(entry)));
                match site.and_then(|r| r.current.as_ref()) {
                    Some(url) => Scope::Parent(url.id),
                    None => {
                        Scope::NoSite(entry, site.map(|r| r.removed.clone()).unwrap_or_default())
                    }
                }
            }
            Some(p) => Scope::Parent(self.winner(object, p)?.id),
        };
        Some((object.clone(), field, generation))
    }

    fn winner(&self, object: &Object, field: Field) -> Option<&Write> {
        let path = self.path(object, field)?;
        self.fields.get(&path)?.current.as_ref()
    }

    fn check(&self, object: &Object, field: Field, expected: Option<Value>) {
        assert!(
            self.winner(object, field).map(|w| &w.value) == expected.as_ref(),
            "champ {field:?}"
        );
    }

    fn prune(&mut self) {
        let obsolete: Vec<_> = self
            .fields
            .keys()
            .filter(|path| self.path(&path.0, path.1).as_ref() != Some(*path))
            .cloned()
            .collect();
        for path in obsolete {
            self.fields.remove(&path);
        }
    }

    fn apply(&mut self, op: &Operation) {
        assert_eq!(self.clock, op.seen);
        // L’ordre des Field place les parents avant leurs feuilles. Les
        // gardes du moteur ne doivent jamais renouveler une présence.
        for &field in &op.changed {
            let path = self
                .path(&op.object, field)
                .expect("parent absent du contexte");
            self.fields
                .entry(path)
                .or_default()
                .apply(op, &op.writes[&field]);
        }
        self.clock.insert(op.version.0, op.version.1);
        self.prune();
    }

    fn join(&mut self, other: &Self) {
        union(&mut self.clock, &other.clock);
        for (path, register) in &other.fields {
            self.fields.entry(path.clone()).or_default().join(register);
        }
        self.prune();
    }

    // Oracle de test volontairement simple. Recomposer le contexte de
    // l’émetteur empêche de donner un rang supérieur au dernier paquet reçu.
    // Les instantanés intermédiaires disparaissent à la sortie du calcul.
    fn from_replica(replica: &Replica) -> Self {
        let mut applied: Vec<_> = replica
            .log
            .values()
            .filter(|op| op.version.known(&replica.clock))
            .collect();
        // Ordre topologique uniquement, sans rôle dans le départage.
        applied.sort_by_key(|op| op.seen.values().map(|&n| u128::from(n)).sum::<u128>());
        let mut history = BTreeMap::<Version, Self>::new();
        let mut result = Self::default();
        for op in applied {
            let mut author = Self::default();
            for (&id, past) in &history {
                if id.known(&op.seen) {
                    author.join(past);
                }
            }
            author.apply(op);
            result.join(&author);
            history.insert(op.version, author);
        }
        assert_eq!(result.clock, replica.clock);
        result
    }
}

// Alimenter le vrai tampon de réception pour les actions qui exigent encore
// un choix dans le service actuel. Les scénarios fournissent le delta exact.
fn append(replica: &mut Replica, object: &Object, writes: Patch) -> Operation {
    let op = Operation {
        version: replica.next(),
        seen: replica.clock.clone(),
        object: object.clone(),
        changed: writes.keys().copied().collect(),
        writes,
    };
    replica.receive(op.clone()).unwrap();
    op
}

fn restore(replica: &mut Replica, object: &Object, fields: &Fields) -> Result<Operation> {
    let state = Snapshot::from_replica(replica);
    let path = state.path(object, Present).unwrap();
    if !state
        .fields
        .get(&path)
        .is_some_and(|r| r.current.is_none() && !r.removed.is_empty())
    {
        return Err(Error::Invalid);
    }
    let mut patch = diff(&Fields::new(), fields);
    patch.insert(Present, Some(Value::Birth(replica.next())));
    Ok(append(replica, object, patch))
}
