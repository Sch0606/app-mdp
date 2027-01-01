//! Auth synthétique. Le banc SQL facultatif communique par tubes privés,
//! sans URL configurable ni accès au profil de l’utilisateur.
use super::*;
use devices::tests::Memory;
use devices::Bootstrap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdout, Command, Stdio};

fn claims(sid: &str) -> Value {
    json!({
        "iss": transport::AUTH, "sub": A, "session_id": sid, "exp": 4102444800u64,
        "role":"authenticated", "aud":"authenticated", "is_anonymous":false,
        "aal":"aal2", "amr":[{"method":"password"},{"method":"totp"}]
    })
}

#[test]
fn email_sync_requires_a_password_session_and_no_verified_factor() {
    let mut c = claims(C);
    c["aal"] = json!("aal1");
    c["amr"] = json!([{"method":"password"}]);
    let parse = |c, ids: &[&str]| Session::parse(&serde_json::to_vec(&exchange(c, ids)).unwrap()).unwrap();
    let mut current = parse(c.clone(), &[]);
    assert_eq!(current.verified_session(), None);
    current.email_verified = true;
    assert_eq!(current.verified_session().as_deref(), Some(C));
    assert_eq!(parse(c.clone(), &[B]).sync_session(true), None);
    c["amr"] = json!([{"method":"recovery"}]);
    assert_eq!(parse(c, &[]).sync_session(true), None);
}

fn exchange(c: Value, ids: &[&str]) -> Value {
    let mut result = session(ids, "aal1", "fictif");
    result["user"]["id"] = json!(A);
    result["access_token"] = json!(format!(
        "fake.{}.test",
        URL_SAFE_NO_PAD.encode(c.to_string())
    ));
    result
}

#[test]
fn pairing_requires_a_native_request_and_never_accepts_an_echoed_fingerprint() {
    for operation in [
        json!({"association":{"autoriser":"fictif"}}),
        json!({"association":{"rejoindre":"fictif"}}),
        json!({"valider_association":{"demande":"fictive","facteur":B,"code":"000042","accord":true}}),
    ] {
        assert!(serde_json::from_value::<Operation>(operation).is_err());
    }
    let mut client = Fake::default();
    let mut auth = Auth {
        session: Some(
            Session::parse(&serde_json::to_vec(&exchange(claims(C), &[B])).unwrap()).unwrap(),
        ),
        ..Auth::default()
    };
    let input =
        serde_json::from_value(json!({"demande":"fictive","facteur":B,"code":"000042"})).unwrap();
    assert!(matches!(
        auth.authorize_pairing(&mut client, 1, input),
        Err(Error::StepExpired)
    ));
    assert!(client.calls.is_empty());
}

// Le banc SQL pilote les deux vraies machines du protocole. Seule la
// vérification du facteur auprès d’Auth est simulée ici.
pub(in crate::cloud) fn approve_pairing(
    pair: &mut Option<devices::desktop::Pairing>,
    lock: u64,
) -> mfa::PairingApproval {
    let mut verified = exchange(claims(D), &[B]);
    let session = Session::parse(&serde_json::to_vec(&verified).unwrap()).unwrap();
    let view = serde_json::to_value(pair.as_ref().unwrap().view(&session.tokens.user)).unwrap();
    assert_eq!(view["phase"], "validation");
    assert!(view.get("code").is_none());
    let request = view["demande"].as_str().unwrap();
    let profile = Profile::new();
    let mut auth = Auth {
        pairing: pair.take(),
        session: Some(session),
        ..profile.start()
    };
    auth.remember();
    assert_eq!(auth.status(), Status::ConnectePersistant);
    let mut client = Fake::default();
    let input = |id: &str, factor: &str, value: &str| {
        serde_json::from_value(json!({"demande":id,"facteur":factor,"code":value})).unwrap()
    };
    for (epoch, id, factor, value, error) in [
        (lock + 1, request, B, "000042", Error::StepExpired),
        (lock, "autre", B, "000042", Error::StepExpired),
        (lock, request, D, "000042", Error::NoFactor),
        (lock, request, B, "00042", Error::InvalidCodeFormat),
    ] {
        assert_eq!(
            auth.authorize_pairing(&mut client, epoch, input(id, factor, value))
                .err(),
            Some(error)
        );
    }
    assert!(client.calls.is_empty());
    verified["refresh_token"] = json!("renouvellement-apres-association");
    client.responses.extend([
        Ok(challenge(D)),
        Err(Error::InvalidTotp),
        Ok(challenge(A)),
        Ok(verified.clone()),
        Ok(verified["user"].clone()),
    ]);
    assert!(matches!(
        auth.authorize_pairing(&mut client, lock, input(request, B, "000043")),
        Err(Error::InvalidTotp)
    ));
    assert_eq!(profile.start().status(), Status::EnAttente);
    let permit = auth
        .authorize_pairing(&mut client, lock, input(request, B, "000042"))
        .unwrap();
    assert_eq!(client.calls[3].0, Endpoint::VerifyFactor(B.into()));
    assert_eq!(client.calls[3].1, json!({"challenge_id":A,"code":"000042"}));
    assert!(client.responses.is_empty());
    assert_eq!(auth.status(), Status::ConnectePersistant);
    let (record, _) = profile.start().restoring.unwrap();
    assert!(record.refresh == "renouvellement-apres-association");
    *pair = auth.pairing.take();
    permit
}

