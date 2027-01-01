use super::*;

mod publication;

const MASTER: &str = "synthétique-ancien";
const NEXT: &str = "deuxième phrase fictive";

fn restart(path: &Path) -> PasswordStore {
    PasswordStore::new(path.join("data"), path.join("key"), path.join("auth"))
}

fn fixture() -> (tempfile::TempDir, PasswordStore, String) {
    let dir = tempfile::tempdir().unwrap();
    let mut store = restart(dir.path());
    let code = store.setup_master_password(MASTER.into()).unwrap();
    store
        .add_password(
            "Tests".into(),
            PasswordEntry {
                plateforme: "Portail".into(),
                mdp: "valeur synthétique".into(),
                notes: "privée".into(),
                totp_secret: "JBSWY3DPEHPK3PXP".into(),
                ..Default::default()
            },
        )
        .unwrap();
    (dir, store, code)
}

fn bundle(store: &PasswordStore) -> Bundle {
    Bundle::parse(&fs::read_to_string(&store.data_file).unwrap()).unwrap()
}

#[test]
fn one_complete_kit_recovers_on_a_clean_profile_with_matching_data_only() {
    let (_source, mut original, code) = fixture();
    let groups: Vec<_> = code.split('-').collect();
    assert_eq!(groups.len(), 8);
    let lines = [groups[..4].join("-"), groups[4..].join("-")];
    let normalized = PasswordStore::normalize_recovery_key(&lines.join("\n"));
    assert_eq!(
        data_encoding::BASE32_NOPAD
            .decode(normalized.as_bytes())
            .unwrap()
            .len(),
        20
    );
    let credential = PasswordStore::new_biometric_credential();
    for bundled in [false, true] {
        if bundled {
            let rotation = original
                .prepare_biometry(MASTER.into(), &code, Some(&credential))
                .unwrap();
            original.commit_rotation(rotation).unwrap();
        }
        let dir = tempfile::tempdir().unwrap();
        let mut other = restart(dir.path());
        assert!(other.recover_with_key(code.clone(), NEXT.into()).is_err());
        if !bundled {
            other
                .write_auth_file(&original.read_auth_file().unwrap())
                .unwrap();
            assert!(matches!(
                other.recover_with_key(code.clone(), NEXT.into()),
                Err(StoreError::MissingData)
            ));
        }
        // Uniquement les fichiers synthétiques de cette fixture, aucun secret système.
        fs::copy(&original.data_file, &other.data_file).unwrap();
        for line in &lines {
            assert!(matches!(
                other.recover_with_key(line.clone(), NEXT.into()),
                Err(StoreError::InvalidRecoveryKey)
            ));
        }
        other
            .recover_with_key(lines.join("\n"), NEXT.into())
            .unwrap();
        let mut reopened = restart(dir.path());
        assert!(reopened.unlock(MASTER.into()).is_err());
        assert!(reopened.unlock_biometric(&credential).is_err());
        reopened.unlock(NEXT.into()).unwrap();
        assert_eq!(reopened.load().unwrap()["Tests"][0].plateforme, "Portail");
        reopened.lock();
        reopened
            .recover_with_key(code.clone(), "troisième mot de passe".into())
            .unwrap();
        assert!(reopened.load().unwrap()["Tests"][0].notes == "privée");
    }
}

#[test]
fn old_envelope_and_cached_dek_cannot_decrypt_current_data() {
    let (dir, mut store, code) = fixture();
    let old_auth = fs::read(&store.auth_file).unwrap();
    let old_key = store.vault_key.clone().unwrap();
    let old_epoch = store.lock_epoch();
    let old_session = store.autofill_session().unwrap().to_string();
    let view_key = store.view_key.clone();
    store
        .change_master_password(MASTER.into(), NEXT.into(), &code)
        .unwrap();
    assert!(store.require_unlocked().is_err());
    assert_ne!(old_epoch, store.lock_epoch());
    assert!(!bool::from(view_key.ct_eq(&*store.view_key)));
    assert!(bundle(&store).open(&old_key).is_err());
    // Simule une interruption juste après le renommage, avant retrait de l’ancienne enveloppe.
    fs::write(&store.auth_file, old_auth).unwrap();
    let mut current = restart(dir.path());
    assert!(current.unlock(MASTER.into()).is_err());
    assert!(current
        .unlock_biometric(&STANDARD.encode(*old_key))
        .is_err());
    assert!(current.unlock_biometric(NEXT).is_err());
    current.unlock(NEXT.into()).unwrap();
    assert_ne!(current.autofill_session(), Some(old_session.as_str()));
    assert_eq!(current.load().unwrap()["Tests"][0].notes, "privée");
    current.lock();
    current
        .recover_with_key(code, "après récupération".into())
        .unwrap();
    assert!(restart(dir.path()).unlock(NEXT.into()).is_err());
}

