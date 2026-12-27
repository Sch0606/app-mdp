//! Types IPC à liste blanche. Le format persistant reste privé au coffre.
use super::{
    importers::ImportCandidate,
    store::{
        CategoryMap, PasswordEntry, PasswordStore, TagColor, TrashRecord, TrashedCategory,
        VaultContents,
    },
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::{BTreeMap, BTreeSet};
use subtle::ConstantTimeEq;
use zeroize::Zeroize;

pub type View = BTreeMap<String, Vec<Summary>>;

#[derive(Serialize)]
pub struct Snapshot {
    categories: View,
    tags: BTreeSet<String>,
    #[serde(rename = "tagColors")]
    tag_colors: BTreeMap<String, TagColor>,
}

impl Snapshot {
    pub fn new(store: &PasswordStore, contents: VaultContents) -> Self {
        Self {
            categories: project(store, contents.categories),
            tags: contents.tags,
            tag_colors: contents.tag_colors,
        }
    }
}

#[derive(Serialize)]
pub struct Summary {
    identity: String,
    reference: String,
    plateforme: String,
    email: String,
    site: String,
    icon_url: String,
    tags: Vec<String>,
    favorite: bool,
    updated_at: u64,
    created_at: u64,
    last_accessed: u64,
    has_password: bool,
    has_notes: bool,
    has_totp: bool,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
pub struct Target {
    pub categorie: String,
    pub index: usize,
    pub reference: String,
}

impl Target {
    pub(crate) fn matches(
        &self,
        store: &PasswordStore,
        entry: &PasswordEntry,
        expected: &str,
    ) -> bool {
        expected.len() == 43
            && bool::from(
                reference(&store.view_key[..], &self.categorie, self.index, entry)
                    .as_bytes()
                    .ct_eq(expected.as_bytes()),
            )
    }
}

pub fn main_only(label: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err("Action réservée à la fenêtre principale.".into())
    }
}

// La vue peut suivre une fiche pendant la session sans recevoir sa filiation.
// Ce pseudonyme seul n’autorise aucune opération.
fn identity(key: &[u8], lineage: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepte toute taille de clé");
    mac.update(b"clave/vue/identite/v1");
    mac.update(lineage.as_bytes());
    URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
}

// La consultation seule ne périme pas un brouillon. Toutes les valeurs
// éditables participent au contrôle, y compris les étiquettes et l’icône.
pub fn reference(key: &[u8], category: &str, index: usize, entry: &PasswordEntry) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepte toute taille de clé");
    mac.update(b"clave/vue/version/v1");
    mac.update(&(index as u64).to_be_bytes());
    mac.update(&entry.updated_at.to_be_bytes());
    mac.update(&[u8::from(entry.favorite)]);
    for part in [
        category,
        &entry.lineage,
        &entry.icon_url,
        &entry.plateforme,
        &entry.email,
        &entry.site,
        &entry.mdp,
        &entry.notes,
        &entry.totp_secret,
    ]
    .into_iter()
    .chain(entry.tags.iter().map(String::as_str))
    {
        mac.update(&(part.len() as u64).to_be_bytes());
        mac.update(part.as_bytes());
    }
    URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
}

pub struct Scoped(pub CategoryMap);
impl std::ops::Deref for Scoped {
    type Target = CategoryMap;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl Drop for Scoped {
    fn drop(&mut self) {
        for entry in self.0.values_mut().flatten() {
            entry.wipe();
        }
    }
}

pub fn project(store: &PasswordStore, data: CategoryMap) -> View {
    let mut scoped = Scoped(data);
    scoped
        .0
        .iter_mut()
        .map(|(category, rows)| {
            let entries = rows
                .iter_mut()
                .enumerate()
                .map(|(index, e)| Summary {
                    identity: identity(&store.view_key[..], &e.lineage),
                    reference: reference(&store.view_key[..], category, index, e),
                    plateforme: std::mem::take(&mut e.plateforme),
                    email: std::mem::take(&mut e.email),
                    site: std::mem::take(&mut e.site),
                    tags: std::mem::take(&mut e.tags),
                    icon_url: std::mem::take(&mut e.icon_url),
                    favorite: e.favorite,
                    updated_at: e.updated_at,
                    created_at: e.created_at,
                    last_accessed: e.last_accessed,
                    has_password: !e.mdp.is_empty(),
                    has_notes: !e.notes.is_empty(),
                    has_totp: !e.totp_secret.is_empty(),
                })
                .collect();
            (category.clone(), entries)
        })
        .collect()
}

pub fn selected<T>(
    store: &PasswordStore,
    target: &Target,
    action: impl FnOnce(&PasswordEntry) -> Result<T, String>,
) -> Result<T, String> {
    // SHA-256 encodé en base64url sans remplissage. Rejeter les tailles
    // invalides avant d’ouvrir le document, puis comparer à longueur fixe.
    if target.reference.len() != 43 {
        return Err("Référence d’accès invalide.".into());
    }
    let scoped = Scoped(store.load().map_err(|e| e.to_string())?);
    let entry = selected_in(store, &scoped, target)?;
    store.require_unlocked().map_err(|e| e.to_string())?;
    action(entry)
}

pub fn selected_in<'a>(
    store: &PasswordStore,
    scoped: &'a Scoped,
    target: &Target,
) -> Result<&'a PasswordEntry, String> {
    scoped
        .get(&target.categorie)
        .and_then(|v| v.get(target.index))
        .filter(|entry| target.matches(store, entry, &target.reference))
        .ok_or_else(|| "Cet accès a changé. Sélectionnez-le de nouveau.".into())
}

