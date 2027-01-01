use super::*;
use crate::store::rotation::archive::Context;
use sha2::Digest;

const SCOPE: Context = Context {
    project: [1; 16],
    owner: [2; 16],
    vault: [3; 16],
    epoch: 1,
    revision: 1,
};

fn hash(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

#[test]
fn daily_sync_point_rejects_stale_and_modified_documents_and_preserves_deletions() {
    let (_dir, s) = fixture();
    let key = [7; 32];
    let bound = s.sync_identity().unwrap().0;
    let (_, _, point, stamp) = s.reconcile(Context { revision: 0, ..SCOPE }, &key, None, &bound, false).unwrap();
    let mut point = point.unwrap();
    edit(&s, |e| e.mdp = "version plus récente".into());
    assert!(matches!(s.restore_sync_point(SCOPE, &key, &point, &stamp), Err(StoreError::StaleEntry)));
    let stamp = s.sync_stamp().unwrap();
    point[60] ^= 1;
    assert!(s.restore_sync_point(SCOPE, &key, &point, &stamp).is_err());
    point[60] ^= 1;
    assert!(s.restore_sync_point(SCOPE, &key, &point, &stamp).unwrap());
    assert_eq!(entry(&s).mdp, "initial fictif");
    let unchanged = s.sync_stamp().unwrap();
    assert!(!s.restore_sync_point(SCOPE, &key, &point, &unchanged).unwrap());
    assert_eq!(s.sync_stamp().unwrap(), unchanged);
    edit(&s, |e| {
        e.email = "autre@example.invalid".into();
        e.mdp = "autre mot de passe".into();
    });
    assert!(!s.restore_sync_point(SCOPE, &key, &point, &s.sync_stamp().unwrap()).unwrap());
    assert_eq!(entry(&s).mdp, "autre mot de passe");
    s.delete_password("C".into(), 0).unwrap();
    s.restore_sync_point(SCOPE, &key, &point, &s.sync_stamp().unwrap()).unwrap();
    assert!(s.load().unwrap()["C"].is_empty());
}

#[test]
fn restoration_advances_the_clock_and_preserves_history_and_removals() {
    let (_dir, s) = fixture();
    let sync = PasswordStore::generate_key();
    let point = s.cloud_document(SCOPE, &sync).unwrap();
    if let Some(path) = std::env::var_os("CLAVE_TEST_POINT") {
        use std::io::Write;
        fs::File::create_new(path)
            .unwrap()
            .write_all(&point)
            .unwrap();
    }
    let old = snapshot(&s);
    edit(&s, |e| {
        e.mdp = "version suivante".into();
        e.notes.clear();
    });
    let updated = snapshot(&s);
    let restore = |expected: &str| {
        s.restore_cloud_point(
            SCOPE,
            &sync,
            &point,
            &hash(&point),
            &hash(expected.as_bytes()),
        )
    };
    assert!(matches!(restore(&old), Err(StoreError::StaleEntry)));
    let original = s.load_state().unwrap();
    let before = original.causal.as_ref().unwrap();
    restore(&updated).unwrap();
    let state = s.load_state().unwrap();
    let after = state.causal.as_ref().unwrap();
    assert_eq!(
        after.clock[&before.author],
        before.clock[&before.author] + 1
    );
    assert!(state
        .history
        .iter()
        .any(|r| r.entry.mdp == "version suivante"));
    assert!(entry(&s).mdp == "initial fictif" && entry(&s).notes.is_empty());
    s.merge_snapshot(&updated).unwrap();
    assert!(entry(&s).mdp == "initial fictif");
    s.delete_password("C".into(), 0).unwrap();
    restore(&snapshot(&s)).unwrap();
    assert!(s.load().unwrap()["C"].is_empty() && s.trash().unwrap().len() == 1);
    s.empty_trash().unwrap();
    restore(&snapshot(&s)).unwrap();
    let state = s.load_state().unwrap();
    assert!(state.categories["C"].is_empty() && state.history.is_empty() && state.trash.is_empty());
    assert_eq!(state.causal.as_ref().unwrap().purged.len(), 1);
}

#[test]
fn wrong_context_corruption_and_changed_site_never_transfer_a_secret() {
    let (_dir, s) = fixture();
    let sync = PasswordStore::generate_key();
    let point = s.cloud_document(SCOPE, &sync).unwrap();
    let old = snapshot(&s);
    let attempt = |context, data: &[u8], digest| {
        s.restore_cloud_point(context, &sync, data, &digest, &hash(old.as_bytes()))
    };
    let mut broken = point.clone();
    broken[40] ^= 1;
    assert!(attempt(SCOPE, &broken, hash(&point)).is_err());
    assert!(attempt(SCOPE, &broken, hash(&broken)).is_err());
    for context in [
        Context {
            owner: [9; 16],
            ..SCOPE
        },
        Context {
            vault: [9; 16],
            ..SCOPE
        },
        Context {
            project: [9; 16],
            ..SCOPE
        },
        Context { epoch: 2, ..SCOPE },
        Context {
            revision: 2,
            ..SCOPE
        },
    ] {
        assert!(attempt(context, &point, hash(&point)).is_err());
    }
    broken[3] = b'5';
    assert!(attempt(SCOPE, &broken, hash(&broken)).is_err());
    assert!(snapshot(&s) == old);
    edit(&s, |e| {
        e.site = "https://autre.invalid".into();
        e.mdp = "nouvelle origine".into();
    });
    s.restore_cloud_point(
        SCOPE,
        &sync,
        &point,
        &hash(&point),
        &hash(snapshot(&s).as_bytes()),
    )
    .unwrap();
    assert!(entry(&s).mdp == "nouvelle origine");
}
