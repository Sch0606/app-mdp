use super::*;

const NEXT: &str = "nouvelle@example.invalid";

fn connected(ids: &[&str]) -> Auth {
    let aal = if ids.is_empty() { "aal1" } else { "aal2" };
    Auth {
        session: Some(
            Session::parse(&serde_json::to_vec(&session(ids, aal, "login")).unwrap()).unwrap(),
        ),
        ..Auth::default()
    }
}

fn pending() -> Value {
    let mut profile = user(&[A]);
    profile["new_email"] = json!(NEXT);
    profile
}

const PHOTO: &str = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";

fn reference(auth: &mut Auth) -> String {
    match auth.handle(&mut Fake::default(), Action::DesktopProfile) {
        Ok(Status::ProfilLocal { reference, .. }) => reference,
        _ => panic!("profil absent"),
    }
}

fn photo(reference: &str, data: &str, restaurer: bool) -> Action {
    Action::Photo { reference: reference.into(), photo: data.into(), restaurer }
}

#[test]
fn desktop_photo_follows_the_account_without_disclosing_its_id_to_the_portal() {
    let mut auth = connected(&[A]);
    let mut client = Fake::default();
    let first = reference(&mut auth);
    assert_ne!(first, auth.session.as_ref().unwrap().tokens.user.id);
    client.responses.push_back(Ok(json!({"photo": PHOTO})));
    auth.handle(&mut client, photo(&first, PHOTO, false)).unwrap();
    assert_eq!(client.calls[0].0, Endpoint::ProfilePhoto);
    assert_eq!(client.calls[0].1, json!({"p_action":"enregistrer","p_photo":PHOTO}));
    assert_eq!(client.calls[0].2.as_deref(), Some(auth.session.as_ref().unwrap().tokens.access_token.as_str()));
    auth.session.as_mut().unwrap().tokens.user.email = Some(NEXT.into());
    assert_eq!(reference(&mut auth), first);
    assert_eq!(
        auth.handle(&mut client, Action::Profile),
        Ok(Status::Profil { email: NEXT.into(), photo: Some(PHOTO.into()) })
    );
    auth.session.as_mut().unwrap().tokens.user.id.push('2');
    let second = reference(&mut auth);
    assert_ne!(second, first);
    assert_eq!(auth.handle(&mut client, photo(&first, PHOTO, true)), Err(Error::InvalidResponse));
    client.responses.push_back(Ok(json!({"photo":null})));
    assert_eq!(
        auth.handle(&mut client, Action::Profile),
        Ok(Status::Profil { email: NEXT.into(), photo: None })
    );
    assert_eq!(client.calls.len(), 2);
}

#[test]
fn profile_photo_imports_once_and_obeys_remote_removal_on_another_pc() {
    let mut auth = connected(&[]);
    let id = reference(&mut auth);
    let mut client = Fake::default();
    client.responses.extend([
        Ok(json!({"photo": null})), Ok(json!({"photo": PHOTO})),
        Ok(json!({"photo": PHOTO})), Ok(json!({"photo": PHOTO})),
        Ok(json!({"photo": ""})), Ok(json!({"photo": ""})),
    ]);
    auth.handle(&mut client, photo(&id, PHOTO, true)).unwrap();
    assert_eq!(client.calls[1].1, json!({"p_action":"importer","p_photo":PHOTO}));
    let mut pc = connected(&[]);
    let expected = Status::Profil { email: EMAIL.into(), photo: Some(PHOTO.into()) };
    assert_eq!(pc.handle(&mut client, Action::Profile).unwrap(), expected);
    assert_eq!(pc.handle(&mut client, photo(&id, "", true)).unwrap(), expected);
    pc.handle(&mut client, photo(&id, "", false)).unwrap();
    assert_eq!(
        auth.handle(&mut client, photo(&id, PHOTO, true)),
        Ok(Status::Profil { email: EMAIL.into(), photo: Some(String::new()) })
    );
    assert_eq!(client.calls.len(), 6);
    assert_eq!(client.calls[5].1, json!({"p_action":"lire","p_photo":null}));
}