#[derive(Serialize)]
pub struct Activity {
    pub categorie: String,
    pub timestamp: u64,
    pub plateforme: String,
}
impl Activity {
    pub fn from_entry(categorie: String, timestamp: u64, mut entry: PasswordEntry) -> Self {
        entry.wipe();
        Self {
            categorie,
            timestamp,
            plateforme: entry.plateforme,
        }
    }
}

#[derive(Serialize)]
pub struct TrashedEntry {
    index: usize,
    #[serde(flatten)]
    activity: Activity,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum TrashItem {
    Entry(TrashedEntry),
    Category {
        groupe: String,
        categorie: String,
        timestamp: u64,
        entries: Vec<TrashedEntry>,
    },
}

pub fn project_trash(
    (rows, categories): (Vec<TrashRecord>, Vec<TrashedCategory>),
) -> Vec<TrashItem> {
    let mut groups = BTreeMap::new();
    let mut items = Vec::new();
    for (index, row) in rows.into_iter().enumerate() {
        let entry = TrashedEntry {
            index,
            activity: Activity::from_entry(row.categorie, row.timestamp, row.entry),
        };
        if let Some(id) = row.group {
            groups.entry(id).or_insert_with(Vec::new).push(entry);
        } else {
            items.push(TrashItem::Entry(entry));
        }
    }
    for group in categories {
        items.push(TrashItem::Category {
            entries: groups.remove(&group.id).unwrap_or_default(),
            groupe: group.id,
            categorie: group.categorie,
            timestamp: group.timestamp,
        });
    }
    items.sort_by_key(|item| match item {
        TrashItem::Entry(entry) => entry.activity.timestamp,
        TrashItem::Category { timestamp, .. } => *timestamp,
    });
    items
}

#[derive(Serialize)]
pub struct Preview {
    pub categorie: String,
    pub plateforme: String,
    pub email: String,
    pub site: String,
    pub lot: String,
    pub index: usize,
}
#[derive(Deserialize)]
pub struct Pick {
    pub lot: String,
    pub index: usize,
}

pub struct Batch {
    pub id: String,
    pub entries: Vec<ImportCandidate>,
    pub expires: std::time::Instant,
}
impl Drop for Batch {
    fn drop(&mut self) {
        self.id.zeroize();
        for row in &mut self.entries {
            row.entry.wipe();
        }
    }
}
impl Batch {
    pub fn preview(&self) -> Vec<Preview> {
        self.entries
            .iter()
            .enumerate()
            .map(|(index, r)| Preview {
                categorie: r.categorie.clone(),
                plateforme: r.entry.plateforme.clone(),
                email: r.entry.email.clone(),
                site: r.entry.site.clone(),
                lot: self.id.clone(),
                index,
            })
            .collect()
    }
    pub fn take_current(
        slot: &mut Option<Self>,
        picks: Vec<Pick>,
    ) -> Result<Vec<ImportCandidate>, String> {
        let batch = slot.as_ref().ok_or("Import expiré.")?;
        // Une confirmation retardée ne doit pas consommer un lot plus récent.
        if picks.is_empty() || picks.iter().any(|pick| pick.lot != batch.id) {
            return Err("Cette sélection ne correspond plus au fichier ouvert.".into());
        }
        slot.take().ok_or("Import expiré.")?.take(picks)
    }