#[test]
fn missing_or_incorrect_kit_and_reused_password_leave_the_vault_unchanged() {
    let (_dir, mut store, code) = fixture();
    let before = fs::read(&store.data_file).unwrap();
    for invalid in ["", "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA"] {
        assert!(store
            .change_master_password(MASTER.into(), NEXT.into(), invalid)
            .is_err());
    }
    assert!(store
        .change_master_password(MASTER.into(), MASTER.into(), &code)
        .is_err());
    assert!(store.recover_with_key(code, MASTER.into()).is_err());
    assert!(before == fs::read(&store.data_file).unwrap());
}

#[test]
fn kit_is_only_replaced_after_verification_and_preserves_intervening_edits() {
    let (dir, mut store, old) = fixture();
    let old_key = store.vault_key.clone().unwrap();
    let new = store.create_recovery_key(MASTER.into()).unwrap();
    assert!(store.confirm_kit(&old).is_err());
    assert!(store.confirm_kit("illisible").is_err());
    let auth = restart(dir.path()).read_auth_file().unwrap();
    assert!(PasswordStore::recovery_dek(&auth, &old).is_ok());
    assert!(PasswordStore::recovery_dek(&auth, &new).is_err());
    store.add_category("Pendant".into()).unwrap();
    store.confirm_kit(&new).unwrap();
    assert!(store.confirm_kit(&new).is_err());
    assert!(bundle(&store).open(&old_key).is_err());
    let mut current = restart(dir.path());
    assert!(current.recover_with_key(old, NEXT.into()).is_err());
    current.unlock(MASTER.into()).unwrap();
    current.lock();
    current.recover_with_key(new.clone(), NEXT.into()).unwrap();
    assert!(current.load().unwrap().contains_key("Pendant"));
    current.lock();
    restart(dir.path())
        .recover_with_key(new, "troisième mot de passe".into())
        .unwrap();
}

#[test]
fn cancelled_expired_locked_and_interrupted_kit_never_replace_the_old_one() {
    let (dir, mut store, old) = fixture();
    let new = store.create_recovery_key(MASTER.into()).unwrap();
    store.cancel_kit();
    assert!(store.confirm_kit(&new).is_err());
    let new = store.create_recovery_key(MASTER.into()).unwrap();
    store.pending_kit.as_mut().unwrap().created -= Duration::from_secs(301);
    store.lock_if_idle();
    assert!(store.confirm_kit(&new).is_err());
    let new = store.create_recovery_key(MASTER.into()).unwrap();
    store.lock();
    assert!(store.confirm_kit(&new).is_err());
    let new = store.create_recovery_key(MASTER.into()).unwrap();
    drop(store);
    let mut reopened = restart(dir.path());
    assert!(reopened.recover_with_key(new, NEXT.into()).is_err());
    reopened.recover_with_key(old, NEXT.into()).unwrap();
}