#[test]
fn gateway_requires_verified_totp_and_password_outside_recovery() {
    let parse = |c| Session::parse(&serde_json::to_vec(&exchange(c, &[B])).unwrap()).unwrap();
    assert_eq!(parse(claims(C)).verified_session().as_deref(), Some(C));
    for (field, invalid) in [
        ("amr", json!([{"method":"password"}])),
        ("amr", json!([{"method":"totp"}])),
        (
            "amr",
            json!([{"method":"totp"},{"method":"password"},{"method":"recovery"}]),
        ),
        ("amr", Value::Null),
        ("role", json!("service_role")),
        ("aud", json!("autre")),
        ("is_anonymous", json!(true)),
        ("sub", json!(D)),
        ("aal", json!("aal1")),
        ("exp", json!(0)),
        ("session_id", json!("invalide")),
        ("iss", json!("https://example.invalid/auth/v1")),
    ] {
        let mut c = claims(C);
        c[field] = invalid;
        assert!(parse(c).verified_session().is_none(), "{field}");
    }
    let mut other = exchange(claims(C), &[B]);
    other["user"]["factors"][0]["factor_type"] = json!("phone");
    let next = Session::parse(&serde_json::to_vec(&other).unwrap()).unwrap();
    assert!(next.verified_session().is_none());
}

struct Sql(Child, BufReader<ChildStdout>);

impl Sql {
    fn start() -> Option<Self> {
        let engine = std::env::var("CLAVE_TEST_DESKTOP_SQL").ok()?;
        assert!(matches!(engine.as_str(), "postgres" | "pglite"));
        let mut process = Command::new("node");
        process
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../tests/sql/desktop.mjs"
            ))
            .arg(engine);
        let mut child = process
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let reader = BufReader::new(child.stdout.take().unwrap());
        Some(Self(child, reader))
    }

    fn send(&mut self, body: &[u8]) -> Zeroizing<Vec<u8>> {
        let pipe = self.0.stdin.as_mut().unwrap();
        pipe.write_all(body).unwrap();
        pipe.write_all(b"\n").unwrap();
        pipe.flush().unwrap();
        let mut reply = Zeroizing::new(Vec::new());
        assert!(self.1.read_until(b'\n', &mut reply).unwrap() > 0);
        reply
    }
}

struct Desktop<'a> {
    auth: Fake,
    dir: &'a std::path::Path,
    storage: &'a Memory,
    sql: Option<Sql>,
    calls: usize,
    result: Option<Result<Bootstrap, bool>>,
    first: Option<Value>,
}

impl Transport for Desktop<'_> {
    fn registration(&self, email: &str) -> Result<transport::Registration, Error> {
        Ok(transport::Registration {
            clave_device_v1: devices::registration(self.dir, self.storage, email)
                .map_err(|_| Error::Device)?,
        })
    }

    fn bootstrap(&mut self, tokens: &Tokens, session: &str) {
        let (dir, storage) = (self.dir, self.storage);
        self.result = Some(transport::send_bootstrap(
            self, dir, storage, tokens, session,
        ));
    }

    fn request(
        &mut self,
        endpoint: Endpoint,
        body: Vec<u8>,
        bearer: Option<&str>,
    ) -> Result<Zeroizing<Vec<u8>>, Error> {
        if endpoint != Endpoint::Gateway {
            return self.auth.request(endpoint, body, bearer);
        }
        let sid = if self.calls < 2 { C } else { D };
        assert!(bearer == exchange(claims(sid), &[B])["access_token"].as_str());
        let request: Value = serde_json::from_slice(&body).unwrap();
        self.calls += 1;
        if self.calls % 2 == 1 {
            assert_eq!(request["op"], "bootstrapChallenge");
            assert!(request["commitment"] == self.auth.calls[0].1["data"]["clave_device_v1"]);
            return Ok(match &mut self.sql {
                Some(sql) => sql.send(&body),
                None => Zeroizing::new(
                    serde_json::to_vec(&json!({
                        "vault": B, "nonce": sid, "at": 1_800_000_000
                    }))
                    .unwrap(),
                ),
            });
        }
        assert_eq!(request["op"], "bootstrap");
        assert_eq!(
            request["data"]["entry"]["change"]["action"]["Create"]["role"],
            "Admin"
        );
        if let Some(first) = &self.first {
            assert!(first["data"] == request["data"]);
            assert!(first["nonce"] != request["nonce"]);
            assert!(first["signature"] != request["signature"]);
        } else {
            self.first = Some(request);
        }
        let ack = self.sql.as_mut().map(|sql| sql.send(&body));
        // Perdre le premier accusé après le COMMIT du banc.
        if self.calls == 2 {
            return Err(Error::Unavailable);
        }
        ack.ok_or(Error::Unavailable)
    }
}