    fn take(mut self, picks: Vec<Pick>) -> Result<Vec<ImportCandidate>, String> {
        let mut used = std::collections::HashSet::new();
        if self.expires <= std::time::Instant::now()
            || picks.is_empty()
            || picks
                .iter()
                .any(|p| p.lot != self.id || p.index >= self.entries.len() || !used.insert(p.index))
        {
            return Err("Sélection expirée ou invalide. Rouvrez le fichier.".into());
        }
        Ok(picks
            .into_iter()
            .map(|p| {
                let item = &mut self.entries[p.index];
                ImportCandidate {
                    categorie: std::mem::take(&mut item.categorie),
                    entry: std::mem::take(&mut item.entry),
                }
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn sample() -> PasswordEntry {
        PasswordEntry {
            plateforme: "Portail".into(),
            email: "utilisateur@example.org".into(),
            site: "https://example.org".into(),
            mdp: "confidentiel-789".into(),
            notes: "mémo réservé".into(),
            totp_secret: "JBSWY3DPEHPK3PXP".into(),
            ..Default::default()
        }
    }

    fn assert_public(value: impl Serialize) {
        let wire = serde_json::to_string(&value).unwrap();
        let entry = sample();
        for secret in [&entry.mdp, &entry.notes, &entry.totp_secret] {
            assert!(!wire.contains(secret));
        }
        for field in [r#""mdp":"#, r#""notes":"#, r#""totp_secret":"#] {
            assert!(!wire.contains(field));
        }
    }

    #[test]
    fn summaries_analysis_activity_and_preview_omit_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let store = PasswordStore::new(path.join("data"), path.join("key"), path.join("auth"));
        let data = CategoryMap::from([("Pro".into(), vec![sample(), sample()])]);
        let view = project(&store, data.clone());
        assert_public(&view);
        let id = &view["Pro"][0].reference;
        assert_ne!(id, &view["Pro"][1].reference);
        let report =
            crate::health::analyze(Scoped(data.clone()), &store.view_key[..], 100, || Ok(()))
                .unwrap();
        assert_public(&report);
        let json = serde_json::to_value(report).unwrap();
        assert_eq!(json["indicators"][id]["reused"], true);
        assert_eq!(json["pairs"][0]["password_differs"], false);
        assert!(
            crate::health::analyze(Scoped(data), &store.view_key[..], 100, || Err(
                "session expirée".into()
            ))
            .is_err()
        );
        assert_public(Activity::from_entry("Pro".into(), 1, sample()));
        let row = |group| TrashRecord {
            categorie: "Pro".into(),
            timestamp: 1,
            entry: sample(),
            group,
        };
        let trash = project_trash((
            vec![row(None), row(Some("lot".into()))],
            vec![TrashedCategory {
                id: "lot".into(),
                categorie: "Pro".into(),
                timestamp: 2,
            }],
        ));
        assert_public(&trash);
        let json = serde_json::to_value(trash).unwrap();
        assert_eq!(json[0]["index"], 0);
        assert_eq!(json[1]["entries"][0]["index"], 1);
        assert_eq!(json[1]["entries"][0]["plateforme"], "Portail");
        let mut batch = Batch {
            id: "lot".into(),
            entries: vec![ImportCandidate {
                categorie: "Pro".into(),
                entry: sample(),
            }],
            expires: Instant::now() + Duration::from_secs(60),
        };
        assert_public(batch.preview());
        batch.expires = Instant::now();
        assert!(batch
            .take(vec![Pick {
                lot: "lot".into(),
                index: 0
            }])
            .is_err());
    }

    #[test]
    fn stale_import_does_not_consume_new_preview_and_lock_cancels_it() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        let mut store = PasswordStore::new(p.join("data"), p.join("key"), p.join("auth"));
        let batch = || Batch {
            id: "nouveau".into(),
            entries: vec![ImportCandidate {
                categorie: "Pro".into(),
                entry: sample(),
            }],
            expires: Instant::now() + Duration::from_secs(60),
        };
        let pick = |lot: &str| {
            vec![Pick {
                lot: lot.into(),
                index: 0,
            }]
        };
        store.import_batch = Some(batch());
        assert!(Batch::take_current(&mut store.import_batch, pick("ancien")).is_err());
        let rows = Batch::take_current(&mut store.import_batch, pick("nouveau")).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(Batch::take_current(&mut store.import_batch, pick("nouveau")).is_err());
        store.import_batch = Some(batch());
        store.lock();
        assert!(store.import_batch.is_none());
    }

    #[test]
    fn concurrent_reads_preserve_binding_and_reject_forged_references() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        let mut store = PasswordStore::new(p.join("data"), p.join("key"), p.join("auth"));
        let pass = "essai simultané synthétique 42!";
        store.setup_master_password(pass.into()).unwrap();
        for name in ["Pro", "Perso"] {
            store.add_password(name.into(), sample()).unwrap();
        }
        let view = project(&store, store.load().unwrap());
        let mut target = Target {
            categorie: "Pro".into(),
            index: 0,
            reference: view["Pro"][0].reference.clone(),
        };
        let valid = target.reference.clone();
        let store = std::sync::Mutex::new(store);
        let gate = std::sync::Barrier::new(4);
        std::thread::scope(|s| {
            for _ in 0..4 {
                s.spawn(|| {
                    gate.wait();
                    for _ in 0..3 {
                        selected(&store.lock().unwrap(), &target, |entry| {
                            assert_eq!(entry.mdp, sample().mdp);
                            Ok(())
                        })
                        .unwrap();
                    }
                });
            }
        });
        let mut store = store.into_inner().unwrap();
        for i in [0, 21, 42] {
            let replacement = if &valid[i..i + 1] == "A" { "B" } else { "A" };
            target.reference = valid.clone();
            target.reference.replace_range(i..i + 1, replacement);
            assert!(selected(&store, &target, |_| Ok(())).is_err());
        }
        target.reference = valid.clone();
        target.categorie = "Perso".into();
        assert!(selected(&store, &target, |_| Ok(())).is_err());
        target.categorie = "Pro".into();
        for _ in 0..3 {
            store.lock();
            store.unlock(pass.into()).unwrap();
            assert!(selected(&store, &target, |_| Ok(())).is_err());
            target.reference = project(&store, store.load().unwrap())["Pro"][0]
                .reference
                .clone();
            assert_ne!(target.reference, valid);
        }
        let mut other = sample();
        other.notes.push('!');
        store.update_password("Pro".into(), 0, other).unwrap();
        assert!(selected(&store, &target, |_| Ok(())).is_err());
    }

    #[test]
    fn stale_targets_reject_twins_and_metadata_changes() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        let mut store = PasswordStore::new(p.join("data"), p.join("key"), p.join("auth"));
        store
            .setup_master_password("phrase synthétique pour les tests".into())
            .unwrap();
        let mut row = sample();
        row.tags.push("initial".into());
        store
            .add_passwords(vec![("C".into(), row.clone()), ("C".into(), row)])
            .unwrap();
        let target = || Target {
            categorie: "C".into(),
            index: 0,
            reference: project(&store, store.load().unwrap())["C"][0]
                .reference
                .clone(),
        };
        let before = target();
        let initial = project(&store, store.load().unwrap());
        assert!(initial["C"][0].identity != initial["C"][1].identity);
        let wire = serde_json::to_string(&initial).unwrap();
        for row in &store.load().unwrap()["C"] {
            assert!(!wire.contains(&row.lineage));
        }
        store.delete_password("C".into(), 0).unwrap();
        assert!(selected(&store, &before, |_| Ok(())).is_err());
        let after = project(&store, store.load().unwrap());
        assert!(initial["C"][1].identity == after["C"][0].identity);
        let before = target();
        store
            .change_tag("initial", Some("nouveau".into()), None)
            .unwrap();
        assert!(selected(&store, &before, |_| Ok(())).is_err());
        store.lock();
        store
            .unlock("phrase synthétique pour les tests".into())
            .unwrap();
        assert!(after["C"][0].identity != project(&store, store.load().unwrap())["C"][0].identity);
        let row = sample();
        let original = reference(&[1; 32], "C", 0, &row);
        for changed in [
            PasswordEntry {
                icon_url: "icone".into(),
                ..row.clone()
            },
            PasswordEntry {
                favorite: true,
                ..row.clone()
            },
        ] {
            assert!(reference(&[1; 32], "C", 0, &changed) != original);
        }
    }

