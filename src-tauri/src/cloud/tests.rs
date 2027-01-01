use super::*;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

mod mfa_flow;
#[cfg(all(debug_assertions, portail_embarque))]
mod real_email;
pub(super) use mfa_flow::approve_pairing;

#[cfg(all(windows, debug_assertions))]
mod windows_otp;

#[derive(Default)]
struct Fake {
    captcha: Option<Zeroizing<String>>,
    responses: VecDeque<Result<Value, Error>>,
    calls: Vec<(Endpoint, Value, Option<String>)>,
    before_reply: Option<Box<dyn FnOnce() + Send>>,
}

impl Transport for Fake {
    fn replace_captcha(&mut self, proof: Option<Zeroizing<String>>) -> Option<Zeroizing<String>> {
        std::mem::replace(&mut self.captcha, proof)
    }

    fn registration(&self, _: &str) -> Result<transport::Registration, Error> {
        Ok(transport::Registration {
            clave_device_v1: "ab".repeat(32),
        })
    }

    fn request(
        &mut self,
        endpoint: Endpoint,
        body: Vec<u8>,
        bearer: Option<&str>,
    ) -> Result<Zeroizing<Vec<u8>>, Error> {
        self.calls.push((
            endpoint,
            serde_json::from_slice(&body).unwrap(),
            bearer.map(str::to_owned),
        ));
        if let Some(check) = self.before_reply.take() {
            check();
        }
        self.responses
            .pop_front()
            .expect("appel inattendu")
            .map(|value| Zeroizing::new(serde_json::to_vec(&value).unwrap()))
    }
}

fn tokens(number: u8) -> Value {
    json!({
        "user": { "id": "test", "email_confirmed_at": "2026-01-01T00:00:00Z", "is_anonymous": false, "factors": [] },
        "access_token": format!("access-{number}"),
        "refresh_token": format!("refresh-{number}"),
        "expires_in": 3600
    })
}

const EMAIL: &str = "test@example.invalid";
fn password() -> Zeroizing<String> {
    Zeroizing::new("mot de passe du compte fictif".into())
}
fn signed_in() -> (Auth, Fake) {
    let mut auth = Auth::default();
    let mut client = Fake::default();
    client.responses.push_back(Ok(tokens(1)));
    assert_eq!(
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
        Ok(Status::Connecte)
    );
    (auth, client)
}

#[test]
fn captcha_is_sent_once_to_auth_and_never_used_for_another_attempt() {
    for (endpoint, action) in [
        (Endpoint::SignIn, Action::SignIn(EMAIL.into(), password())),
        (Endpoint::SignUp, Action::SignUp(EMAIL.into(), password())),
        (Endpoint::Recover, Action::Security(Security::Recover(EMAIL.into()))),
        (Endpoint::Resend, Action::Resend(EMAIL.into())),
    ] {
        let mut client = Fake::default();
        client.replace_captcha(Some(String::from("preuve-fictive").into()));
        client.responses.push_back(Err(Error::Unavailable));
        let _ = Auth::default().handle(&mut client, action);
        assert_eq!(client.calls.len(), 1);
        let (target, body, bearer) = &client.calls[0];
        assert_eq!(*target, endpoint);
        assert_eq!(body["gotrue_meta_security"]["captcha_token"], "preuve-fictive");
        assert_eq!(body["email"], EMAIL);
        assert!(bearer.is_none() && client.captcha.is_none());
        client.responses.push_back(Err(Error::Unavailable));
        let _ = Auth::default().handle(&mut client, Action::SignIn(EMAIL.into(), password()));
        assert!(client.calls[1].1.get("gotrue_meta_security").is_none());
    }
}

