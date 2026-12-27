//! Scénarios sans réseau. Les JWT synthétiques n’ont aucune signature utilisable.
use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};

mod desktop;
pub(in crate::cloud) use desktop::approve_pairing;

const A: &str = "11111111-1111-4111-8111-111111111111";
const B: &str = "22222222-2222-4222-8222-222222222222";
const C: &str = "33333333-3333-4333-8333-333333333333";
const D: &str = "44444444-4444-4444-8444-444444444444";

fn code() -> Zeroizing<String> {
    String::from("000042").into()
}

fn user(ids: &[&str]) -> Value {
    let factors: Vec<_> = ids
        .iter()
        .map(|id| {
            json!({
                "id": id, "factor_type": "totp", "status":"verified", "friendly_name": &id[..4]
            })
        })
        .collect();
    json!({"id":"test","email":EMAIL,"email_confirmed_at":"2026-01-01","is_anonymous":false,"factors":factors})
}

fn session(ids: &[&str], aal: &str, sid: &str) -> Value {
    let claims = json!({"iss": transport::AUTH, "sub":"test", "aal":aal, "session_id":sid, "exp":4102444800u64});
    let token = URL_SAFE_NO_PAD.encode(claims.to_string());
    json!({"user":user(ids),"access_token":format!("fake.{token}.test"),"refresh_token":"rotation-fictive","expires_in":3600})
}

fn challenge(id: &str) -> Value {
    json!({"id":id,"type":"totp","expires_at":4102444800u64})
}

fn enrollment(id: &str) -> Value {
    json!({"id":id,"type":"totp","totp":{"uri":"otpauth://totp/fictif?secret=TEST",
        "qr_code":"<svg></svg>", "secret":"jamais transmis"}})
}

fn proof(factor: Option<&str>) -> Proof {
    Proof {
        password: password(),
        factor: factor.map(String::from),
        code: factor.map(|_| code()),
    }
}

fn action(auth: &mut Auth, client: &mut Fake, step: Security) -> Result<Status, Error> {
    auth.handle(client, Action::Security(step))
}

fn start(auth: &mut Auth, client: &mut Fake) {
    client.responses.push_back(Ok(json!({})));
    assert_eq!(
        action(auth, client, Security::Recover(EMAIL.into())),
        Ok(Status::CodeRecuperation)
    );
}

fn email_ok(auth: &mut Auth, client: &mut Fake) {
    start(auth, client);
    client
        .responses
        .push_back(Ok(session(&[A, B], "aal1", "reset")));
    let status = action(auth, client, Security::Email(code())).unwrap();
    assert!(matches!(status, Status::TotpRecuperation(ref v) if v.len()==2));
    let ipc = serde_json::to_string(&status).unwrap();
    for forbidden in [
        "access_token",
        "refresh_token",
        "000042",
        "fake.",
        "otpauth",
        EMAIL,
    ] {
        assert!(!ipc.contains(forbidden));
    }
}

fn verified(auth: &mut Auth, client: &mut Fake) {
    email_ok(auth, client);
    client.responses.extend([
        Ok(challenge(C)),
        Ok(session(&[A, B], "aal2", "reset")),
        Ok(user(&[A, B])),
    ]);
    assert_eq!(
        action(auth, client, Security::Totp(B.into(), code())),
        Ok(Status::NouveauMotDePasse)
    );
}

#[test]
fn unknown_address_rate_limit_and_success_are_indistinguishable_and_throttled() {
    for reply in [
        Err(Error::InvalidCredentials),
        Err(Error::Limited),
        Err(Error::NotConfirmed),
        Err(Error::Unavailable),
        Ok(json!({})),
    ] {
        let (mut auth, mut client) = (Auth::default(), Fake::default());
        client.responses.push_back(reply);
        assert_eq!(
            action(&mut auth, &mut client, Security::Recover(EMAIL.into())),
            Ok(Status::CodeRecuperation)
        );
        assert_eq!(
            action(
                &mut auth,
                &mut client,
                Security::Recover(EMAIL.to_uppercase())
            ),
            Err(Error::Limited)
        );
        assert_eq!(client.calls.len(), 1);
        assert_eq!(
            client.calls[0],
            (Endpoint::Recover, json!({"email":EMAIL}), None)
        );
    }
}

#[test]
fn invalid_expired_or_malformed_email_code_never_grants_a_session() {
    let (mut auth, mut client) = (Auth::default(), Fake::default());
    start(&mut auth, &mut client);
    for value in ["00000", "0000000", "００００４２", "a12345"] {
        assert_eq!(
            action(
                &mut auth,
                &mut client,
                Security::Email(value.to_owned().into())
            ),
            Err(Error::InvalidCodeFormat)
        );
    }
    client.responses.push_back(Err(Error::InvalidCode));
    assert_eq!(
        action(&mut auth, &mut client, Security::Email(code())),
        Err(Error::InvalidCode)
    );
    auth.flow.as_mut().unwrap().expire_now();
    assert_eq!(
        action(&mut auth, &mut client, Security::Email(code())),
        Err(Error::StepExpired)
    );
    assert_eq!(auth.status(), Status::Deconnecte);
    assert_eq!(client.calls.len(), 2);
}