#[test]
fn biometric_replacement_then_revocation_survive_a_retained_system_secret() {
    let (dir, mut store, kit) = fixture();
    let legacy = store.vault_key_for_biometry().unwrap();
    let first = PasswordStore::new_biometric_credential();
    let enrollment = store
        .prepare_biometry(MASTER.into(), &kit, Some(&first))
        .unwrap();
    store.commit_rotation(enrollment).unwrap();
    let mut current = restart(dir.path());
    assert!(current.unlock_biometric(&legacy).is_err());
    current.unlock_biometric(&first).unwrap();
    let first_dek = current.vault_key.clone().unwrap();
    let second = PasswordStore::new_biometric_credential();
    let replacement = current
        .prepare_biometry(MASTER.into(), &kit, Some(&second))
        .unwrap();
    current.commit_rotation(replacement).unwrap();
    assert!(bundle(&current).open(&first_dek).is_err());
    assert!(current.unlock_biometric(&first).is_err());
    current.unlock_biometric(&second).unwrap();
    let second_dek = current.vault_key.clone().unwrap();
    let revocation = current.prepare_biometry(MASTER.into(), &kit, None).unwrap();
    current.commit_rotation(revocation).unwrap();
    // Le trousseau conserve ici intégralement son secret, même après révocation.
    let mut reopened = restart(dir.path());
    assert_eq!(reopened.biometric_enrollment().unwrap(), Some(false));
    assert!(bundle(&reopened).open(&second_dek).is_err());
    assert!(reopened.unlock_biometric(&second).is_err());
    assert!(reopened.unlock_biometric(MASTER).is_err());
    reopened.unlock(MASTER.into()).unwrap();
    reopened.lock();
    reopened.recover_with_key(kit, NEXT.into()).unwrap();
}

#[test]
fn first_enrollment_needs_only_the_master_password_and_keeps_every_other_access() {
    // Coffre neuf, puis coffre ayant déjà connu une rotation.
    for rotated in [false, true] {
        let (dir, mut store, kit) = fixture();
        let old_secret = store.vault_key_for_biometry().unwrap();
        let mut master = MASTER;
        if rotated {
            master = "troisième mot de passe";
            store
                .change_master_password(MASTER.into(), master.into(), &kit)
                .unwrap();
            store.unlock(master.into()).unwrap();
        }
        let generation = store.pairing_generation().unwrap();
        assert_eq!(generation.is_some(), rotated);
        assert!(!store.enrollment_needs_kit().unwrap());
        let secret = PasswordStore::new_biometric_credential();
        let before = fs::read(&store.data_file).unwrap();
        assert!(store
            .prepare_biometry(NEXT.into(), "", Some(&secret))
            .is_err());
        let enrollment = store
            .prepare_biometry(master.into(), "", Some(&secret))
            .unwrap();
        assert!(before == fs::read(&store.data_file).unwrap());
        // Une modification faite pendant l’invite du système est conservée.
        store.add_category("Pendant".into()).unwrap();
        store.commit_rotation(enrollment).unwrap();
        assert!(!store.has_session_key());

        let mut reopened = restart(dir.path());
        assert_eq!(reopened.biometric_enrollment().unwrap(), Some(true));
        assert!(reopened.recovery_status().1.is_none());
        if rotated {
            // L’extension déjà associée le reste.
            assert_eq!(reopened.pairing_generation().unwrap(), generation);
        }
        assert!(reopened.unlock_biometric(&old_secret).is_err());
        assert!(reopened.unlock_biometric(master).is_err());
        reopened.unlock_biometric(&secret).unwrap();
        assert!(reopened.load().unwrap().contains_key("Pendant"));
        // Remplacer ou retirer l’accès révoque une clé : le kit reste exigé.
        let other = PasswordStore::new_biometric_credential();
        for credential in [Some(other.as_str()), None] {
            assert!(matches!(
                reopened.prepare_biometry(master.into(), "", credential),
                Err(StoreError::KitRequired)
            ));
        }
        reopened.lock();
        reopened.unlock(master.into()).unwrap();
        reopened.lock();
        reopened.recover_with_key(kit, NEXT.into()).unwrap();
        assert!(restart(dir.path()).unlock_biometric(&secret).is_err());
    }
}

#[test]
fn failed_enrollment_and_delayed_os_reply_cannot_switch_the_vault() {
    let (dir, mut store, kit) = fixture();
    let secret = PasswordStore::new_biometric_credential();
    let before = fs::read(&store.data_file).unwrap();
    let pending = store
        .prepare_biometry(MASTER.into(), &kit, Some(&secret))
        .unwrap();
    drop(pending); // échec du trousseau avant publication
    let stale = store
        .prepare_biometry(MASTER.into(), &kit, Some(&secret))
        .unwrap();
    store.lock();
    store.unlock(MASTER.into()).unwrap();
    assert!(store.commit_rotation(stale).is_err());
    assert!(before == fs::read(&store.data_file).unwrap());
    assert!(restart(dir.path()).unlock_biometric(&secret).is_err());
    restart(dir.path())
        .recover_with_key(kit, NEXT.into())
        .unwrap();
}