#[test]
fn signup_rejects_invalid_passwords_before_network() {
    let mut auth = Auth::default();
    let mut client = Fake::default();
    for input in [
        "🔒".repeat(11),
        " ".repeat(12),
        "a".repeat(72),
        "Mot de passe 123!".into(),
        "🔒".repeat(12),
        "a".repeat(73),
        "界".repeat(25),
        "🔒".repeat(19),
        "exemple\nmultiligne".into(),
    ] {
        let action = Action::SignUp(EMAIL.into(), Zeroizing::new(input));
        assert!(auth.handle(&mut client, action).is_err());
    }
    assert!(client.calls.is_empty());
}

#[test]
fn signup_preserves_unicode_and_spaces_and_accepts_exact_limits() {
    let mut auth = Auth::default();
    let mut client = Fake::default();
    for input in [
        "  un été ici  ".to_owned(),
        format!("{}🔑", "🔒".repeat(11)),
        format!("{}{}", "e\u{301}".repeat(5), "àé"),
        format!("{}à", "é".repeat(35)),
        format!("{}b", "a".repeat(71)),
    ] {
        client.responses.push_back(Ok(json!({"id":"test"})));
        let action = Action::SignUp(EMAIL.into(), Zeroizing::new(input.clone()));
        assert_eq!(auth.handle(&mut client, action), Ok(Status::Confirmation));
        assert!(client.calls.last().unwrap().1["password"].as_str() == Some(input.as_str()));
    }
}

#[test]
fn login_preserves_existing_credentials_without_the_new_signup_limits() {
    for input in [" ancien ".to_owned(), "界".repeat(25)] {
        let mut auth = Auth::default();
        let mut client = Fake::default();
        client.responses.push_back(Ok(tokens(1)));
        let action = Action::SignIn(EMAIL.into(), Zeroizing::new(input.clone()));
        assert_eq!(auth.handle(&mut client, action), Ok(Status::Connecte));
        assert!(client.calls[0].1["password"].as_str() == Some(input.as_str()));
    }
}

#[test]
fn password_warning_does_not_block_legacy_login_or_leak_details() {
    let profile = Profile::new();
    let mut auth = profile.start();
    let mut client = Fake::default();
    let mut session = tokens(1);
    session["weak_password"] = json!({"message":"confidentiel","reasons":["length"]});
    client.responses.push_back(Ok(session));
    let action = Action::SignIn(EMAIL.into(), Zeroizing::new("ancien".to_owned()));
    assert_eq!(
        auth.handle(&mut client, action),
        Ok(Status::ConnecteARenforcer)
    );
    assert_eq!(
        serde_json::to_string(&auth.status()).unwrap(),
        r#""connecte_a_renforcer""#
    );
    assert_eq!(profile.start().status(), Status::EnAttente);
    assert_eq!(client.calls.len(), 1);
}

#[test]
fn confirmation_and_sign_in_only_exchange_cloud_fields() {
    let mut auth = Auth::default();
    let mut client = Fake::default();
    client
        .responses
        .extend([Ok(json!({"id":"test"})), Ok(json!({})), Ok(tokens(1))]);
    assert_eq!(
        auth.handle(&mut client, Action::SignUp(EMAIL.into(), password())),
        Ok(Status::Confirmation)
    );
    assert_eq!(
        client.calls[0],
        (
            Endpoint::SignUp,
            json!({"email":EMAIL,"password":password().as_str(),"data":{"clave_device_v1":"ab".repeat(32)}}),
            None
        )
    );
    assert_eq!(
        auth.handle(&mut client, Action::Resend(EMAIL.into())),
        Ok(Status::Confirmation)
    );
    assert_eq!(
        client.calls[1],
        (
            Endpoint::Resend,
            json!({"type":"signup","email":EMAIL}),
            None
        )
    );
    assert_eq!(auth.status(), Status::Deconnecte);
    assert_eq!(
        auth.handle(
            &mut client,
            Action::Verify(EMAIL.into(), Zeroizing::new("123456".into()))
        ),
        Ok(Status::Connecte)
    );
    assert_eq!(
        client.calls[2],
        (
            Endpoint::Verify,
            json!({"type":"signup","email":EMAIL,"token":"123456"}),
            None
        )
    );
    assert_eq!(
        serde_json::to_string(&auth.status()).unwrap(),
        r#""connecte""#
    );
}