#[test]
fn no_verified_totp_or_different_email_logs_out_instead_of_falling_back() {
    for mismatch in [false, true] {
        let (mut auth, mut client) = (Auth::default(), Fake::default());
        start(&mut auth, &mut client);
        let mut result = session(&[A, B], "aal1", "reset");
        if mismatch {
            result["user"]["email"] = json!("autre@example.invalid");
        }
        result["user"]["factors"][0]["status"] = json!("unverified");
        result["user"]["factors"][1]["factor_type"] = json!("phone");
        client.responses.extend([Ok(result), Ok(Value::Null)]);
        let expected = if mismatch {
            Err(Error::StepExpired)
        } else {
            Ok(Status::SansFacteur)
        };
        assert_eq!(
            action(&mut auth, &mut client, Security::Email(code())),
            expected
        );
        assert_eq!(client.calls[2].0, Endpoint::SignOut);
        assert_eq!(
            action(&mut auth, &mut client, Security::Password(password())),
            Err(Error::StepExpired)
        );
        assert!(auth.session.is_none() && auth.flow.is_none());
    }
}

#[test]
fn no_replay_or_password_change_before_totp_and_a_new_challenge_per_try() {
    let profile = Profile::new();
    let (mut auth, mut client) = (profile.start(), Fake::default());
    email_ok(&mut auth, &mut client);
    assert_eq!(
        client.calls[1].1,
        json!({"email":EMAIL,"type":"recovery","token":"000042"})
    );
    assert_eq!(
        action(&mut auth, &mut client, Security::Email(code())),
        Err(Error::StepExpired)
    );
    assert_eq!(
        action(&mut auth, &mut client, Security::Totp(C.into(), code())),
        Err(Error::NoFactor)
    );
    assert_eq!(
        action(&mut auth, &mut client, Security::List),
        Err(Error::StepExpired)
    );
    assert_eq!(auth.status(), Status::Deconnecte);
    assert_eq!(
        action(
            &mut auth,
            &mut client,
            Security::Enroll {
                name: "app".into(),
                proof: proof(None)
            }
        ),
        Err(Error::StepExpired)
    );
    for id in [C, D] {
        client
            .responses
            .extend([Ok(challenge(id)), Err(Error::InvalidTotp)]);
        assert_eq!(
            action(&mut auth, &mut client, Security::Totp(A.into(), code())),
            Err(Error::InvalidTotp)
        );
        assert_eq!(
            client.calls.last().unwrap().1,
            json!({"challenge_id":id,"code":"000042"})
        );
        assert_eq!(
            action(&mut auth, &mut client, Security::Password(password())),
            Err(Error::StepExpired)
        );
    }
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
    client.responses.push_back(Ok(Value::Null));
    auth.flow.as_mut().unwrap().expire_now();
    auth.refresh_if_due(&mut client);
    assert!(auth.flow.is_none() && auth.session.is_none());
    assert_eq!(client.calls.last().unwrap().0, Endpoint::SignOut);
}

#[test]
fn wrong_session_assurance_identity_or_factor_rejects_the_upgrade() {
    let mut other = user(&[A]);
    other["id"] = json!("autre");
    for (response, check) in [
        (session(&[A], "aal1", "reset"), None),
        (session(&[A], "aal2", "autre"), None),
        (session(&[A], "aal2", "reset"), Some(other)),
        (session(&[A], "aal2", "reset"), Some(user(&[B]))),
    ] {
        let (mut auth, mut client) = (Auth::default(), Fake::default());
        email_ok(&mut auth, &mut client);
        client.responses.extend([Ok(challenge(C)), Ok(response)]);
        if let Some(data) = check {
            client.responses.push_back(Ok(data));
        }
        client.responses.push_back(Ok(Value::Null));
        assert!(action(&mut auth, &mut client, Security::Totp(A.into(), code())).is_err());
        assert_eq!(
            action(&mut auth, &mut client, Security::Password(password())),
            Err(Error::StepExpired)
        );
        assert!(auth.session.is_none());
    }
}

