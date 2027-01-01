use super::*;

const ACCOUNT: &str = "00000000-0000-4000-8000-000000000022";
const SESSION: &str = "00000000-0000-4000-8000-000000000033";
const VAULT: &str = "00000000-0000-4000-8000-000000000044";
const EMAIL: &str = "test@example.invalid";

#[test]
fn address_change_keeps_local_signup_only_for_the_same_account() {
    let dir = tempdir().unwrap();
    let storage = Memory::default();
    let path = dir.path();
    let new_email = "nouvelle@example.invalid";
    registration(path, &storage, EMAIL).unwrap();
    bind_registration(path, &storage, "autre@example.invalid", ACCOUNT).unwrap();
    let attempt = |account| bootstrap(path, &storage, new_email, account, SESSION, |_| Err(true));
    assert_eq!(attempt(ACCOUNT), Ok(Bootstrap::Skipped));
    bind_registration(path, &storage, EMAIL, ACCOUNT).unwrap();
    assert_eq!(attempt(ACCOUNT), Err(true));
    assert_eq!(attempt(VAULT), Ok(Bootstrap::Skipped));
}

#[test]
fn signup_and_resume_only_after_signed_ack() {
    let dir = tempdir().unwrap();
    let storage = Memory::default();
    let path = dir.path();
    let now = std::time::UNIX_EPOCH.elapsed().unwrap().as_secs();
    let mut exported = Vec::new();
    let mut first = None;
    for attempt in 1..=4 {
        let hash = registration(path, &storage, EMAIL).unwrap();
        let device = Device::load(path, &storage, || true).unwrap();
        assert_eq!(
            hash,
            data_encoding::HEXLOWER.encode(&digest("signup", &device.public).unwrap())
        );
        assert!(storage.read(&device.public.slot()).unwrap().is_some());
        let nonce = format!("00000000-0000-4000-8000-{attempt:012}");
        let mut count = 0;
        let result = bootstrap(path, &storage, EMAIL, ACCOUNT, SESSION, |body| {
            count += 1;
            let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
            exported.push(String::from_utf8(body).unwrap());
            if count == 1 {
                assert_eq!(
                    json,
                    serde_json::json!({"op":"bootstrapChallenge","commitment":hash})
                );
                return Ok(Secret::new(
                    serde_json::to_vec(&serde_json::json!({
                        "vault":VAULT,"nonce":nonce,"at":now
                    }))
                    .unwrap(),
                ));
            }
            assert_eq!(json["nonce"], nonce);
            assert_eq!(
                &json["data"],
                first.get_or_insert_with(|| json["data"].clone())
            );
            if attempt == 1 {
                return Err(true);
            }
            let entry: Entry = serde_json::from_value(json["data"]["entry"].clone()).unwrap();
            let Action::Create(profile) = &entry.change.action else {
                panic!()
            };
            assert!(profile.identity == device.public && profile.role == Role::Admin);
            let parse = |s: &str| -> Id {
                data_encoding::HEXLOWER
                    .decode(s.replace('-', "").as_bytes())
                    .unwrap()
                    .try_into()
                    .unwrap()
            };
            let scope = Scope {
                project: parse("01a2b39c-5985-74e8-9d0f-1a50a5f3d79c"),
                account: parse(ACCOUNT),
                vault: parse(VAULT),
            };
            let mut head = Head {
                number: 1,
                hash: digest("head", &(scope, &entry.change, entry.batch)).unwrap(),
            };
            if attempt == 2 {
                head.hash[0] ^= 1;
            }
            Ok(Secret::new(serde_json::to_vec(&head).unwrap()))
        });
        // Une tête déjà confirmée ne doit plus créer de défi orphelin.
        assert_eq!(count, if attempt == 4 { 0 } else { 2 });
        assert_eq!(
            result,
            match attempt {
                1 => Err(true),
                2 => Err(false),
                3 => Ok(Bootstrap::Confirmed),
                _ => Ok(Bootstrap::AlreadyConfirmed),
            }
        );
    }
    if let Some(output) = std::env::var_os("CLAVE_TEST_BOOTSTRAP") {
        fs::write(
            output,
            serde_json::to_vec(&(ACCOUNT, SESSION, VAULT, exported)).unwrap(),
        )
        .unwrap();
    }
}

#[test]
fn interrupted_proof_never_replaces_the_vault_or_lost_journal() {
    let dir = tempdir().unwrap();
    let storage = Memory::default();
    let path = dir.path();
    registration(path, &storage, &EMAIL.to_uppercase()).unwrap();
    bootstrap(
        path,
        &storage,
        "autre@example.invalid",
        ACCOUNT,
        SESSION,
        |_| panic!(),
    )
    .unwrap();
    let attempt = |vault: &str| {
        let mut calls = 0;
        let result = bootstrap(path, &storage, EMAIL, ACCOUNT, SESSION, |_| {
            calls += 1;
            if calls == 1 {
                return Ok(Secret::new(
                    serde_json::to_vec(&serde_json::json!({
                        "vault": vault, "nonce": SESSION, "at": 1_800_000_000
                    }))
                    .unwrap(),
                ));
            }
            Err(true)
        });
        (calls, result)
    };
    assert_eq!(attempt(VAULT), (2, Err(true)));
    assert_eq!(attempt(ACCOUNT), (1, Err(false)));
    let journal = fs::read_dir(path)
        .unwrap()
        .flatten()
        .map(|file| file.path())
        .find(|file| {
            file.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("device-root-")
                && file.extension().unwrap() == "json"
        })
        .unwrap();
    let saved = path.join("copie-test");
    fs::rename(&journal, &saved).unwrap();
    assert_eq!(attempt(VAULT), (0, Err(false)));
    assert!(!journal.exists());
    fs::rename(saved, journal).unwrap();
    assert_eq!(attempt(VAULT), (2, Err(true)));
}

#[test]
fn login_alone_never_creates_a_root() {
    let mut machine = Machine::new();
    let path = machine.dir.path();
    bootstrap(
        path,
        &machine.storage,
        EMAIL,
        ACCOUNT,
        SESSION,
        |_| panic!(),
    )
    .unwrap();
    let hash = registration(path, &machine.storage, EMAIL).unwrap();
    machine
        .storage
        .delete(&machine.device.public.slot())
        .unwrap();
    assert!(registration(path, &machine.storage, EMAIL).is_err());
    assert!(bootstrap(
        path,
        &machine.storage,
        EMAIL,
        ACCOUNT,
        SESSION,
        |_| panic!()
    )
    .is_err());
    assert!(machine.restart().is_err());
    assert_eq!(hash.len(), 64);
}