#[test]
fn email_code_rejects_malformed_input_before_network() {
    let mut auth = Auth::default();
    let mut client = Fake::default();
    for code in [
        "",
        "12345",
        "1234567",
        "12345678",
        "1234567890",
        "12345a",
        "123 456",
        " 123456",
        "123456\n",
        "１２３４５６",
        "12é34",
    ] {
        let action = Action::Verify(EMAIL.into(), Zeroizing::new(code.into()));
        assert_eq!(
            auth.handle(&mut client, action),
            Err(Error::InvalidCodeFormat)
        );
    }
    assert!(client.calls.is_empty());
    assert_eq!(auth.status(), Status::Deconnecte);
}

#[test]
fn email_code_preserves_leading_zeroes_and_never_retries_automatically() {
    let mut auth = Auth::default();
    let mut client = Fake::default();
    let verify = || Action::Verify(EMAIL.into(), Zeroizing::new("000042".into()));
    client.responses.extend([
        Err(Error::InvalidCode),
        Err(Error::Limited),
        Ok(tokens(1)),
        Ok(json!({})),           // Déconnexion
        Err(Error::InvalidCode), // Code déjà consommé
    ]);
    for error in [Error::InvalidCode, Error::Limited] {
        assert_eq!(auth.handle(&mut client, verify()), Err(error));
        assert_eq!(auth.status(), Status::Deconnecte);
    }
    assert_eq!(client.calls.len(), 2);
    assert_eq!(auth.handle(&mut client, verify()), Ok(Status::Connecte));
    assert_eq!(
        client.calls[2],
        (
            Endpoint::Verify,
            json!({"type":"signup","email":EMAIL,"token":"000042"}),
            None
        )
    );
    assert_eq!(
        auth.handle(&mut client, Action::SignOut),
        Ok(Status::Deconnecte)
    );
    assert_eq!(auth.handle(&mut client, verify()), Err(Error::InvalidCode));
    assert_eq!(auth.status(), Status::Deconnecte);
    assert_eq!(client.calls.len(), 5);
}

#[test]
fn failed_signup_resend_and_verification_do_not_retry_or_save_a_session() {
    let profile = Profile::new();
    let mut auth = profile.start();
    let mut client = Fake::default();
    for failure in [Error::Unavailable, Error::Limited, Error::InvalidResponse] {
        for (endpoint, action) in [
            (Endpoint::SignUp, Action::SignUp(EMAIL.into(), password())),
            (Endpoint::Resend, Action::Resend(EMAIL.into())),
            (
                Endpoint::Verify,
                Action::Verify(EMAIL.into(), Zeroizing::new("000042".into())),
            ),
        ] {
            client.responses.push_back(Err(failure));
            let before = client.calls.len();
            assert_eq!(auth.handle(&mut client, action), Err(failure));
            auth.refresh_if_due(&mut client);
            assert_eq!(client.calls.len(), before + 1);
            assert_eq!(client.calls[before].0, endpoint);
            assert_eq!(auth.status(), Status::Deconnecte);
            assert!(profile.keychain.lock().unwrap().bytes.is_none());
            assert_eq!(profile.start().status(), Status::Deconnecte);
        }
    }
}