#[test]
fn isolated_recovery_changes_only_cloud_password_revokes_globally_and_requires_fresh_login() {
    let profile = Profile::new();
    let (mut auth, mut client) = (profile.start(), Fake::default());
    verified(&mut auth, &mut client);
    assert!(auth.session.is_none());
    auth.refresh_if_due(&mut client);
    assert_eq!(auth.status(), Status::Deconnecte);
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
    assert_eq!(
        action(&mut auth, &mut client, Security::Totp(B.into(), code())),
        Err(Error::StepExpired)
    );
    assert_eq!(
        action(
            &mut auth,
            &mut client,
            Security::Password("court".to_owned().into())
        ),
        Err(Error::InvalidNewPassword)
    );
    client
        .responses
        .extend([Err(Error::SamePassword), Ok(user(&[A, B])), Ok(Value::Null)]);
    assert_eq!(
        action(&mut auth, &mut client, Security::Password(password())),
        Err(Error::SamePassword)
    );
    assert_eq!(
        action(&mut auth, &mut client, Security::Password(password())),
        Ok(Status::MotDePasseModifie)
    );
    assert_eq!(client.calls[2].0, Endpoint::Challenge(B.into()));
    assert_eq!(client.calls[3].0, Endpoint::VerifyFactor(B.into()));
    assert_eq!(client.calls[4].0, Endpoint::User);
    assert_eq!(client.calls[6].0, Endpoint::UpdatePassword);
    assert_eq!(client.calls[6].1, json!({"password":password().as_str()}));
    assert_eq!(client.calls[7].0, Endpoint::SignOutAll);
    assert!(
        client.calls[6].2 == client.calls[4].2
            && client.calls[6].2 == client.calls[7].2
            && client.calls[6].2 != client.calls[2].2
    );
    assert_eq!(
        action(&mut auth, &mut client, Security::Password(password())),
        Err(Error::StepExpired)
    );
    assert_eq!(profile.start().status(), Status::Deconnecte);
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
    client.responses.extend([
        Ok(session(&[A, B], "aal1", "login")),
        Ok(challenge(D)),
        Ok(session(&[A, B], "aal2", "login")),
        Ok(user(&[A, B])),
    ]);
    assert!(matches!(
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
        Ok(Status::TotpConnexion(_))
    ));
    assert!(auth.session.is_none());
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
    assert_eq!(client.calls[8].1["password"], client.calls[6].1["password"]);
    assert_eq!(
        action(&mut auth, &mut client, Security::Totp(A.into(), code())),
        Ok(Status::ConnectePersistant)
    );
    assert_eq!(profile.start().status(), Status::EnAttente);
    assert_eq!(
        action(&mut auth, &mut client, Security::Password(password())),
        Err(Error::StepExpired)
    );
}

#[test]
fn reset_distinguishes_expiration_lost_response_and_failed_revocation() {
    for scenario in 0..3 {
        let (mut auth, mut client) = (Auth::default(), Fake::default());
        verified(&mut auth, &mut client);
        let expected = match scenario {
            0 => {
                auth.flow.as_mut().unwrap().expire_now();
                client.responses.push_back(Ok(Value::Null));
                Err(Error::StepExpired)
            }
            1 => {
                client
                    .responses
                    .extend([Err(Error::Unavailable), Ok(Value::Null)]);
                Ok(Status::ModificationIncertaine)
            }
            _ => {
                client.responses.extend([
                    Ok(user(&[A, B])),
                    Err(Error::Unavailable),
                    Ok(Value::Null),
                ]);
                Ok(Status::RevocationIncertaine)
            }
        };
        assert_eq!(
            action(&mut auth, &mut client, Security::Password(password())),
            expected
        );
        assert!(auth.flow.is_none() && auth.session.is_none());
    }
}

