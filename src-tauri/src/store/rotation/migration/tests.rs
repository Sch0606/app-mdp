use super::*;

const MASTER: &str = "phrase fictive de migration";

impl PasswordStore {
    /// Fabrique un véritable couple v4, sans appeler le chemin de création v6.
    pub(in crate::store) fn fixture_v4(&mut self, password: &str, state: &VaultState) -> String {
        let key = Self::generate_key();
        let code = Self::generate_recovery_key();
        let slot = Self::build_key_slot(&Self::normalize_recovery_key(&code), &key).unwrap();
        let auth = Self::build_auth_file(password, &key, Some(slot)).unwrap();
        self.vault_key = Some(key);
        self.write_auth_file(&auth).unwrap();
        self.seal_legacy(state).unwrap();
        code
    }
}

fn open(path: &Path) -> PasswordStore {
    PasswordStore::new(path.join("data"), path.join("key"), path.join("auth"))
}

fn legacy(path: &Path, v5: bool) -> (PasswordStore, String, String, VaultState) {
    let mut store = open(path);
    let mut state = VaultState::default();
    let row = PasswordEntry {
        lineage: PasswordStore::new_lineage(),
        plateforme: "Portail synthétique".into(),
        mdp: "mot de passe fictif".into(),
        email: "utilisateur@example.invalid".into(),
        notes: "notes fictives".into(),
        totp_secret: "JBSWY3DPEHPK3PXP".into(),
        favorite: true,
        site: "https://example.invalid".into(),
        icon_url: "icône".into(),
        tags: vec!["local".into()],
        created_at: 21,
        updated_at: 22,
        last_accessed: 23,
    };
    state.categories.insert("A".into(), vec![row.clone()]);
    state.tags.insert("local".into());
    state.tag_colors.insert("local".into(), TagColor::Blue);
    let now = PasswordStore::now();
    state.history.push(ActivityRecord {
        id: String::new(),
        categorie: "A".into(),
        action: "modification".into(),
        entry: PasswordEntry {
            mdp: "antérieur fictif".into(),
            ..row.clone()
        },
        timestamp: now,
        entry_index: 0,
    });
    for name in ["Groupe", "Vide"] {
        state.trashed_categories.push(TrashedCategory {
            id: name.into(),
            categorie: name.into(),
            timestamp: now,
        });
    }
    for group in [None, Some("Groupe".to_owned())] {
        state.trash.push(TrashRecord {
            categorie: group.clone().unwrap_or_else(|| "A".into()),
            entry: PasswordEntry {
                lineage: PasswordStore::new_lineage(),
                ..row.clone()
            },
            timestamp: now,
            group,
        });
    }
    let code = store.fixture_v4(MASTER, &state);
    let credential = if v5 {
        let credential = PasswordStore::new_biometric_credential();
        let mut rotation = store
            .prepare_rotation(
                MASTER,
                Some(&code),
                Some(&PasswordStore::decode_key(&credential).unwrap()),
            )
            .unwrap();
        rotation.header.version = 5;
        let bytes = Bundle::seal(rotation.header, &rotation.key, &state).unwrap();
        write_private_file(&store.legacy_file, &bytes).unwrap();
        write_private_file(&store.auth_file, br#"{"version":5,"format":"clave-vault"}"#).unwrap();
        store.vault_key = Some(rotation.key);
        credential.to_string()
    } else {
        store.vault_key_for_biometry().unwrap()
    };
    (store, code, credential, state)
}

#[test]
fn v4_v5_preserve_payload_archive_recovery_and_biometry() {
    for v5 in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, code, credential, initial) = legacy(dir.path(), v5);
        let source = fs::read(&store.legacy_file).unwrap();
        let generation = store.backup_generation().unwrap();
        let kit = store.auth_status().kit_id;
        store.lock();
        assert!(store.unlock("incorrect".into()).is_err());
        assert!(!store.data_file.exists());
        store.unlock(MASTER.into()).unwrap();
        assert_eq!(store.auth_status().kit_id, kit);
        assert!(store.backup_generation().unwrap() == generation);
        let state = store.load_state().unwrap();
        assert!(
            state.categories == initial.categories
                && state.tags == initial.tags
                && state.tag_colors == initial.tag_colors
        );
        assert!(
            state.trash == initial.trash && state.trashed_categories == initial.trashed_categories
        );
        assert_eq!(state.history[0].entry, initial.history[0].entry);
        let archive = backup_path(&store.legacy_file);
        assert!(fs::read(&archive).unwrap() == source);
        let bytes = fs::read_to_string(&store.data_file).unwrap();
        assert!(!bytes.contains("fictif") && !bytes.contains("JBSW") && !bytes.contains("causal"));
        assert_eq!(Bundle::parse(&bytes).unwrap().header.version, VERSION);
        assert!(serde_json::from_slice::<SealedVault>(RETIRED).is_err());
        assert!(serde_json::from_slice::<AuthFile>(RETIRED).is_err());
        assert!(fs::read(&store.legacy_file).unwrap() == RETIRED);
        let mut fresh = open(dir.path());
        fresh.unlock_biometric(&credential).unwrap();
        assert!(fs::read_to_string(&fresh.data_file).unwrap() == bytes);
        fresh.restore_history(0).unwrap();
        fresh
            .restore_trash(TrashTarget::Category("Groupe".into()))
            .unwrap();
        fresh
            .restore_trash(TrashTarget::Category("Vide".into()))
            .unwrap();
        fresh.lock();
        fresh
            .recover_with_key(code.replace('-', " "), "nouveau maître fictif".into())
            .unwrap();
        let result = fresh.load().unwrap();
        assert!(
            result["A"][0].mdp == "antérieur fictif"
                && result["A"][0].lineage == initial.categories["A"][0].lineage
        );
        assert!(result["Groupe"].len() == 1 && result["Vide"].is_empty());
        let target = tempfile::tempdir().unwrap();
        let mut restored = open(target.path());
        fs::copy(archive, &restored.legacy_file).unwrap();
        if !v5 {
            fs::copy(backup_path(&store.auth_file), &restored.auth_file).unwrap();
        }
        restored.unlock(MASTER.into()).unwrap();
        assert!(restored.load().unwrap() == initial.categories);
    }
}

