//! Arrêt réel du processus sur le chemin de publication vérifiée existant.
//! Seuls des magasins fictifs, sous le répertoire temporaire, sont utilisés.
use super::*;

const CHILD: &str = "CLAVE_SYNTHETIC_PUBLICATION_STAGE";
const PREFIX_DIR: &str = "clave-publication-";
const BEFORE: &str = "avant";
const AFTER: &str = "après";

#[test]
fn current_readers_reject_an_unknown_outer_version_in_memory() {
    let (_dir, store, kit) = fixture();
    let state = store.load_state().unwrap();
    let mut sealed = store.seal_v4(&state).unwrap();
    sealed.version = u8::MAX;
    assert!(matches!(
        store.open_sealed_vault(&sealed),
        Err(StoreError::UnsupportedFormat)
    ));
    let rotation = store.prepare_rotation(NEXT, Some(&kit), None).unwrap();
    let bytes = Bundle::seal(rotation.header, &rotation.key, &state).unwrap();
    let mut bundle: Bundle = serde_json::from_slice(&bytes).unwrap();
    bundle.header.version = u8::MAX;
    assert!(matches!(
        Bundle::parse(&serde_json::to_string(&bundle).unwrap()),
        Err(StoreError::UnsupportedFormat)
    ));
}

fn candidate(store: &PasswordStore) -> VaultState {
    let mut state = store.load_state().unwrap();
    let before = state.clone();
    let row = &mut state.categories.get_mut("Test").unwrap()[0];
    state.history.push(ActivityRecord {
        id: "version-test".into(),
        categorie: "Test".into(),
        action: "modification".into(),
        entry: row.clone(),
        timestamp: 123,
        entry_index: 0,
    });
    row.mdp = "nouvelle valeur fictive".into();
    row.email = "nouveau@example.invalid".into();
    row.updated_at = 123;
    causal::Ledger::record(&before, &mut state, None, &BTreeSet::new()).unwrap();
    state
}

fn interrupt(phase: &str) -> ! {
    let path = std::env::current_dir().unwrap().canonicalize().unwrap();
    assert!(matches!(phase, BEFORE | AFTER));
    assert!(path.starts_with(std::env::temp_dir().canonicalize().unwrap()));
    assert!(path
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with(PREFIX_DIR));
    let mut store = restart(&path);
    let bundled = store.pairing_generation().unwrap().is_some();
    store
        .unlock(if bundled { NEXT } else { MASTER }.into())
        .unwrap();
    let state = candidate(&store);
    let key = store.require_key().unwrap();
    let bytes = Bundle::seal(bundle(&store).header, key, &state).unwrap();
    store
        .verified_replace(bytes, &state, Some(key), |stage, _| {
            if stage == Stage::Verified && phase == BEFORE {
                std::process::exit(41);
            }
            Ok(())
        })
        .unwrap();
    assert_eq!(phase, AFTER);
    std::process::exit(42);
}

#[test]
fn abrupt_exit_before_and_after_verified_replace_v6() {
    if let Ok(phase) = std::env::var(CHILD) {
        interrupt(&phase);
    }
    for rotate in [false, true] {
        let dir = tempfile::Builder::new()
            .prefix(PREFIX_DIR)
            .tempdir()
            .unwrap();
        let mut store = restart(dir.path());
        let kit = store.setup_master_password(MASTER.into()).unwrap();
        store
            .add_password(
                "Test".into(),
                PasswordEntry {
                    plateforme: "Portail".into(),
                    mdp: "valeur fictive".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        let password = if rotate {
            store
                .change_master_password(MASTER.into(), NEXT.into(), &kit)
                .unwrap();
            store.unlock(NEXT.into()).unwrap();
            NEXT
        } else {
            MASTER
        };
        let old = store.load_state().unwrap();
        let new = candidate(&store);
        let generation = store.backup_generation().unwrap();
        drop(store);
        for (phase, code, expected) in [(BEFORE, 41, &old), (AFTER, 42, &new)] {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .current_dir(dir.path())
                .env(CHILD, phase)
                .args([
                    "--exact",
                    "store::rotation::tests::publication::abrupt_exit_before_and_after_verified_replace_v6",
                ])
                .status()
                .unwrap();
            assert_eq!(status.code(), Some(code));
            let mut fresh = restart(dir.path());
            fresh.unlock(password.into()).unwrap();
            assert_eq!(fresh.pairing_generation().unwrap().is_some(), rotate);
            assert!(fresh.backup_generation().unwrap() == generation);
            assert!(&fresh.load_state().unwrap() == expected);
        }
    }
}
