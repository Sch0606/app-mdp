//! Recette explicite sur le projet hébergé. Deux identités temporaires, deux
//! sessions AAL2, un compte de test Resend créé spécialement pour cet essai.
use super::*;
use crate::cloud::{
    realtime::tests::hosted::Live,
    transport::{post, Body, Endpoint, Registration, Supabase, Transport},
    Session,
};
use std::time::Duration;
use zeroize::Zeroizing;

struct Computer {
    http: RefCell<Supabase>,
    session: Session,
    sid: String,
}

impl Drop for Computer {
    fn drop(&mut self) {
        if self.session.logout(self.http.get_mut()).is_err() {
            eprintln!("Déconnexion non confirmée");
        }
    }
}

impl Computer {
    fn send(&self, packet: Vec<u8>) -> Result<Secret> {
        let body = std::str::from_utf8(&packet).unwrap();
        assert!(
            !body.contains("mdp-fictif")
                && !body.contains("note privée")
                && !body.contains("JBSWY3DPEHPK3PXP")
        );
        // À l’association uniquement, laisser passer deux secondes entre la
        // signature datée et l’envoi. Le serveur refuse une date future même
        // si les horloges diffèrent d’une seconde. Hors chronométrage.
        if body.starts_with(r#"{"op":"append","#) {
            std::thread::sleep(Duration::from_secs(2));
        }
        self.http
            .borrow_mut()
            .request(
                Endpoint::Gateway,
                packet,
                Some(&self.session.tokens.access_token),
            )
            .map_err(|error| {
                eprintln!("Passerelle : {error:?}");
                match error {
                    crate::cloud::transport::Error::GatewayDenied => Error::Signature,
                    crate::cloud::transport::Error::Conflict => Error::Conflict,
                    _ => Error::Network,
                }
            })
    }
}

fn client() -> Supabase {
    Supabase::configured(std::env::var_os("CLAVE_TEST_REALTIME_PUBLIC"), "").unwrap()
}

fn now() -> u64 {
    UNIX_EPOCH.elapsed().unwrap().as_secs()
}

#[derive(Deserialize)]
struct Factor {
    id: String,
    totp: Seed,
}

#[derive(Deserialize)]
struct Seed {
    secret: String,
}

impl Drop for Seed {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.secret);
    }
}

fn login(email: &str, password: &str, factor: &mut Option<Factor>) -> Computer {
    let mut http = client();
    let reply = post(
        &mut http,
        Endpoint::SignIn,
        Body::Credentials { email, password },
    )
    .unwrap();
    let first = Session::with_factors(&mut http, &reply).unwrap();
    assert!(first.tokens.user.email.as_deref() == Some(email));
    if factor.is_none() {
        let body = Body::Enroll {
            factor_type: "totp",
            friendly_name: "Test temporaire Clave",
            issuer: "Clave Cloud",
        };
        let result = http
            .request(
                Endpoint::Enroll,
                serde_json::to_vec(&body).unwrap(),
                Some(&first.tokens.access_token),
            )
            .unwrap();
        *factor = Some(serde_json::from_slice(&result).unwrap());
    } else {
        // Le même code ne doit jamais être présenté sur les deux sessions.
        std::thread::sleep(Duration::from_secs(31 - now() % 30));
    }
    let factor = factor.as_ref().unwrap();
    if now() % 30 >= 25 {
        std::thread::sleep(Duration::from_secs(31 - now() % 30));
    }
    let code = crate::totp_at(&factor.totp.secret, now()).unwrap();
    let session = first.challenge(&mut http, &factor.id, &code.code).unwrap();
    let sid = session.verified_session().expect("Session AAL2 requise");
    Computer {
        http: RefCell::new(http),
        session,
        sid,
    }
}

fn signup(a: &Machine) -> (Computer, Computer) {
    let mut http = client();
    let nonce = format!("{:032x}", rand::random::<u128>());
    let email = format!("delivered+clave-{nonce}@resend.dev");
    let password = Zeroizing::new(format!("T!9a{:032x}", rand::random::<u128>()));
    let data = Registration {
        clave_device_v1: registration(a.dir.path(), &a.storage, &email).unwrap(),
    };
    println!("ESSAI {nonce}");
    post(
        &mut http,
        Endpoint::SignUp,
        Body::Signup {
            email: &email,
            password: &password,
            data,
        },
    )
    .unwrap();
    println!("CONFIRMATION");
    let mut token = Zeroizing::new(String::new());
    std::io::stdin().read_line(&mut token).unwrap();
    let token = token.trim();
    assert!(token.len() == 6 && token.bytes().all(|b| b.is_ascii_digit()));
    let verified = post(
        &mut http,
        Endpoint::Verify,
        Body::Verify {
            email: &email,
            token,
            r#type: "signup",
        },
    )
    .unwrap();
    let signup = Session::parse(&verified).unwrap();
    assert!(signup.tokens.user.email.as_deref() == Some(&email));
    signup.logout(&mut http).unwrap();
    println!("Adresse confirmée");
    let mut factor = None;
    let first = login(&email, &password, &mut factor);
    println!("Premier profil authentifié");
    let second = login(&email, &password, &mut factor);
    assert!(
        first.sid != second.sid && first.session.tokens.user.id == second.session.tokens.user.id
    );
    println!("Deux sessions distinctes confirmées");
    (first, second)
}