#[test]
fn every_precommit_failure_keeps_the_last_verified_generation() {
    let (dir, mut store, code) = fixture();
    store
        .change_master_password(MASTER.into(), NEXT.into(), &code)
        .unwrap();
    store.unlock(NEXT.into()).unwrap();
    let before = fs::read(&store.data_file).unwrap();
    let candidate = store.prepare_rotation(MASTER, Some(&code), None).unwrap();
    let copy = || Rotation {
        header: serde_json::from_slice(&serde_json::to_vec(&candidate.header).unwrap()).unwrap(),
        key: candidate.key.clone(),
        epoch: candidate.epoch,
    };
    for stop in [
        Stage::Sealed,
        Stage::Created,
        Stage::Written,
        Stage::Synced,
        Stage::Verified,
    ] {
        let result = store.publish(copy(), false, |stage, _| {
            if stage == stop {
                return Err(std::io::Error::from(std::io::ErrorKind::StorageFull).into());
            }
            Ok(())
        });
        assert!(matches!(result, Err(StoreError::Io(_))));
        assert!(before == fs::read(&store.data_file).unwrap());
    }
    assert!(store
        .publish(copy(), false, |stage, path| {
            if stage == Stage::Synced {
                fs::write(path, b"incomplet")?;
            }
            Ok(())
        })
        .is_err());
    // Faire échouer le véritable renommage en retirant uniquement le temporaire de test.
    assert!(store
        .publish(copy(), false, |stage, path| {
            if stage == Stage::Verified {
                fs::remove_file(path)?;
            }
            Ok(())
        })
        .is_err());
    assert!(before == fs::read(&store.data_file).unwrap());
    let mut current = restart(dir.path());
    assert!(current.unlock(MASTER.into()).is_err());
    current.unlock(NEXT.into()).unwrap();
    current.lock();
    current
        .recover_with_key(code, "secours de test".into())
        .unwrap();
}

#[test]
fn generation_and_slots_are_authenticated_and_corruption_never_triggers_fallback() {
    let (dir, mut store, code) = fixture();
    store
        .change_master_password(MASTER.into(), NEXT.into(), &code)
        .unwrap();
    let pristine = fs::read(&store.data_file).unwrap();
    for field in ["generation", "recovery", "biometric", "payload"] {
        let mut damaged: Bundle = serde_json::from_slice(&pristine).unwrap();
        match field {
            "generation" => damaged.header.generation = STANDARD.encode([1; 32]),
            "recovery" => damaged.header.auth.recovery = None,
            "biometric" => damaged.header.biometric = Some("altéré".into()),
            _ => damaged.payload.pop().map(|_| ()).unwrap(),
        }
        let bytes = serde_json::to_vec(&damaged).unwrap();
        fs::write(&store.data_file, &bytes).unwrap();
        let mut opened = restart(dir.path());
        assert!(opened.unlock(NEXT.into()).is_err());
        assert!(opened
            .recover_with_key(code.clone(), MASTER.into())
            .is_err());
        assert!(!opened.has_session_key());
        assert!(fs::read(&store.data_file).unwrap() == bytes);
    }
    fs::write(&store.data_file, pristine).unwrap();
    restart(dir.path()).unlock(NEXT.into()).unwrap();
}