#[test]
fn verification_only_saves_a_complete_confirmed_session() {
    let profile = Profile::new();
    let mut auth = profile.start();
    let mut client = Fake::default();
    let verify = || Action::Verify(EMAIL.into(), Zeroizing::new("000000".into()));
    let mut unconfirmed = tokens(1);
    unconfirmed["user"]["email_confirmed_at"] = Value::Null;
    let mut anonymous = tokens(1);
    anonymous["user"]["is_anonymous"] = json!(true);
    let mut incomplete = tokens(1);
    incomplete["refresh_token"] = json!("");
    for response in [unconfirmed, anonymous, incomplete, json!({})] {
        client.responses.push_back(Ok(response));
        assert_eq!(
            auth.handle(&mut client, verify()),
            Err(Error::InvalidResponse)
        );
        assert_eq!(auth.status(), Status::Deconnecte);
        assert!(profile.keychain.lock().unwrap().bytes.is_none());
    }
    client.responses.push_back(Ok(tokens(2)));
    assert_eq!(
        auth.handle(&mut client, verify()),
        Ok(Status::ConnectePersistant)
    );
    drop(auth);
    let (record, _) = profile.start().restoring.unwrap();
    assert!(record.refresh == "refresh-2");
}

#[test]
fn signup_rejects_an_automatic_session_and_invalid_responses() {
    let mut auth = Auth::default();
    let mut client = Fake::default();
    let mut unconfirmed = tokens(1);
    unconfirmed["user"]["email_confirmed_at"] = Value::Null;
    client.responses.extend([
        Ok(tokens(1)),
        Ok(json!({})),
        Ok(unconfirmed),
        Err(Error::NotConfirmed),
    ]);
    assert_eq!(
        auth.handle(&mut client, Action::SignUp(EMAIL.into(), password())),
        Err(Error::Configuration)
    );
    assert_eq!(client.calls[1].0, Endpoint::SignOut);
    assert_eq!(
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
        Err(Error::InvalidResponse)
    );
    assert_eq!(
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
        Ok(Status::Confirmation)
    );
    assert_eq!(auth.status(), Status::Deconnecte);
}

#[test]
fn offline_retry_rotates_both_tokens_and_cannot_reopen_after_logout() {
    let (mut auth, mut client) = signed_in();
    auth.refresh_if_due(&mut client);
    assert_eq!(client.calls.len(), 1);
    client.responses.extend([
        Err(Error::Unavailable),
        Ok(tokens(2)),
        Ok(tokens(3)),
        Ok(Value::Null),
    ]);
    auth.session.as_mut().unwrap().wall = SystemTime::now();
    auth.refresh_if_due(&mut client);
    assert_eq!(auth.status(), Status::EnAttente);
    auth.refresh_if_due(&mut client);
    assert_eq!(client.calls.len(), 2);
    for _ in 0..2 {
        auth.session.as_mut().unwrap().next = Instant::now();
        auth.refresh_if_due(&mut client);
        assert_eq!(auth.status(), Status::Connecte);
    }
    assert_eq!(
        client.calls[3],
        (
            Endpoint::Refresh,
            json!({"refresh_token":"refresh-2"}),
            None
        )
    );
    assert_eq!(
        auth.handle(&mut client, Action::SignOut),
        Ok(Status::Deconnecte)
    );
    assert_eq!(
        client.calls[4],
        (Endpoint::SignOut, json!({}), Some("access-3".into()))
    );
    auth.refresh_if_due(&mut client);
    assert!(auth.session.is_none());
}

#[test]
fn revoked_or_substituted_sessions_are_forgotten() {
    let mut other = tokens(2);
    other["user"]["id"] = json!("autre");
    for response in [Err(Error::Revoked), Ok(other), Ok(json!({}))] {
        let (mut auth, mut client) = signed_in();
        client.responses.push_back(response);
        auth.session.as_mut().unwrap().next = Instant::now();
        auth.refresh_if_due(&mut client);
        assert_eq!(auth.status(), Status::Expire);
        assert!(auth.session.is_none());
    }
}

#[test]
fn offline_logout_always_forgets_the_session() {
    let (mut auth, mut client) = signed_in();
    client.responses.push_back(Err(Error::Unavailable));
    assert_eq!(
        auth.handle(&mut client, Action::SignOut),
        Ok(Status::DeconnecteLocalement)
    );
    assert!(auth.session.is_none());
}