#[test]
fn migration_checks_all_writes_and_never_uses_a_broken_destination() {
    for v5 in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let (s, _, _, initial) = legacy(dir.path(), v5);
        let auth = s.read_auth_file().unwrap();
        let raw = fs::read(&s.legacy_file).unwrap();
        for stop in [
            "source",
            "sauvegarde",
            "écriture",
            "synchronisé",
            "validation",
        ] {
            let mut writer = s.writer().unwrap();
            let result = s.migrate(&mut writer, &auth, None, |stage, path| {
                #[cfg(windows)]
                if stage == "source" {
                    assert!(fs::OpenOptions::new().write(true).open(path).is_err());
                }
                if stage == stop {
                    if stage == "validation" {
                        fs::write(path, b"incomplet")?;
                    } else {
                        return Err(std::io::Error::from(std::io::ErrorKind::StorageFull).into());
                    }
                }
                Ok(())
            });
            assert!(result.is_err() && !s.data_file.exists());
            assert!(fs::read(&s.legacy_file).unwrap() == raw);
            assert!(s.read_state(false).unwrap().0.categories == initial.categories);
        }
        let mut fresh = open(dir.path());
        fresh.unlock(MASTER.into()).unwrap();
        let v6 = fs::read(&s.data_file).unwrap();
        fs::write(&s.legacy_file, &raw).unwrap();
        if !v5 {
            s.write_auth_file(&auth).unwrap();
        }
        // Un ancien écrivain remplace son propre fichier, sans accès à la v6.
        assert!(fs::read(&s.data_file).unwrap() == v6);
        fs::write(&s.data_file, b"incomplet").unwrap();
        let mut fresh = open(dir.path());
        assert!(fresh.auth_status().configured);
        assert!(fresh.unlock(MASTER.into()).is_err());
        assert!(fs::read(&s.legacy_file).unwrap() == raw);
        fs::remove_file(&s.data_file).unwrap();
        assert!(fresh.unlock(MASTER.into()).is_err() && fresh.auth_status().configured);
    }
}