#[test]
fn independently_prepared_concurrent_rotations_have_only_one_winner() {
    let (dir, store, code) = fixture();
    let barrier = std::sync::Barrier::new(2);
    let outcome = std::thread::scope(|s| {
        let run = |password: &'static str| {
            let mut local = restart(dir.path());
            local.unlock(MASTER.into()).unwrap();
            let candidate = local.prepare_rotation(password, Some(&code), None).unwrap();
            barrier.wait();
            local.commit_rotation(candidate).is_ok()
        };
        let a = s.spawn(move || run(NEXT));
        let b = s.spawn(move || run("second test"));
        (a.join().unwrap(), b.join().unwrap())
    });
    assert_ne!(outcome.0, outcome.1);
    assert!(bundle(&store).open(store.require_key().unwrap()).is_err());
    assert_eq!(restart(dir.path()).unlock(NEXT.into()).is_ok(), outcome.0);
    assert_eq!(
        restart(dir.path()).unlock("second test".into()).is_ok(),
        outcome.1
    );
}

#[test]
fn backup_remains_independent_and_v6_saves_preserve_history_and_trash() {
    let (dir, mut store, kit) = fixture();
    let backup = store.export_backup("export synthétique".into()).unwrap();
    store.delete_password("Tests".into(), 0).unwrap();
    let before = store.load_state().unwrap();
    store
        .change_master_password(MASTER.into(), NEXT.into(), &kit)
        .unwrap();
    let mut current = restart(dir.path());
    current.unlock(NEXT.into()).unwrap();
    assert!(current.load_state().unwrap() == before);
    current
        .import_backup("export synthétique".into(), &backup)
        .unwrap();
    current.lock();
    current.unlock(NEXT.into()).unwrap();
    assert_eq!(
        current.load().unwrap()["Tests"][0].totp_secret,
        "JBSWY3DPEHPK3PXP"
    );
    assert_eq!(current.trash().unwrap().len(), 1);
    assert!(current.history().unwrap().len() > before.history.len());
}

#[test]
fn corrupted_candidate_during_kit_activation_keeps_previous_recovery() {
    let (dir, mut store, old) = fixture();
    let new = store.create_recovery_key(MASTER.into()).unwrap();
    let pending = store.pending_kit.take().unwrap();
    assert!(store
        .publish(pending.rotation, false, |stage, path| {
            if stage == Stage::Synced {
                fs::write(path, b"x")?;
            }
            Ok(())
        })
        .is_err());
    drop(store);
    let mut fresh = restart(dir.path());
    assert!(fresh.recover_with_key(new, NEXT.into()).is_err());
    fresh.recover_with_key(old, NEXT.into()).unwrap();
    assert!(fresh.load().unwrap().contains_key("Tests"));
}

#[test]
fn saved_pdf_is_verified_again_before_commit() {
    let (dir, mut store, old) = fixture();
    let code = store.create_recovery_key(MASTER.into()).unwrap();
    let other = dir.path().join("other.pdf");
    fs::write(&other, b"existing").unwrap();
    assert!(store.save_kit_pdf(&other, &code).is_err());
    assert_eq!(fs::read(&other).unwrap(), b"existing");
    let id = store.download_kit_pdf(dir.path(), &code).unwrap();
    let file = dir.path().join(format!("kit-de-secours-{id}.pdf"));
    assert!(store.activate_kit_pdf("ancien-numéro").is_err());
    assert_eq!(store.verify_kit_pdf(&file).unwrap(), id);
    assert!(store.verify_kit_pdf(&other).is_err());
    let bytes = fs::read(&file).unwrap();
    let before = fs::read(&store.data_file).unwrap();
    let mut changed = bytes.clone();
    changed[0] = 0;
    for bad in [
        vec![],
        bytes[..bytes.len() / 2].to_vec(),
        changed,
        vec![0; 16385],
    ] {
        fs::write(&file, bad).unwrap();
        assert!(store.activate_kit_pdf(&id).is_err());
        assert!(fs::read(&store.data_file).unwrap() == before);
    }
    fs::remove_file(&file).unwrap();
    assert!(store.activate_kit_pdf(&id).is_err());
    fs::write(&file, &bytes).unwrap();
    store.activate_kit_pdf(&id).unwrap();
    assert!(!store.auth_status().unlocked);
    let mut fresh = restart(dir.path());
    assert_eq!(fresh.auth_status().kit_id, Some(id.clone()));
    assert!(fresh.recover_with_key(old, NEXT.into()).is_err());
    fresh.recover_with_key(code, NEXT.into()).unwrap();
    assert_eq!(fresh.auth_status().kit_id, Some(id));
    assert_eq!(fresh.load().unwrap()["Tests"][0].plateforme, "Portail");
}