#[test]
fn profile_photo_rejects_external_images_and_failed_saves_keep_the_cache() {
    let mut auth = connected(&[A]);
    let id = reference(&mut auth);
    let mut client = Fake::default();
    client.responses.extend([Ok(json!({"photo": "https://example.invalid/a.png"})),
        Ok(json!({"photo": PHOTO})), Err(Error::Unavailable)]);
    assert_eq!(auth.handle(&mut client, photo(&id, "", true)), Err(Error::InvalidResponse));
    assert_eq!(auth.handle(&mut client, photo(&id, "data:image/svg+xml;base64,AAAA", false)), Err(Error::InvalidResponse));
    auth.handle(&mut client, photo(&id, "", true)).unwrap();
    assert_eq!(auth.handle(&mut client, photo(&id, "", false)), Err(Error::Unavailable));
    assert_eq!(auth.handle(&mut client, Action::Profile),
        Ok(Status::Profil { email: EMAIL.into(), photo: Some(PHOTO.into()) }));
}

#[test]
fn address_requires_current_code_first_and_keeps_the_original_session() {
    let mut auth = connected(&[A]);
    let mut client = Fake::default();
    assert_eq!(
        action(
            &mut auth,
            &mut client,
            Security::ChangeAddress(EMAIL.into())
        ),
        Err(Error::InvalidEmail)
    );
    assert_eq!(
        action(&mut auth, &mut client, Security::ConfirmAddress(code())),
        Err(Error::StepExpired)
    );
    assert!(client.calls.is_empty());
    let mut receipt = session(&[A], "aal1", "mail");
    receipt["user"]["email"] = json!(NEXT);
    client.responses.extend([
        Ok(user(&[A])),
        Ok(pending()),
        Ok(pending()),
        Err(Error::InvalidCode),
        Ok(pending()),
        Ok(json!({"code":"200","msg":"confirmation"})),
        Ok(json!({"photo":null})),
        Ok(pending()),
        Ok(receipt),
        Ok(Value::Null),
    ]);
    assert_eq!(
        action(&mut auth, &mut client, Security::ChangeAddress(NEXT.into())),
        Ok(Status::CodeAdresseActuelle)
    );
    assert_eq!(client.calls[1].0, Endpoint::UpdateEmail);
    assert_eq!(client.calls[1].1, json!({"email":NEXT}));
    assert_eq!(
        action(&mut auth, &mut client, Security::ConfirmAddress(code())),
        Err(Error::InvalidCode)
    );
    assert_eq!(
        action(&mut auth, &mut client, Security::ConfirmAddress(code())),
        Ok(Status::CodeNouvelleAdresse)
    );
    assert_eq!(
        auth.handle(&mut client, Action::Profile),
        Ok(Status::Profil {
            email: EMAIL.into(), photo: None
        })
    );
    assert_eq!(
        action(&mut auth, &mut client, Security::ConfirmAddress(code())),
        Ok(Status::AdresseModifiee { email: NEXT.into() })
    );
    for (index, address) in [(3, EMAIL), (5, EMAIL), (8, NEXT)] {
        assert_eq!(client.calls[index].0, Endpoint::Verify);
        assert_eq!(
            client.calls[index].1,
            json!({"type":"email_change","email":address,"token":"000042"})
        );
    }
    assert_eq!(
        auth.handle(&mut client, Action::Profile),
        Ok(Status::Profil { email: NEXT.into(), photo: None })
    );
    assert!(auth.session.as_ref().unwrap().is_aal2());
    assert_eq!(
        action(&mut auth, &mut client, Security::ConfirmAddress(code())),
        Err(Error::StepExpired)
    );
}

#[test]
fn cancelled_or_replaced_address_request_never_forwards_a_code() {
    let mut auth = connected(&[A]);
    let mut client = Fake::default();
    client.responses.extend([
        Ok(user(&[A])),
        Ok(pending()),
        Ok(user(&[A])),
        Ok(pending()),
        Ok(user(&[A])),
    ]);
    action(&mut auth, &mut client, Security::ChangeAddress(NEXT.into())).unwrap();
    action(&mut auth, &mut client, Security::Cancel).unwrap();
    assert_eq!(
        action(&mut auth, &mut client, Security::ConfirmAddress(code())),
        Err(Error::StepExpired)
    );
    action(&mut auth, &mut client, Security::ChangeAddress(NEXT.into())).unwrap();
    assert_eq!(
        action(&mut auth, &mut client, Security::ConfirmAddress(code())),
        Err(Error::AddressChanged)
    );
    assert!(client.calls.iter().all(|c| c.0 != Endpoint::Verify));
}