#[test]
#[ignore = "Crée un compte synthétique sur Supabase, à supprimer après la recette"]
fn internet() {
    assert_eq!(
        std::env::var("CLAVE_TEST_HOSTED").as_deref(),
        Ok("compte-jetable")
    );
    let (a, b) = (Machine::new(), Machine::new());
    let (la, lb) = (local(&a), local(&b));
    let (ea, eb) = (la.epoch().unwrap(), lb.epoch().unwrap());
    let (first, second) = signup(&a);
    let (sa, sb) = (first.sid.clone(), second.sid.clone());
    let account = first.session.tokens.user.id.clone();
    let email = first.session.tokens.user.email.clone().unwrap();
    let mut send_a = |packet| first.send(packet);
    assert_eq!(
        bootstrap(a.dir.path(), &a.storage, &email, &account, &sa, |p| send_a(
            p
        )
        .map_err(|_| false)),
        Ok(Bootstrap::Confirmed)
    );
    let account = parse_id(&account).unwrap();
    let scope = Scope {
        project: parse_id(PROJECT).unwrap(),
        account,
        vault: original_vault(account, &a.device, &a.storage)
            .unwrap()
            .unwrap(),
    };
    let mut ga = Gateway {
        device: &a.device,
        pins: &a.storage,
        scope,
        session: &sa,
        send: RefCell::new(&mut send_a),
        journal: Default::default(),
        challenge: None,
    };
    let root = ga.refresh(now()).unwrap();
    la.active_session(ea)
        .unwrap()
        .add_password("A".into(), entry())
        .unwrap();
    let queue = Queue::publish_local(&ga, &root, &la, ea).unwrap();
    assert_eq!(
        sync::run(&ga, &root, &la, ea, queue, None, |_| {})
            .unwrap()
            .1,
        1
    );
    println!("Première publication confirmée");
    let mut send_b = |packet| second.send(packet);
    let gb = Gateway {
        device: &b.device,
        pins: &b.storage,
        scope,
        session: &sb,
        send: RefCell::new(&mut send_b),
        journal: RefCell::new(Journal {
            entries: ga.journal.borrow().entries.clone(),
            envelopes: vec![],
        }),
        challenge: None,
    };
    gb.client().remember(root.head).unwrap();
    let request = gb
        .client()
        .request("Deuxième profil de test", Role::Member, now())
        .unwrap();
    gb.client().register(request, now()).unwrap();
    ga.refresh(now()).unwrap();
    let (challenge, verification) = ga.client().challenge(b.id(), now()).unwrap();
    let (answer, compared) = gb.client().answer(&challenge, now()).unwrap();
    ga.challenge = Some(challenge);
    ga.client()
        .approve(verification, answer, compared, Role::Member, now())
        .unwrap();
    ga.challenge = None;
    ga.refresh(now()).unwrap();
    let member = gb.refresh(now()).unwrap();
    let queue = Queue::activate(&gb, &member, &lb, eb).unwrap();
    assert_eq!(
        sync::run(&gb, &member, &lb, eb, queue, None, |_| {})
            .unwrap()
            .1,
        1
    );
    assert!(
        la.active_session(ea).unwrap().load().unwrap()
            == lb.active_session(eb).unwrap().load().unwrap()
    );
    println!("Coffres associés");
    let live = Live::open(client().key, &second.session, &first.session);
    println!("Abonnement privé confirmé");
    // Deux fenêtres de test ouvertes avec le réglage de dix minutes.
    // Le trafic réseau ne doit jamais prolonger le déverrouillage.
    for (profile, epoch) in [(&la, ea), (&lb, eb)] {
        profile
            .active_session(epoch)
            .unwrap()
            .record_activity(600_000)
            .unwrap();
    }
    let mut ui = Command::new("node")
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../tests/sql/syncLatency.mjs"
        ))
        .arg("--hosted-ui")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let input = RefCell::new(ui.stdin.take().unwrap());
    let output = RefCell::new(BufReader::new(ui.stdout.take().unwrap()));
    latency::run(&gb, &lb, &ga, &la, Some(&live), |message| {
        assert!(message == b"clic" || message.starts_with(br#"{"affichage":"#));
        writeln!(
            input.borrow_mut(),
            "{}",
            std::str::from_utf8(&message).unwrap()
        )
        .unwrap();
        let mut reply = Vec::new();
        assert!(output.borrow_mut().read_until(b'\n', &mut reply).unwrap() > 0);
        Secret::new(reply)
    });
    drop(input);
    assert!(ui.wait().unwrap().success());
    println!("35 révisions reçues et vérifiées");
}