#[test]
fn interrupted_process_keeps_one_authoritative_kit() {
    // Réexécuter le même test dans un processus sans déverrouillage hérité.
    const CHILD: &str = "CLAVE_SYNTHETIC_KIT_EXIT";
    if let Ok(phase) = std::env::var(CHILD) {
        let path = std::env::current_dir().unwrap();
        // Sous macOS, /var est un lien vers /private/var : comparer les chemins résolus.
        let temp = std::env::temp_dir().canonicalize().unwrap();
        assert!(path.canonicalize().unwrap().starts_with(temp));
        assert!(path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("clave-transaction-"));
        assert!(matches!(phase.as_str(), "before" | "after"));
        let mut store = restart(&path);
        store.unlock(NEXT.into()).unwrap();
        let code = store.create_recovery_key(NEXT.into()).unwrap();
        let file = path.join(format!("{phase}.pdf"));
        let id = store.save_kit_pdf(&file, &code).unwrap();
        assert_eq!(store.verify_kit_pdf(&file).unwrap(), id);
        let pending = store.pending_kit.take().unwrap();
        store
            .publish(pending.rotation, false, |stage, _| {
                if (phase == "before" && stage == Stage::Verified)
                    || (phase == "after" && stage == Stage::Published)
                {
                    std::process::exit(42);
                }
                Ok(())
            })
            .unwrap();
        panic!("point d’arrêt non atteint");
    }
    let dir = tempfile::Builder::new()
        .prefix("clave-transaction-")
        .tempdir()
        .unwrap();
    let mut store = restart(dir.path());
    let old = store.setup_master_password(MASTER.into()).unwrap();
    store.add_category("Témoin".into()).unwrap();
    store
        .change_master_password(MASTER.into(), NEXT.into(), &old)
        .unwrap();
    let previous = fs::read(&store.data_file).unwrap();
    let old_id = store.auth_status().kit_id.unwrap();
    drop(store);
    for phase in ["before", "after"] {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .current_dir(dir.path())
            .env(CHILD, phase)
            .args([
                "--exact",
                "store::rotation::tests::interrupted_process_keeps_one_authoritative_kit",
            ])
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(42));
        let mut fresh = restart(dir.path());
        let pdf = fs::read_to_string(dir.path().join(format!("{phase}.pdf"))).unwrap();
        let code = &pdf.split_once("BT /F2 17 Tf 48 552 Td (").unwrap().1[..39];
        let current = fresh.auth_status();
        assert_eq!(restart(dir.path()).auth_status().kit_id, current.kit_id);
        if phase == "before" {
            assert!(fs::read(&fresh.data_file).unwrap() == previous);
            assert_eq!(current.kit_id.as_ref(), Some(&old_id));
            assert!(current.storage_warning.is_none());
            assert!(fresh.recover_with_key(code.into(), MASTER.into()).is_err());
            let dek = PasswordStore::recovery_dek(&fresh.read_auth_file().unwrap(), &old).unwrap();
            assert!(bundle(&fresh)
                .open(&dek)
                .unwrap()
                .categories
                .contains_key("Témoin"));
        } else {
            assert!(current.storage_warning.is_some());
            assert_eq!(current.kit_id, Some(kit::identifier(code)));
            assert!(fresh.recover_with_key(old.clone(), MASTER.into()).is_err());
            fresh.recover_with_key(code.into(), MASTER.into()).unwrap();
            assert!(fresh.load().unwrap().contains_key("Témoin"));
            assert!(fresh.auth_status().storage_warning.is_none());
            fresh.lock();
            fs::write(&fresh.data_file, &previous).unwrap();
            assert!(restart(dir.path()).auth_status().storage_warning.is_some());
        }
    }
}