#[test]
fn only_main_can_access_cloud_even_when_unconfigured() {
    let cloud = Cloud(None);
    assert!(async_runtime::block_on(cloud.execute("desktop-autofill", Action::Status)).is_err());
    assert_eq!(
        async_runtime::block_on(cloud.execute("main", Action::Status)),
        Ok(Status::NonConfigure)
    );
}

#[test]
fn worker_keeps_credentials_private_and_serializes_commands() {
    let mut client = Fake::default();
    client.responses.extend([Ok(tokens(1)), Ok(Value::Null)]);
    let cloud = Cloud::start(client, None);
    async_runtime::block_on(async {
        let login = Action::SignIn(EMAIL.into(), password());
        assert_eq!(cloud.execute("main", login).await, Ok(Status::Connecte));
        assert!(cloud
            .execute("desktop-autofill", Action::SignOut)
            .await
            .is_err());
        assert_eq!(
            cloud.execute("main", Action::Status).await,
            Ok(Status::Connecte)
        );
        assert_eq!(
            cloud.execute("main", Action::SignOut).await,
            Ok(Status::Deconnecte)
        );
        assert_eq!(
            cloud.execute("main", Action::Status).await,
            Ok(Status::Deconnecte)
        );
    });
}

#[derive(Default)]
struct Keychain {
    bytes: Option<storage::Secret>,
    locked: bool,
    fail_write: bool,
    fail_delete: bool,
}

type MockStore = Arc<Mutex<Keychain>>;
impl storage::Backend for MockStore {
    fn read(&self, _: &str) -> Result<Option<storage::Secret>, ()> {
        let inner = self.lock().unwrap();
        if inner.locked {
            return Err(());
        }
        Ok(inner.bytes.clone())
    }

    fn write(&self, _: &str, data: &[u8]) -> Result<(), ()> {
        let mut inner = self.lock().unwrap();
        if inner.fail_write || inner.locked {
            return Err(());
        }
        inner.bytes = Some(Zeroizing::new(data.to_vec()));
        Ok(())
    }

    fn delete(&self, _: &str) -> Result<(), ()> {
        let mut inner = self.lock().unwrap();
        if inner.fail_delete || inner.locked {
            return Err(());
        }
        inner.bytes = None;
        Ok(())
    }
}

struct Profile {
    dir: tempfile::TempDir,
    keychain: MockStore,
}

impl Profile {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
            keychain: Default::default(),
        }
    }

    fn start(&self) -> Auth {
        Auth::restore(Some(Storage::new(
            self.dir.path().into(),
            self.keychain.clone(),
        )))
    }

    fn saved() -> (Self, Auth, Fake) {
        let profile = Self::new();
        let mut auth = profile.start();
        let mut client = Fake::default();
        client.responses.push_back(Ok(tokens(1)));
        assert_eq!(
            auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
            Ok(Status::ConnectePersistant)
        );
        (profile, auth, client)
    }
}

#[test]
fn unavailable_keychain_keeps_login_temporary() {
    let profile = Profile::new();
    let mut auth = profile.start();
    profile.keychain.lock().unwrap().fail_write = true;
    let mut client = Fake::default();
    client.responses.push_back(Ok(tokens(1)));
    assert_eq!(
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
        Ok(Status::ConnecteTemporaire)
    );
    assert!(auth.session.is_some());
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
    assert_eq!(profile.start().status(), Status::Deconnecte);
}

#[test]
fn rejected_first_write_and_delete_do_not_block_a_temporary_session() {
    let profile = Profile::new();
    {
        let mut keychain = profile.keychain.lock().unwrap();
        keychain.fail_write = true;
        keychain.fail_delete = true;
    }
    let mut auth = profile.start();
    let mut client = Fake::default();
    client.responses.extend([Ok(tokens(1)), Ok(Value::Null)]);
    assert_eq!(
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
        Ok(Status::ConnecteTemporaire)
    );
    assert_eq!(
        auth.handle(&mut client, Action::SignOut),
        Ok(Status::Deconnecte)
    );
    assert!(auth.session.is_none());
    assert_eq!(profile.start().status(), Status::Deconnecte);
    assert_eq!(client.calls[1].0, Endpoint::SignOut);
}