    #[test]
    fn targeted_access_rejects_stale_session_position_and_secondary_window() {
        assert!(main_only("main").is_ok());
        assert!(main_only("desktop-autofill").is_err());
        assert!(main_only("autre").is_err());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let mut store = PasswordStore::new(path.join("data"), path.join("key"), path.join("auth"));
        let pass = "phrase de test synthétique 1234!";
        store.setup_master_password(pass.into()).unwrap();
        store.add_password("Pro".into(), sample()).unwrap();
        let mut other = sample();
        other.mdp = "autre-accès".into();
        store.add_password("Pro".into(), other).unwrap();
        let view = project(&store, store.load().unwrap());
        let mut target = Target {
            categorie: "Pro".into(),
            index: 0,
            reference: view["Pro"][0].reference.clone(),
        };
        let mut copied = String::new();
        selected(&store, &target, |entry| {
            copied.push_str(&entry.mdp);
            Ok(())
        })
        .unwrap();
        assert_eq!(copied, sample().mdp);
        target.index = 1;
        assert!(selected(&store, &target, |_| Ok(())).is_err());
        target.index = 0;
        store.lock();
        assert!(selected(&store, &target, |_| Ok(())).is_err());
        store.unlock(pass.into()).unwrap();
        assert!(selected(&store, &target, |_| Ok(())).is_err());
    }
}