#[test]
fn backup_origin_is_authenticated_and_merge_keeps_the_current_kit() {
    let (dir, mut store, old) = fixture();
    store
        .change_master_password(MASTER.into(), NEXT.into(), &old)
        .unwrap();
    store.unlock(NEXT.into()).unwrap();
    let password = "export-test fictif";
    let backup = store.export_backup(password.into()).unwrap();
    assert!(store
        .verify_backup(password.into(), &backup)
        .unwrap()
        .notice
        .contains("Même génération"));
    let new = store.create_recovery_key(NEXT.into()).unwrap();
    store.confirm_kit(&new).unwrap();
    store.unlock(NEXT.into()).unwrap();
    store.delete_password("Tests".into(), 0).unwrap();
    let current = store.pairing_generation().unwrap();
    let before = fs::read(&store.data_file).unwrap();
    let mut forged: BackupFile = serde_json::from_str(&backup).unwrap();
    forged.generation = current.clone();
    assert!(store
        .verify_backup(password.into(), serde_json::to_string(&forged).unwrap())
        .is_err());
    assert!(fs::read(&store.data_file).unwrap() == before);
    let verified = store.verify_backup(password.into(), &backup).unwrap();
    assert!(verified.notice.contains("Génération différente"));
    let (entries, durable) = store.merge_backup(verified).unwrap();
    assert!(durable);
    assert_eq!(entries.categories["Tests"][0].plateforme, "Portail");
    assert_eq!(store.pairing_generation().unwrap(), current);
    drop(store);
    let mut fresh = restart(dir.path());
    assert!(fresh.recover_with_key(old, MASTER.into()).is_err());
    fresh.recover_with_key(new, MASTER.into()).unwrap();
    assert_eq!(fresh.load().unwrap()["Tests"][0].notes, "privée");
}

#[test]
fn previous_v5_headers_and_v3_exports_still_open() {
    let (_dir, source, code) = fixture();
    let dir = tempfile::tempdir().unwrap();
    let mut store = restart(dir.path());
    let mut state = source.load_state().unwrap();
    state.causal = None;
    let mut candidate = source.prepare_rotation(NEXT, Some(&code), None).unwrap();
    candidate.header.kit_id = None;
    candidate.header.version = 5;
    let bytes = Bundle::seal(candidate.header, &candidate.key, &state).unwrap();
    write_private_file(&store.legacy_file, &bytes).unwrap();
    store.unlock(NEXT.into()).unwrap();
    let raw = fs::read_to_string(&store.data_file).unwrap();
    assert!(!raw.contains("kit_id"));
    assert_eq!(Bundle::parse(&raw).unwrap().header.version, VERSION);
    store.recover_with_key(code, MASTER.into()).unwrap();
    let salt = STANDARD.encode([4u8; 16]);
    let key = PasswordStore::argon_key("ancien12", &[4; 16]).unwrap();
    let aad = PasswordStore::backup_associated_data(3, KDF_NAME, KDF_ITERATIONS, &salt);
    let json = serde_json::to_string(&BackupFile {
        version: 3,
        generation: None,
        kdf: KDF_NAME.into(),
        iterations: KDF_ITERATIONS,
        salt,
        payload: PasswordStore::encrypt_payload_with_aad(
            &key,
            br#"{"Archive":[{"plateforme":"Exemple","email":"","mdp":"abc"}]}"#,
            &aad,
        )
        .unwrap(),
    })
    .unwrap();
    let verified = store.verify_backup("ancien12".into(), json).unwrap();
    assert!(verified.notice.contains("Génération inconnue"));
    assert_eq!(
        store.merge_backup(verified).unwrap().0.categories["Archive"][0].mdp,
        "abc"
    );
}

#[test]
fn identity_is_confirmed_without_reopening_the_vault() {
    let (_dir, mut store, _) = fixture();
    let (epoch, session) = (
        store.lock_epoch(),
        store.autofill_session().unwrap().to_owned(),
    );
    assert!(store.confirm_password(MASTER).is_ok());
    assert!(matches!(
        store.confirm_password(NEXT),
        Err(StoreError::InvalidPassword)
    ));
    assert_eq!(store.lock_epoch(), epoch);
    assert_eq!(store.autofill_session(), Some(session.as_str()));
    store.lock();
    assert!(matches!(
        store.confirm_password(MASTER),
        Err(StoreError::Locked)
    ));
}