#[test]
fn desktop_signup_otp_totp_and_resume() {
    let dir = tempfile::tempdir().unwrap();
    let mut client = Desktop {
        auth: Fake::default(),
        dir: dir.path(),
        storage: &Memory::default(),
        sql: Sql::start(),
        calls: 0,
        result: None,
        first: None,
    };
    let mut auth = Auth::default();
    let aal1 = |sid, method: &str| {
        let mut c = claims(sid);
        c["aal"] = json!("aal1");
        c["amr"] = json!([{"method":method}]);
        c
    };
    let verified = exchange(claims(C), &[B]);
    client.auth.responses.extend([
        Ok(json!({"id":A})),
        Ok(exchange(aal1(D, "otp"), &[])),
        Ok(exchange(aal1(C, "password"), &[])),
        Ok(enrollment(B)),
        Ok(exchange(aal1(C, "password"), &[])["user"].clone()),
        Ok(challenge(D)),
        Ok(verified.clone()),
        Ok(verified["user"].clone()),
        Ok(Value::Null),
    ]);
    assert_eq!(
        auth.handle(&mut client, Action::SignUp(EMAIL.into(), password())),
        Ok(Status::Confirmation)
    );
    let (endpoint, signup, bearer) = &client.auth.calls[0];
    assert!(endpoint == &Endpoint::SignUp && bearer.is_none());
    assert_eq!(signup.as_object().unwrap().len(), 3);
    let data = &signup["data"];
    assert_eq!(data.as_object().unwrap().len(), 1);
    let hash = data["clave_device_v1"].as_str().unwrap();
    assert!(
        hash.len() == 64
            && hash
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    );
    if let Some(sql) = &mut client.sql {
        assert_eq!(
            sql.send(&serde_json::to_vec(data).unwrap()).as_slice(),
            b"ok\n"
        );
    }
    assert_eq!(
        auth.handle(&mut client, Action::Verify(EMAIL.into(), code())),
        Ok(Status::Connecte)
    );
    assert!(client.auth.calls[1].1["token"] == "000042");
    auth.bootstrap(&mut client);
    assert!(client.result.is_none());
    assert!(matches!(
        auth.handle(
            &mut client,
            Action::Security(Security::Enroll {
                name: "Essai".into(),
                proof: proof(None)
            })
        ),
        Ok(Status::Association(_))
    ));
    assert_eq!(client.auth.calls[2].0, Endpoint::SignIn);
    assert_eq!(
        auth.handle(&mut client, Action::Security(Security::Activate(code()))),
        Ok(Status::Connecte)
    );
    assert!(client.auth.responses.is_empty());
    if super::super::super::sync_enabled() {
        assert_eq!(
            auth.handle(&mut client, Action::SyncStatus),
            Ok(Status::Pret)
        );
    }
    auth.session.as_mut().unwrap().pending = true;
    auth.bootstrap(&mut client);
    assert!(client.result.is_none());
    auth.session.as_mut().unwrap().pending = false;
    auth.bootstrap(&mut client);
    assert_eq!((client.calls, client.result), (2, Some(Err(true))));
    drop(auth);
    // Nouvelle connexion avec facteur existant, même trousseau, nouvelle session.
    let mut auth = Auth::default();
    let next = exchange(claims(D), &[B]);
    client.auth.responses.extend([
        Ok(exchange(aal1(D, "password"), &[B])),
        Ok(challenge(C)),
        Ok(next.clone()),
        Ok(next["user"].clone()),
    ]);
    assert!(matches!(
        auth.handle(&mut client, Action::SignIn(EMAIL.into(), password())),
        Ok(Status::TotpConnexion(_))
    ));
    assert_eq!(
        auth.handle(
            &mut client,
            Action::Security(Security::Totp(B.into(), code()))
        ),
        Ok(Status::Connecte)
    );
    auth.bootstrap(&mut client);
    assert_eq!(client.calls, 4);
    if let Some(mut sql) = client.sql.take() {
        assert_eq!(client.result, Some(Ok(Bootstrap::Confirmed)));
        assert!(sql.0.wait().unwrap().success());
        auth.bootstrap(&mut client);
        assert_eq!(
            (client.calls, client.result),
            (4, Some(Ok(Bootstrap::AlreadyConfirmed)))
        );
    } else {
        assert_eq!(client.result, Some(Err(true)));
    }
}
