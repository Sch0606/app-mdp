//! Un export métier explicite ne tient jamais lieu de réplique causale.
use super::fixture;
use crate::store::{PasswordStore, VaultState};

fn store(dir: &tempfile::TempDir) -> PasswordStore {
    let path = dir.path();
    PasswordStore::new(path.join("data"), path.join("key"), path.join("auth"))
}

#[test]
fn unrecognized_metadata_blocks_a_destructive_round_trip() {
    // Sonde en mémoire, sans fabriquer ni écrire un nouveau format de coffre.
    let mut probe = serde_json::to_value(VaultState::default()).unwrap();
    probe["sonde"] = true.into();
    assert!(serde_json::from_value::<VaultState>(probe).is_err());
}

#[test]
fn purge_survives_reopen_and_explicit_import_uses_a_fresh_identity() {
    const MASTER: &str = "phrase locale fictive";
    const NEXT: &str = "autre phrase locale fictive";
    const EXPORT: &str = "export fictif hors ligne";
    for rotate in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let mut vault = store(&dir);
        let kit = vault.setup_master_password(MASTER.into()).unwrap();
        let master = if rotate {
            vault
                .change_master_password(MASTER.into(), NEXT.into(), &kit)
                .unwrap();
            vault.unlock(NEXT.into()).unwrap();
            NEXT
        } else {
            MASTER
        };
        assert_eq!(vault.pairing_generation().unwrap().is_some(), rotate);
        vault.add_category("Test".into()).unwrap();
        let empty = vault.load_state().unwrap();
        let mut row = fixture();
        row.tags.clear();
        vault.add_password("Test".into(), row).unwrap();
        let original = vault.load().unwrap()["Test"][0].clone();
        let backup = vault.export_backup(EXPORT.into()).unwrap();
        let generation = vault.backup_generation().unwrap();
        vault.delete_password("Test".into(), 0).unwrap();
        vault.empty_trash().unwrap();
        vault.lock();
        drop(vault);

        let mut reopened = store(&dir);
        reopened.unlock(master.into()).unwrap();
        let purged = reopened.load_state().unwrap();
        assert!(purged.categories == empty.categories && purged.causal != empty.causal);
        assert!(purged.reserved_lineages().contains(&original.lineage));
        assert!(reopened.backup_generation().unwrap() == generation);
        // Une demande explicite peut créer une copie, sans annuler la purge.
        let restored = reopened.import_backup(EXPORT.into(), backup).unwrap();
        let mut copy = restored["Test"][0].clone();
        assert_ne!(copy.lineage, original.lineage);
        copy.lineage.clone_from(&original.lineage);
        assert_eq!(copy, original);
        drop(reopened);
        let mut again = store(&dir);
        again.unlock(master.into()).unwrap();
        assert!(again.load().unwrap() == restored);
    }
}