#[test]
fn restart_validates_identity_and_only_persists_the_rotated_refresh_token() {
    let (profile, first, mut client) = Profile::saved();
    drop(first);
    let mut second = profile.start();
    assert_eq!(second.status(), Status::EnAttente);
    assert!(second.session.is_none());
    client
        .responses
        .extend([Ok(tokens(2)), Ok(tokens(3)), Ok(Value::Null)]);
    second.refresh_if_due(&mut client);
    assert_eq!(second.status(), Status::ConnectePersistant);
    second.session.as_mut().unwrap().wall = SystemTime::now();
    second.refresh_if_due(&mut client);
    assert_eq!(client.calls[1].1, json!({"refresh_token":"refresh-1"}));
    assert_eq!(client.calls[2].1, json!({"refresh_token":"refresh-2"}));
    {
        let inner = profile.keychain.lock().unwrap();
        let value: Value = serde_json::from_slice(inner.bytes.as_ref().unwrap()).unwrap();
        assert_eq!(value["refresh"], "refresh-3");
        assert_eq!(value.as_object().unwrap().len(), 4);
        assert!(!value.to_string().contains("access-"));
        assert!(!value.to_string().contains(EMAIL));
    }
    let files = std::fs::read_dir(profile.dir.path())
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert_eq!(files.len(), 1);
    let marker = std::fs::read_to_string(files[0].path()).unwrap();
    assert!(marker.len() == 32 && marker.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(
        second.handle(&mut client, Action::SignOut),
        Ok(Status::Deconnecte)
    );
    assert_eq!(client.calls[3].2.as_deref(), Some("access-3"));
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
    assert_eq!(profile.start().status(), Status::Deconnecte);
}

#[test]
fn offline_restart_can_retry_or_forget_without_a_bearer() {
    let (profile, first, mut client) = Profile::saved();
    drop(first);
    let mut auth = profile.start();
    client
        .responses
        .extend([Err(Error::Unavailable), Ok(tokens(2)), Err(Error::Limited)]);
    auth.refresh_if_due(&mut client);
    assert_eq!(auth.status(), Status::EnAttente);
    auth.refresh_if_due(&mut client);
    assert_eq!(client.calls.len(), 2);
    auth.restoring.as_mut().unwrap().1 = Instant::now();
    auth.refresh_if_due(&mut client);
    assert_eq!(auth.status(), Status::ConnectePersistant);
    drop(auth);
    let mut auth = profile.start();
    auth.refresh_if_due(&mut client);
    assert_eq!(
        auth.handle(&mut client, Action::SignOut),
        Ok(Status::DeconnecteLocalement)
    );
    auth.refresh_if_due(&mut client);
    assert_eq!(client.calls.len(), 4);
    assert_eq!(profile.start().status(), Status::Deconnecte);
}

#[test]
fn restart_during_refresh_can_still_validate_the_saved_session() {
    let (profile, first, mut client) = Profile::saved();
    drop(first);
    let mut auth = profile.start();
    let mut storage = Storage::new(profile.dir.path().into(), profile.keychain.clone());
    // État du trousseau au redémarrage si Clave s’arrête en plein échange.
    client.before_reply = Some(Box::new(move || {
        let record = storage
            .load()
            .unwrap()
            .expect("reprise perdue pendant la requête");
        assert!(record.refresh == "refresh-1");
    }));
    client.responses.push_back(Err(Error::Unavailable));
    auth.refresh_if_due(&mut client);
    assert_eq!(auth.status(), Status::EnAttente);
    drop(auth);
    let mut restart = profile.start();
    client.responses.push_back(Ok(tokens(2)));
    restart.refresh_if_due(&mut client);
    assert_eq!(restart.status(), Status::ConnectePersistant);
    assert_eq!(client.calls[2].1, json!({"refresh_token":"refresh-1"}));
    assert!(profile.start().restoring.unwrap().0.refresh == "refresh-2");
}

#[test]
fn wake_with_a_network_outage_only_pauses_the_second_computer() {
    let (pc1, first, client1) = Profile::saved();
    let pc2 = Profile::new();
    let mut second = pc2.start();
    let mut client2 = Fake::default();
    client2
        .responses
        .extend([Ok(tokens(2)), Err(Error::Unavailable), Ok(tokens(3))]);
    let login = Action::SignIn(EMAIL.into(), password());
    assert_eq!(
        second.handle(&mut client2, login),
        Ok(Status::ConnectePersistant)
    );

    // La première commande au réveil peut précéder le prochain contrôle périodique.
    second.session.as_mut().unwrap().wall = SystemTime::now();
    assert_eq!(
        second.handle(&mut client2, Action::SyncStatus),
        Ok(Status::EnAttente)
    );
    assert_eq!(
        second.handle(&mut client2, Action::Status),
        Ok(Status::EnAttente)
    );
    assert_eq!(client2.calls.len(), 2);
    assert!(pc2.start().restoring.unwrap().0.refresh == "refresh-2");
    second.session.as_mut().unwrap().next = Instant::now();
    second.refresh_if_due(&mut client2);
    assert_eq!(second.status(), Status::ConnectePersistant);
    assert_eq!(client2.calls[2].1, json!({"refresh_token":"refresh-2"}));
    assert!(pc2.start().restoring.unwrap().0.refresh == "refresh-3");
    assert_eq!(first.status(), Status::ConnectePersistant);
    assert!(pc1.start().restoring.unwrap().0.refresh == "refresh-1");
    assert_eq!(client1.calls.len(), 1);
}

#[test]
fn revoked_changed_or_ambiguous_refresh_never_restores() {
    let mut other = tokens(2);
    other["user"]["id"] = json!("autre");
    for response in [Ok(other), Err(Error::Revoked), Err(Error::InvalidResponse)] {
        let (profile, first, mut client) = Profile::saved();
        drop(first);
        let mut auth = profile.start();
        client.responses.push_back(response);
        auth.refresh_if_due(&mut client);
        assert_eq!(auth.status(), Status::Expire);
        assert_eq!(profile.start().status(), Status::Deconnecte);
        assert!(profile.keychain.lock().unwrap().bytes.is_none());
    }
}

#[test]
fn interrupted_or_substituted_native_records_are_discarded_before_network() {
    for interrupted in [true, false] {
        let (profile, first, mut client) = Profile::saved();
        if interrupted {
            first.storage.as_ref().unwrap().suspend().unwrap();
        } else {
            let mut store = profile.keychain.lock().unwrap();
            let mut value: Value = serde_json::from_slice(store.bytes.as_ref().unwrap()).unwrap();
            value["project"] = json!("autre");
            store.bytes = Some(Zeroizing::new(serde_json::to_vec(&value).unwrap()));
        }
        drop(first);
        let mut auth = profile.start();
        auth.refresh_if_due(&mut client);
        assert_eq!(client.calls.len(), 1);
        assert_eq!(auth.status(), Status::Expire);
        assert!(profile.keychain.lock().unwrap().bytes.is_none());
    }
}

#[test]
fn failed_rotation_write_keeps_only_the_live_session() {
    let (profile, mut auth, mut client) = Profile::saved();
    profile.keychain.lock().unwrap().fail_write = true;
    client
        .responses
        .extend([Ok(tokens(2)), Err(Error::Unavailable)]);
    auth.session.as_mut().unwrap().next = Instant::now();
    auth.refresh_if_due(&mut client);
    assert_eq!(auth.status(), Status::ConnecteTemporaire);
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
    assert_eq!(profile.start().status(), Status::Deconnecte);
    assert_eq!(
        auth.handle(&mut client, Action::SignOut),
        Ok(Status::DeconnecteLocalement)
    );
    assert_eq!(client.calls[2].2.as_deref(), Some("access-2"));
}

#[test]
fn failed_logout_cannot_resurrect_a_session_after_restart() {
    let (profile, mut auth, mut client) = Profile::saved();
    profile.keychain.lock().unwrap().fail_delete = true;
    client.responses.push_back(Err(Error::Unavailable));
    assert_eq!(
        auth.handle(&mut client, Action::SignOut),
        Ok(Status::DeconnecteNettoyageEnAttente)
    );
    assert!(auth.session.is_none());
    drop(auth);
    let mut restart = profile.start();
    assert_eq!(restart.status(), Status::DeconnecteNettoyageEnAttente);
    restart.refresh_if_due(&mut client);
    assert_eq!(client.calls.len(), 2);
    profile.keychain.lock().unwrap().fail_delete = false;
    assert_eq!(
        restart.handle(&mut client, Action::SignOut),
        Ok(Status::DeconnecteLocalement)
    );
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
}

#[test]
fn pending_cleanup_never_reuses_the_previous_slot_for_a_new_login() {
    let (profile, mut auth, mut client) = Profile::saved();
    profile.keychain.lock().unwrap().fail_delete = true;
    let previous = profile.keychain.lock().unwrap().bytes.clone();
    client.responses.extend([
        Ok(Value::Null),
        Ok(tokens(2)),
        Ok(tokens(3)),
        Ok(Value::Null),
    ]);
    assert_eq!(
        auth.handle(&mut client, Action::SignOut),
        Ok(Status::DeconnecteNettoyageEnAttente)
    );
    assert_eq!(
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
        Ok(Status::ConnecteNettoyageEnAttente)
    );
    auth.session.as_mut().unwrap().next = Instant::now();
    auth.refresh_if_due(&mut client);
    assert_eq!(client.calls[3].1, json!({"refresh_token":"refresh-2"}));
    assert!(profile.keychain.lock().unwrap().bytes == previous);
    assert!(profile.start().restoring.is_none());
    profile.keychain.lock().unwrap().fail_delete = false;
    assert_eq!(
        auth.handle(&mut client, Action::SignOut),
        Ok(Status::DeconnecteLocalement)
    );
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
    assert_eq!(profile.start().status(), Status::Deconnecte);
}

#[test]
fn failure_to_disable_an_active_marker_still_blocks_login() {
    let (profile, mut auth, mut client) = Profile::saved();
    profile.keychain.lock().unwrap().fail_delete = true;
    let obstacle = profile.dir.path().join("cloud-session-v1.pending");
    std::fs::create_dir(&obstacle).unwrap();
    client.responses.push_back(Ok(Value::Null));
    assert_eq!(
        auth.handle(&mut client, Action::SignOut),
        Ok(Status::EffacementIncomplet)
    );
    assert_eq!(
        auth.handle(&mut client, Action::SyncStatus),
        Ok(Status::EffacementIncomplet)
    );
    assert_eq!(
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
        Ok(Status::EffacementIncomplet)
    );
    assert!(auth.session.is_none());
    assert_eq!(client.calls.len(), 2);
}

#[test]
fn locked_keychain_never_allows_implicit_account_switch() {
    let (profile, first, mut client) = Profile::saved();
    drop(first);
    profile.keychain.lock().unwrap().locked = true;
    let mut auth = profile.start();
    assert_eq!(auth.status(), Status::RepriseBloquee);
    assert_eq!(
        auth.handle(
            &mut client,
            Action::SignIn("autre@example.invalid".into(), password())
        ),
        Ok(Status::RepriseBloquee)
    );
    assert_eq!(client.calls.len(), 1);
    assert_eq!(
        auth.handle(&mut client, Action::SignOut),
        Ok(Status::DeconnecteNettoyageEnAttente)
    );
    profile.keychain.lock().unwrap().locked = false;
    assert_eq!(profile.start().status(), Status::Expire);
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
}