#[test]
fn password_change_reauthenticates_and_requires_an_existing_factor() {
    let mut auth = connected(&[A]);
    let mut client = Fake::default();
    let change = |factor| Security::ChangePassword {
        proof: proof(factor),
        next: String::from("nouveau fictif !").into(),
    };
    assert_eq!(
        action(
            &mut auth,
            &mut client,
            Security::ChangePassword {
                proof: proof(Some(A)),
                next: password()
            }
        ),
        Err(Error::SamePassword)
    );
    client
        .responses
        .extend([Ok(session(&[A], "aal1", "edit")), Ok(Value::Null)]);
    assert_eq!(
        action(&mut auth, &mut client, change(None)),
        Err(Error::NoFactor)
    );
    assert!(client.calls.iter().all(|c| c.0 != Endpoint::UpdatePassword));
    client.responses.extend([
        Ok(session(&[A], "aal1", "edit")),
        Ok(challenge(C)),
        Ok(session(&[A], "aal2", "edit")),
        Ok(user(&[A])),
        Ok(user(&[A])),
        Ok(Value::Null),
    ]);
    assert_eq!(
        action(&mut auth, &mut client, change(Some(A))),
        Ok(Status::Connecte)
    );
    let call = &client.calls[6];
    assert_eq!(call.0, Endpoint::UpdatePassword);
    assert_eq!(
        call.1,
        json!({"current_password":password().as_str(),"password":"nouveau fictif !"})
    );
    assert_eq!(
        call.2.as_deref(),
        auth.session
            .as_ref()
            .map(|s| s.tokens.access_token.as_str())
    );
    assert!(auth.session.as_ref().unwrap().is_aal2());
}

#[test]
fn password_without_factor_never_retries_an_uncertain_change() {
    let mut auth = connected(&[]);
    let mut client = Fake::default();
    client.responses.extend([
        Ok(session(&[], "aal1", "edit")),
        Err(Error::Unavailable),
        Ok(Value::Null),
    ]);
    let change = Security::ChangePassword {
        proof: proof(None),
        next: String::from("nouveau fictif !").into(),
    };
    assert_eq!(
        action(&mut auth, &mut client, change),
        Ok(Status::ModificationIncertaine)
    );
    assert_eq!(
        client
            .calls
            .iter()
            .filter(|c| c.0 == Endpoint::UpdatePassword)
            .count(),
        1
    );
}

#[test]
fn disabling_requires_a_fresh_code_and_only_removes_the_confirmed_factor() {
    let mut auth = connected(&[A]);
    let mut client = Fake::default();
    let disable = || Security::Disable(proof(Some(A)));
    client.responses.extend([
        Ok(session(&[A], "aal1", "disable")),
        Ok(challenge(C)),
        Err(Error::InvalidTotp),
        Ok(Value::Null),
        Ok(session(&[A], "aal1", "disable")),
        Ok(challenge(C)),
        Ok(session(&[A, B], "aal2", "disable")),
        Ok(user(&[A, B])),
        Ok(Value::Null),
    ]);
    assert_eq!(
        action(&mut auth, &mut client, disable()),
        Err(Error::InvalidTotp)
    );
    assert_eq!(
        action(&mut auth, &mut client, disable()),
        Err(Error::FactorsChanged)
    );
    assert!(client
        .calls
        .iter()
        .all(|c| !matches!(c.0, Endpoint::Remove(_))));
    client.responses.extend([
        Ok(session(&[A], "aal1", "disable")),
        Ok(challenge(C)),
        Ok(session(&[A], "aal2", "disable")),
        Ok(user(&[A])),
        Ok(json!({"id":A})),
        Ok(Value::Null),
    ]);
    assert_eq!(
        action(&mut auth, &mut client, disable()),
        Ok(Status::Connecte)
    );
    assert!(!auth.session.as_ref().unwrap().tokens.user.protected());
    assert_eq!(client.calls[13].0, Endpoint::Remove(A.into()));
    assert_eq!(
        action(&mut auth, &mut client, disable()),
        Err(Error::FactorsChanged)
    );
}
