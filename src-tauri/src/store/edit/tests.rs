use super::*;
use crate::autofill::{save_candidate, CandidateAction, CredentialCandidate};
use crate::vault_view::reference;
use std::sync::Mutex;

const MASTER: &str = "phrase synthétique pour le test";

fn open(dir: &tempfile::TempDir) -> PasswordStore {
    let path = dir.path();
    PasswordStore::new(path.join("data"), path.join("key"), path.join("auth"))
}

fn target(store: &PasswordStore) -> Target {
    let state = store.load_state().unwrap();
    Target {
        categorie: "Test".into(),
        index: 0,
        reference: reference(&store.view_key[..], "Test", 0, &state.categories["Test"][0]),
    }
}

fn sample() -> PasswordEntry {
    PasswordEntry {
        plateforme: "Portail".into(),
        mdp: "sentinelle-initiale".into(),
        notes: "sentinelle-notes".into(),
        totp_secret: "sentinelle-code".into(),
        email: "exemple@example.com".into(),
        site: "https://example.com/".into(),
        tags: vec!["initial".into()],
        ..Default::default()
    }
}

#[test]
fn browser_update_and_draft_merge_then_reopen_before_and_after_rotation() {
    for rotate in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let mut store = open(&dir);
        let kit = store.setup_master_password(MASTER.into()).unwrap();
        let master = if rotate {
            let next = "autre phrase synthétique";
            store
                .change_master_password(MASTER.into(), next.into(), &kit)
                .unwrap();
            store.unlock(next.into()).unwrap();
            next
        } else {
            MASTER
        };
        store.add_password("Test".into(), sample()).unwrap();
        let original = target(&store);
        let store = Mutex::new(store);
        let candidate = CredentialCandidate {
            origin: sample().site,
            username: sample().email,
            password: "sentinelle-navigateur".into(),
            ..Default::default()
        };
        assert!(save_candidate(&store, &candidate).unwrap().action == CandidateAction::Update);
        let store = store.into_inner().unwrap();
        let current = target(&store);
        let draft = |base: &PasswordEntry| {
            let mut row = base.clone();
            row.email = "autre@example.com".into();
            row.tags.push("nouveau".into());
            row
        };
        assert!(matches!(
            store.edit_selected(original.clone(), None, draft),
            Err(StoreError::StaleEntry)
        ));
        store
            .edit_selected(current.clone(), Some(&original.reference), draft)
            .unwrap();
        let bytes = std::fs::read_to_string(&store.data_file).unwrap();
        assert!(!bytes.contains("sentinelle") && !bytes.contains("example.com"));
        // Le même couple de références ne peut pas rejouer le changement.
        assert!(matches!(
            store.edit_selected(current, Some(&original.reference), draft),
            Err(StoreError::StaleEntry)
        ));
        store
            .edit_selected(target(&store), None, PasswordEntry::clone)
            .unwrap();
        assert!(std::fs::read_to_string(&store.data_file).unwrap() == bytes);
        drop(store);

        let mut reopened = open(&dir);
        reopened.unlock(master.into()).unwrap();
        assert_eq!(reopened.pairing_generation().unwrap().is_some(), rotate);
        let state = reopened.load_state().unwrap();
        assert_eq!(state.history.len(), 3);
        assert_eq!(state.categories["Test"].len(), 1);
        let row = &state.categories["Test"][0];
        assert!(row.mdp == candidate.password && row.email == "autre@example.com");
        assert!(row.lineage == state.history[0].entry.lineage);
        assert!(row.notes == sample().notes && row.totp_secret == sample().totp_secret);
        assert!(row.tags == ["initial", "nouveau"]);
    }
}

#[test]
fn automatic_resolution_preserves_saved_secrets_and_independent_draft_changes() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = open(&dir);
    store.setup_master_password(MASTER.into()).unwrap();
    store.add_password("Test".into(), sample()).unwrap();
    let original = target(&store).reference;
    store
        .edit_selected(target(&store), None, |base| {
            let mut row = base.clone();
            row.mdp = "sentinelle-actuelle".into();
            row.totp_secret = "sentinelle-actuelle-code".into();
            row
        })
        .unwrap();
    let bytes = std::fs::read(&store.data_file).unwrap();
    let draft = |base: &PasswordEntry| {
        let mut row = base.clone();
        row.mdp = "sentinelle-brouillon".into();
        row.totp_secret = "sentinelle-brouillon-code".into();
        row.notes.clear();
        row
    };
    let current = target(&store);
    let change_site = |base: &PasswordEntry| {
        let mut row = base.clone();
        row.site = "https://autre.invalid".into();
        row
    };
    assert!(matches!(
        store.edit_selected(target(&store), Some(&original), change_site),
        Err(StoreError::EditConflict)
    ));
    assert!(std::fs::read(&store.data_file).unwrap() == bytes);
    let state = store.load_state().unwrap();
    let row = &state.categories["Test"][0];
    assert!(row.mdp == "sentinelle-actuelle" && row.notes == sample().notes);
    drop(state);
    store
        .edit_selected(current.clone(), Some(&original), draft)
        .unwrap();
    assert!(matches!(
        store.edit_selected(current, Some(&original), draft),
        Err(StoreError::StaleEntry)
    ));
    assert!(!std::fs::read_to_string(&store.data_file)
        .unwrap()
        .contains("sentinelle"));
    drop(store);
    let mut reopened = open(&dir);
    reopened.unlock(MASTER.into()).unwrap();
    let state = reopened.load_state().unwrap();
    let row = &state.categories["Test"][0];
    assert!(row.mdp == "sentinelle-actuelle" && row.totp_secret == "sentinelle-actuelle-code");
    assert!(row.notes.is_empty());
    assert_eq!(state.history.len(), 3);
}

#[test]
fn forged_expired_detached_and_foreign_bases_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = open(&dir);
    store.setup_master_password(MASTER.into()).unwrap();
    store.add_password("Test".into(), sample()).unwrap();
    store.add_password("Test".into(), sample()).unwrap();
    let original = target(&store).reference;
    let change = |row: &PasswordEntry| {
        let mut next = row.clone();
        next.notes.push('x');
        next
    };
    store.edit_selected(target(&store), None, change).unwrap();
    let reject = |store: &PasswordStore, base: &str| {
        assert!(matches!(
            store.edit_selected(target(store), Some(base), |_| panic!("base non validée")),
            Err(StoreError::StaleEntry)
        ));
    };
    reject(&store, &"x".repeat(43));
    store.lock();
    store.unlock(MASTER.into()).unwrap();
    reject(&store, &original);
    let before = target(&store).reference;
    store.edit_selected(target(&store), None, change).unwrap();
    store.edit_selected(target(&store), None, change).unwrap();
    reject(&store, &before);
    let previous = target(&store).reference;
    store.delete_password("Test".into(), 0).unwrap();
    reject(&store, &previous);
}