#[test]
fn restart_after_real_process_exit() {
    const TEST: &str = "store::rotation::migration::tests::restart_after_real_process_exit";
    if let Ok(action) = std::env::var("CLAVE_TEST_V6_ACTION") {
        let dir = std::env::current_dir().unwrap().canonicalize().unwrap();
        assert!(dir.starts_with(std::env::temp_dir().canonicalize().unwrap()));
        assert!(dir
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("clave-v6-test-"));
        let mut s = open(&dir);
        s.unlock(MASTER.into()).unwrap();
        match action.as_str() {
            "restaurer" => {
                s.restore_trash(0).unwrap();
            }
            "historique" => {
                s.restore_history(0).unwrap();
            }
            "purger" => s.delete_trash(0).unwrap(),
            _ => panic!("étape de migration non atteinte"),
        }
        panic!("point de publication non atteint");
    }
    let dir = tempfile::Builder::new()
        .prefix("clave-v6-test-")
        .tempdir()
        .unwrap();
    let (source, _, _, state) = legacy(dir.path(), false);
    let initial = fs::read(&source.legacy_file).unwrap();
    drop(source);
    let run = |action: &str, stage: &str| {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .current_dir(dir.path())
            .env("CLAVE_TEST_V6_ACTION", action)
            .env("CLAVE_TEST_V6_EXIT", stage)
            .args(["--exact", TEST])
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(49));
        open(dir.path())
    };
    for stage in ["sauvegarde", "écriture", "publication"] {
        let s = run("migration", stage);
        assert!(fs::read(&s.legacy_file).unwrap() == initial);
        assert_eq!(s.data_file.exists(), stage == "publication");
    }
    let mut store = open(dir.path());
    store.unlock(MASTER.into()).unwrap();
    assert!(store.load().unwrap() == state.categories);
    assert!(fs::read(&store.legacy_file).unwrap() == RETIRED);
    for action in ["historique", "restaurer", "purger"] {
        let before = store.load_state().unwrap();
        store = run(action, "vérifié");
        store.unlock(MASTER.into()).unwrap();
        assert!(store.load_state().unwrap() == before);
        store = run(action, "écrit");
        store.unlock(MASTER.into()).unwrap();
        let after = store.load_state().unwrap();
        assert!(before.causal != after.causal);
        match action {
            "historique" => assert!(after.categories["A"][0].mdp == "antérieur fictif"),
            "restaurer" => assert!(after.categories["A"].len() == 2 && after.trash.len() == 1),
            _ => assert!(after.trash.is_empty() && after.trashed_categories.len() == 1),
        }
    }
}

#[test]
fn first_unlock_can_use_a_legacy_biometric_credential_or_the_complete_kit() {
    for v5 in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let (mut original, code, credential, state) = legacy(dir.path(), v5);
        let target = tempfile::tempdir().unwrap();
        let mut recovery = open(target.path());
        fs::copy(&original.legacy_file, &recovery.legacy_file).unwrap();
        if !v5 {
            fs::copy(&original.auth_file, &recovery.auth_file).unwrap();
        }
        original.lock();
        original.unlock_biometric(&credential).unwrap();
        assert!(original.load().unwrap() == state.categories);
        original.lock();
        original.unlock(MASTER.into()).unwrap();
        assert!(original.trash().unwrap() == state.trash);
        recovery
            .recover_with_key(code, "nouveau mot de passe fictif".into())
            .unwrap();
        assert!(recovery.load().unwrap() == state.categories);
        assert!(recovery.trash().unwrap() == state.trash);
        assert!(recovery.data_file.exists());
    }
}

#[test]
fn damaged_source_or_archive_never_replaces_the_only_copy() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _, _, _) = legacy(dir.path(), false);
    let auth = store.read_auth_file().unwrap();
    let raw = fs::read(&store.legacy_file).unwrap();
    let mut broken = auth.clone();
    broken.recovery.as_mut().unwrap().wrapped_key.truncate(4);
    store.write_auth_file(&broken).unwrap();
    store.lock();
    assert!(store.unlock(MASTER.into()).is_err());
    assert!(fs::read(&store.legacy_file).unwrap() == raw && !store.data_file.exists());
    store.write_auth_file(&auth).unwrap();
    let copy = backup_path(&store.legacy_file);
    fs::write(&copy, b"archive tronquee").unwrap();
    assert!(store.unlock(MASTER.into()).is_err());
    assert!(fs::read(&store.legacy_file).unwrap() == raw && !store.data_file.exists());
    assert!(fs::read(&copy).unwrap() == b"archive tronquee");
}