#[test]
fn enrollment_is_confirmed_before_activation_then_a_backup_authorizes_removal() {
    let (mut auth, mut client) = (Auth::default(), Fake::default());
    client
        .responses
        .push_back(Ok(session(&[], "aal1", "login")));
    assert_eq!(
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
        Ok(Status::Connecte)
    );
    for (id, name, previous, new) in [
        (A, "Principal", vec![], vec![A]),
        (B, "Secours", vec![A], vec![A, B]),
    ] {
        client
            .responses
            .push_back(Ok(session(&previous, "aal1", "reauth")));
        if id == B {
            client.responses.extend([
                Ok(challenge(C)),
                Ok(session(&previous, "aal2", "reauth")),
                Ok(user(&previous)),
            ]);
        }
        client.responses.push_back(Ok(enrollment(id)));
        let result = action(
            &mut auth,
            &mut client,
            Security::Enroll {
                name: name.into(),
                proof: proof(previous.first().copied()),
            },
        )
        .unwrap();
        assert!(matches!(result, Status::Association(_)));
        assert!(!serde_json::to_string(&result).unwrap().contains("otpauth"));
        assert_eq!(
            client.calls.last().unwrap().1,
            json!({"factor_type":"totp","issuer":"Clave Cloud","friendly_name":name})
        );
        let uri = action(&mut auth, &mut client, Security::Uri).unwrap();
        assert!(matches!(uri, Status::Uri(_)));
        assert!(!format!("{uri:?}").contains("TEST"));
        client
            .responses
            .extend([Ok(challenge(C)), Err(Error::InvalidTotp)]);
        assert_eq!(
            action(&mut auth, &mut client, Security::Activate(code())),
            Err(Error::InvalidTotp)
        );
        assert_eq!(
            auth.session.as_ref().unwrap().tokens.user.factors().len(),
            previous.len()
        );
        client.responses.extend([
            Ok(challenge(D)),
            Ok(session(&new, "aal2", "reauth")),
            Ok(user(&new)),
            Ok(Value::Null),
        ]);
        assert_eq!(
            action(&mut auth, &mut client, Security::Activate(code())),
            Ok(Status::Connecte)
        );
        assert_eq!(
            action(&mut auth, &mut client, Security::Uri),
            Err(Error::StepExpired)
        );
        client.responses.push_back(Ok(user(&new)));
        assert!(
            matches!(action(&mut auth,&mut client,Security::List),Ok(Status::Appareils(v)) if v.len()==new.len())
        );
    }
    let remove = |id: &str, other: &str| Security::Remove {
        id: id.into(),
        proof: proof(Some(other)),
    };
    assert_eq!(
        action(&mut auth, &mut client, remove(A, A)),
        Err(Error::LastFactor)
    );
    client.responses.push_back(Err(Error::InvalidCredentials));
    assert_eq!(
        action(&mut auth, &mut client, remove(A, B)),
        Err(Error::InvalidCredentials)
    );
    client.responses.extend([
        Ok(session(&[A, B], "aal1", "remove")),
        Ok(challenge(C)),
        Ok(session(&[A, B], "aal2", "remove")),
        Ok(user(&[A, B])),
        Ok(json!({"id":A})),
        Ok(Value::Null),
    ]);
    assert_eq!(
        action(&mut auth, &mut client, remove(A, B)),
        Ok(Status::Connecte)
    );
    assert_eq!(
        client.calls[client.calls.len() - 2].0,
        Endpoint::Remove(A.into())
    );
    assert_eq!(
        action(&mut auth, &mut client, remove(B, A)),
        Err(Error::LastFactor)
    );
}

#[test]
fn omitted_factors_are_checked_before_accepting_password_or_rotation() {
    let (mut auth, mut client) = (Auth::default(), Fake::default());
    let mut partial = session(&[], "aal1", "login");
    partial["user"].as_object_mut().unwrap().remove("factors");
    client
        .responses
        .extend([Ok(partial.clone()), Ok(user(&[A]))]);
    assert!(matches!(
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
        Ok(Status::TotpConnexion(_))
    ));
    assert_eq!(client.calls[1].0, Endpoint::User);
    assert!(auth.session.is_none());
    let (profile, first, mut client) = Profile::saved();
    drop(first);
    let mut restart = profile.start();
    client
        .responses
        .extend([Ok(partial), Err(Error::Unavailable), Ok(Value::Null)]);
    restart.refresh_if_due(&mut client);
    assert_eq!(restart.status(), Status::Expire);
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
}

#[test]
fn cancelling_an_enrollment_only_deletes_a_still_unverified_factor() {
    for active in [true, false] {
        let (mut auth, mut client) = (Auth::default(), Fake::default());
        let mut profile = user(&[A]);
        if !active {
            profile["factors"][0]["status"] = json!("unverified");
        }
        client.responses.extend([
            Ok(session(&[], "aal1", "login")),
            Ok(session(&[], "aal1", "reauth")),
            Ok(enrollment(A)),
            Ok(profile),
            Ok(Value::Null),
            Ok(Value::Null),
        ]);
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password()))
            .unwrap();
        action(
            &mut auth,
            &mut client,
            Security::Enroll {
                name: "Personnel".into(),
                proof: proof(None),
            },
        )
        .unwrap();
        assert_eq!(
            action(&mut auth, &mut client, Security::Cancel),
            Ok(Status::Connecte)
        );
        assert_eq!(
            client
                .calls
                .iter()
                .any(|(e, _, _)| *e == Endpoint::Remove(A.into())),
            !active
        );
        assert_eq!(
            action(&mut auth, &mut client, Security::Uri),
            Err(Error::StepExpired)
        );
    }
}

#[test]
fn restored_aal1_with_mfa_is_dropped_and_never_saved() {
    let (profile, first, mut client) = Profile::saved();
    drop(first);
    let mut auth = profile.start();
    client
        .responses
        .extend([Ok(session(&[A], "aal1", "login")), Ok(Value::Null)]);
    auth.refresh_if_due(&mut client);
    assert_eq!(auth.status(), Status::Expire);
    assert!(profile.keychain.lock().unwrap().bytes.is_none());
}
