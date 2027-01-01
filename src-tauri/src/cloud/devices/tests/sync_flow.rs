use super::super::{
    bootstrap::{original_vault, parse_id, PROJECT},
    gateway::Gateway,
    sync::Queue,
};
use super::*;
use crate::{store::PasswordEntry, AppState};
use std::cell::{Cell, RefCell};
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

mod hosted;
mod latency;

fn local(machine: &Machine) -> AppState {
    local_with_kit(machine).0
}

fn local_with_kit(machine: &Machine) -> (AppState, String) {
    let mut store = machine.vault();
    let kit = store
        .setup_master_password("mot de passe synthétique 35".into())
        .unwrap();
    let state = AppState {
        store: Arc::new(Mutex::new(store)),
        unlock_guard: Default::default(),
        gate: Default::default(),
    };
    (state, kit)
}

fn entry() -> PasswordEntry {
    PasswordEntry {
        plateforme: "Compte synthétique".into(),
        notes: "note privée de test".into(),
        totp_secret: "JBSWY3DPEHPK3PXP".into(),
        mdp: "mdp-fictif-123".into(),
        ..Default::default()
    }
}

#[test]
fn mac_login_keychain_requires_explicit_choice_and_survives_restart() {
    use crate::cloud::{storage::DeviceWriteError, Status};

    struct Mac {
        missing_entitlement: bool,
        login: Memory,
    }

    impl Backend for Mac {
        fn read(&self, _: &str) -> std::result::Result<Option<Secret>, ()> {
            Err(())
        }
        fn write(&self, _: &str, _: &[u8]) -> std::result::Result<(), ()> {
            Err(())
        }
        fn delete(&self, _: &str) -> std::result::Result<(), ()> {
            Err(())
        }
        fn add_device(&self, _: &str, _: &[u8]) -> std::result::Result<(), DeviceWriteError> {
            Err(if self.missing_entitlement {
                DeviceWriteError::MissingEntitlement
            } else {
                DeviceWriteError::Unavailable
            })
        }
        fn login_keychain(&self) -> Option<&dyn Backend> {
            Some(&self.login)
        }
    }

    let dir = tempdir().unwrap();
    let marker = dir.path().join("device-v1.json");
    let mut mac = Mac {
        missing_entitlement: false,
        login: Memory::default(),
    };
    assert!(matches!(
        Device::open(dir.path(), &mac, || true, true),
        Err(Error::Keychain)
    ));
    mac.missing_entitlement = true;
    assert!(matches!(
        Device::load(dir.path(), &mac, || true),
        Err(Error::LoginKeychainRequired)
    ));
    assert!(!marker.exists() && mac.login.0.lock().unwrap().is_empty());

    let (device, pins) = Device::open(dir.path(), &mac, || true, true).unwrap();
    let scope = Scope {
        project: parse_id(PROJECT).unwrap(),
        ..SCOPE
    };
    let account = bootstrap::uuid(scope.account);
    let registry = LocalRegistry(dir.path().join("journal"));
    let mut send = |_| panic!("Aucun envoi attendu");
    let g = Gateway {
        scope,
        device: &device,
        pins,
        session: "test",
        send: RefCell::new(&mut send),
        journal: Default::default(),
        challenge: None,
    };
    let client = Client {
        registry: &registry,
        ..g.client()
    };
    client.create("Poste de test", T).unwrap();
    let state = client.observe(T).unwrap().1;
    let machine = Machine::new();
    let local = local(&machine);
    let mut queue = Queue::activate(&g, &state, &local, local.epoch().unwrap()).unwrap();
    let status = || sync_status(dir.path(), &mac, &account);
    assert_eq!(status(), Status::Actif);
    queue.pause(&g, true).unwrap();
    assert_eq!(status(), Status::Suspendu);
    let (reopened, pins) = Device::open(dir.path(), &mac, || true, false).unwrap();
    assert!(reopened.public == device.public);
    assert!(Queue::read(&reopened.public, pins).unwrap().unwrap().paused);

    // Ni une perte de clé ni une modification du marqueur ne doivent ouvrir une autre identité.
    mac.login.delete(&device.public.slot()).unwrap();
    assert!(matches!(
        Device::open(dir.path(), &mac, || true, true),
        Err(Error::LostIdentity)
    ));
    let mut json: serde_json::Value = serde_json::from_slice(&fs::read(&marker).unwrap()).unwrap();
    json["login_keychain"] = false.into();
    fs::write(&marker, serde_json::to_vec(&json).unwrap()).unwrap();
    assert!(Identity::read(dir.path(), &mac).is_err());
}

#[test]
fn cached_registry_requires_an_intact_journal_and_fresh_server_permission() {
    let a = Machine::new();
    let local = local(&a);
    let epoch = local.epoch().unwrap();
    let reg = LocalRegistry(a.dir.path().join("journal"));
    a.client(&reg).create("Premier", T).unwrap();
    let (journal, state) = a.client(&reg).observe(T).unwrap();
    let calls = RefCell::new(Vec::new());
    let mut send = |packet: Vec<u8>| {
        let body: serde_json::Value = serde_json::from_slice(&packet).unwrap();
        let op = body["op"].as_str().unwrap();
        calls.borrow_mut().push(op.to_owned());
        match op {
            "challenge" => Ok(Secret::new(
                br#"{"nonce":"33333333-3333-4333-8333-333333333333"}"#.to_vec(),
            )),
            "pull" => {
                assert!(body["signature"].is_array());
                assert_eq!(body["head"], serde_json::to_value(state.head).unwrap());
                assert_eq!(body["data"]["epoch"], state.epoch);
                Err(Error::Network)
            }
            "history" => Err(Error::Signature),
            _ => panic!("Aucune publication autorisée"),
        }
    };
    let g = Gateway {
        scope: SCOPE,
        device: &a.device,
        pins: &a.storage,
        session: "test",
        send: RefCell::new(&mut send),
        journal: RefCell::new(journal.clone()),
        challenge: None,
    };
    let mut q = Queue::activate(&g, &state, &local, epoch).unwrap();
    q.revision = 1;
    let prepare = || {
        let cache = CachedRegistry::take(&g);
        sync::prepare(&g, &local, epoch, Some(&q), Some(cache), T)
    };
    assert!(matches!(prepare(), Err(Error::Network)));
    assert_eq!(calls.take(), ["challenge", "pull"]);
    assert!(g.journal.borrow().entries.is_empty());
    g.journal.replace(journal.clone());
    g.journal.borrow_mut().entries[0].signature[0] ^= 1;
    assert!(matches!(prepare(), Err(Error::Signature)));
    assert_eq!(calls.take(), ["challenge", "history"]);
    g.journal.replace(journal);
    g.journal.borrow_mut().envelopes.clear();
    assert!(matches!(prepare(), Err(Error::Signature)));
    assert_eq!(calls.take(), ["challenge", "history"]);
}

#[test]
fn admin_cannot_skip_initial_publication_checks_or_unlock() {
    let a = Machine::new();
    let local = local(&a);
    let mut send = |_| panic!("Aucun envoi attendu");
    let g = Gateway {
        scope: SCOPE,
        device: &a.device,
        pins: &a.storage,
        session: "test",
        send: RefCell::new(&mut send),
        journal: Default::default(),
        challenge: None,
    };
    let epoch = local.epoch().unwrap();
    local
        .active_session(epoch)
        .unwrap()
        .add_password("A".into(), entry())
        .unwrap();
    let reg = LocalRegistry(a.dir.path().join("journal"));
    a.client(&reg).create("Premier", T).unwrap();
    let state = a.client(&reg).observe(T).unwrap().1;
    assert!(matches!(
        Queue::activate(&g, &state, &local, epoch),
        Err(Error::Format)
    ));
    assert!(Queue::load(&g).unwrap().is_none());
    local.store.lock().unwrap().lock();
    assert!(matches!(
        Queue::activate(&g, &state, &local, epoch),
        Err(Error::Denied)
    ));
}

#[test]
fn joining_populated_vaults_preserves_both_sides_and_replays_once() {
    let (a, b) = (Machine::new(), Machine::new());
    let (la, lb) = (local(&a), local(&b));
    let registry = LocalRegistry(a.dir.path().join("journal"));
    a.client(&registry).create("Premier", T).unwrap();
    enroll(&a, &b, &registry, Role::Member);
    let state = b.client(&registry).observe(T).unwrap().1;
    let key = b.client(&registry).current_key(T).unwrap();
    let ctx = |revision| crate::store::SyncContext {
        project: SCOPE.project,
        owner: SCOPE.account,
        vault: SCOPE.vault,
        epoch: 1,
        revision,
    };
    let sa = la.store.lock().unwrap();
    sa.add_password("Perso".into(), entry()).unwrap();
    sa.add_category("Perso (2)".into()).unwrap();
    let first = sa.load().unwrap()["Perso"][0].clone();
    let (space, _, doc, _) = sa
        .reconcile(
            ctx(0),
            key.as_ref(),
            None,
            &sa.sync_identity().unwrap().0,
            false,
        )
        .unwrap();
    let epoch = lb.epoch().unwrap();
    {
        let sb = lb.active_session(epoch).unwrap();
        let mut second = entry();
        second.mdp = "autre valeur fictive".into();
        second.tags = vec!["Important".into()];
        sb.add_password("Perso".into(), second).unwrap();
        sb.add_password("Perso".into(), entry()).unwrap();
        sb.delete_password("Perso".into(), 1).unwrap();
        sb.add_category("Vide".into()).unwrap();
    }
    let mut send = |_| panic!("Pas d’envoi avant la lecture du coffre distant");
    let g = Gateway {
        scope: SCOPE,
        device: &b.device,
        pins: &b.storage,
        session: "test",
        send: RefCell::new(&mut send),
        journal: Default::default(),
        challenge: None,
    };
    Queue::activate(&g, &state, &lb, epoch).unwrap();
    let sb = lb.active_session(epoch).unwrap();
    let bound = sb.sync_identity().unwrap().0;
    // Une édition pendant la première lecture doit aussi rejoindre le coffre.
    sb.add_password("Travail".into(), entry()).unwrap();
    let second = sb.load().unwrap()["Perso"][0].clone();
    let before = sb.sync_stamp().unwrap();
    for (expected, joining) in [(&bound[..], false), ("autre coffre", true)] {
        assert!(sb
            .reconcile(ctx(1), key.as_ref(), doc.as_deref(), expected, joining)
            .is_err());
        assert_eq!(sb.sync_stamp().unwrap(), before);
    }
    let (joined, changed, reply, stamp) = sb
        .reconcile(ctx(1), key.as_ref(), doc.as_deref(), &bound, true)
        .unwrap();
    assert!(changed && reply.is_some() && joined == space);
    // Interruption entre l’écriture locale et celle de la file du trousseau.
    let (_, changed, retry, after) = sb
        .reconcile(ctx(1), key.as_ref(), doc.as_deref(), &bound, true)
        .unwrap();
    assert!(!changed && retry.is_some() && stamp == after);
    let (_, changed, outgoing, _) = sa
        .reconcile(ctx(2), key.as_ref(), retry.as_deref(), &space, false)
        .unwrap();
    assert!(changed && outgoing.is_none());
    let map = sa.load().unwrap();
    assert_eq!(map, sb.load().unwrap());
    assert_eq!(map["Perso"], [first]);
    assert!(map["Perso (2)"].is_empty() && map["Vide"].is_empty());
    assert_eq!(map["Perso (3)"], [second]);
    assert_eq!(map["Travail"].len(), 1);
    assert_eq!(map.values().map(Vec::len).sum::<usize>(), 3);
    assert_eq!(sa.trash_contents().unwrap().0[0].categorie, "Perso (3)");
    let history = sa.history().unwrap();
    assert_eq!(history.len(), 5);
    assert_eq!(
        history
            .iter()
            .filter(|r| r.categorie == "Perso (3)")
            .count(),
        3
    );
    let (_, changed, outgoing, _) = sb
        .reconcile(ctx(2), key.as_ref(), reply.as_deref(), &space, false)
        .unwrap();
    assert!(!changed && outgoing.is_none());
}

#[test]
fn two_profiles_race_offline_and_lost_commit() {
    let Some(engine) = std::env::var("CLAVE_TEST_DESKTOP_SQL").ok() else {
        return local_replicas();
    };
    sql_profiles(&engine, false);
}

#[test]
#[ignore = "Banc local avec PGlite et deux profils jetables"]
fn sync_latency() {
    sql_profiles("pglite", true);
}

fn sql_profiles(engine: &str, measure: bool) {
    assert!(matches!(engine, "postgres" | "pglite"));
    let pairing = std::env::var("CLAVE_TEST_PAIRING").as_deref() == Ok("1");
    assert!(!measure || !pairing);
    let mut child = Command::new("node")
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../tests/sql/desktop.mjs"
        ))
        .args([engine, if measure { "--latency" } else { "--sync" }])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let (a, mut b) = (Machine::new(), Machine::new());
    let (la, kit) = local_with_kit(&a);
    let lb = local(&b);
    let email = "synthetique@example.invalid";
    let account = "11111111-1111-4111-8111-111111111111";
    let sa = "33333333-3333-4333-8333-333333333333";
    let sb = "44444444-4444-4444-8444-444444444444";
    let hash = registration(a.dir.path(), &a.storage, email).unwrap();
    writeln!(input, "{}", serde_json::json!({"clave_device_v1":hash})).unwrap();
    let mut line = String::new();
    output.read_line(&mut line).unwrap();
    assert_eq!(line.trim(), "ok");
    let exchange = RefCell::new(|id: u8, body: Vec<u8>| -> Result<Secret> {
        let raw = std::str::from_utf8(&body).unwrap();
        assert!(
            !raw.contains("mdp-fictif")
                && !raw.contains("JBSWY3DPEHPK3PXP")
                && !raw.contains("note privée")
        );
        writeln!(input, "{id}{raw}").unwrap();
        let mut reply = Vec::new();
        assert!(output.read_until(b'\n', &mut reply).unwrap() > 0);
        if reply == b"conflit\n" {
            return Err(Error::Conflict);
        }
        if reply == b"refus\n" {
            return Err(Error::Signature);
        }
        Ok(Secret::new(reply))
    });
    let mut send_a = |raw| exchange.borrow_mut()(0, raw);
    assert_eq!(
        bootstrap(a.dir.path(), &a.storage, email, account, sa, |raw| send_a(
            raw
        )
        .map_err(|_| false)),
        Ok(Bootstrap::Confirmed)
    );
    let account = parse_id(account).unwrap();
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
        session: sa,
        send: RefCell::new(&mut send_a),
        journal: Default::default(),
        challenge: None,
    };
    let now = || UNIX_EPOCH.elapsed().unwrap().as_secs();
    let root = ga.refresh(now()).unwrap();
    let journal = Journal {
        entries: ga.journal.borrow().entries.clone(),
        envelopes: vec![],
    };
    let race = Cell::new(false);
    let offline = Cell::new(false);
    let lost = Cell::new(false);
    let ea = la.epoch().unwrap();
    let eb = lb.epoch().unwrap();
    let mut initial = |raw| exchange.borrow_mut()(1, raw);
    la.active_session(ea)
        .unwrap()
        .add_password("A".into(), entry())
        .unwrap();
    if !measure {
        let mut other = entry();
        other.plateforme = "Compte à restaurer".into();
        la.active_session(ea).unwrap().add_password("R".into(), other).unwrap();
    }
    assert!(matches!(
        Queue::activate(&ga, &root, &la, ea),
        Err(Error::Format)
    ));
    let before = la.active_session(ea).unwrap().sync_stamp().unwrap();
    let status = || sync_status(a.dir.path(), &a.storage, &bootstrap::uuid(account));
    assert_eq!(status(), crate::cloud::Status::Pret);
    let mut qa = Queue::publish_local(&ga, &root, &la, ea).unwrap();
    assert_eq!(status(), crate::cloud::Status::Actif);
    assert_eq!(
        sync_status(a.dir.path(), &a.storage, sb),
        crate::cloud::Status::Indisponible
    );
    assert!(Queue::publish_local(&ga, &root, &la, ea).is_err());
    qa.pause(&ga, true).unwrap();
    assert_eq!(status(), crate::cloud::Status::Suspendu);
    let mut qa = Queue::load(&ga).unwrap().unwrap();
    assert!(qa.paused);
    qa.pause(&ga, false).unwrap();
    if pairing {
        use super::super::desktop::pairing::{self, Pairing, Step};
        lb.active_session(eb)
            .unwrap()
            .add_password("B".into(), entry())
            .unwrap();
        let mut ra = |raw| exchange.borrow_mut()(0, raw);
        let mut rb = |raw| exchange.borrow_mut()(1, raw);
        assert!(matches!(
            Pairing::find(&mut rb, account, b.id(), sb, eb, now()),
            Err(Error::Expired)
        ));
        let owner = bootstrap::uuid(account);
        assert_eq!(
            enrollment_owner(a.dir.path(), &a.storage, None),
            Some(owner.clone())
        );
        assert_eq!(
            enrollment_owner(a.dir.path(), &a.storage, Some(sb.into())),
            None
        );
        let opened = |app: &AppState, epoch| {
            app.active_session(epoch)
                .unwrap()
                .cache_enrollment_key(Some(owner.clone()), "mot de passe synthétique 35");
        };
        opened(&la, ea);
        let mut report = desktop::Report::default();
        report.origine = true;
        // Simuler l'indisponibilité du relais lors de la première publication,
        // puis la reprise automatique d'un coffre déjà à jour.
        desktop::synchronize(
            &mut ga,
            &mut |_| Err(Error::Network),
            &root,
            &la,
            ea,
            qa,
            None,
            |_| {},
            &mut report,
        )
        .unwrap();
        assert_eq!(report.etat, "association_indisponible");
        assert_eq!(report.revision, Some(1));
        let qa = Queue::load(&ga).unwrap().unwrap();
        desktop::synchronize(
            &mut ga,
            &mut ra,
            &root,
            &la,
            ea,
            qa,
            None,
            |_| {},
            &mut report,
        )
        .unwrap();
        assert_eq!(report.etat, "termine");
        assert!(la
            .active_session(ea)
            .unwrap()
            .enrollment_key(&owner)
            .is_none());
        assert_eq!(before, la.active_session(ea).unwrap().sync_stamp().unwrap());
        // Une autre ouverture conserve le même membre réservé.
        let ready = ga.refresh(now()).unwrap();
        opened(&la, ea);
        let qa = Queue::load(&ga).unwrap().unwrap();
        desktop::synchronize(
            &mut ga,
            &mut ra,
            &ready,
            &la,
            ea,
            qa,
            None,
            |_| {},
            &mut report,
        )
        .unwrap();
        assert_eq!(report.etat, "termine");
        assert!(ga.refresh(now()).unwrap().head == ready.head);
        // Plus aucun appel depuis A jusqu'à la fin de la première synchronisation de B.
        la.store.lock().unwrap().lock();
        let mut request = Some(Pairing::find(&mut rb, account, b.id(), sb, eb, now()).unwrap());
        let approval = crate::cloud::tests::approve_pairing(&mut request, eb);
        let mut request = request.take().unwrap();
        opened(&lb, eb);
        let member = request
            .receive(
                Step::Autoriser(approval),
                &mut rb,
                &b.device,
                &b.storage,
                sb,
                &lb,
                eb,
                now(),
                &mut initial,
            )
            .unwrap()
            .unwrap();
        assert_ne!(member.public.id, b.id());
        assert!(ready.active(&member.public.id).unwrap().identity == member.public);
        assert!(matches!(
            Pairing::find(&mut rb, account, b.id(), sb, eb, now()),
            Err(Error::Expired)
        ));
        b.device = pairing::load(&b.device.public, &b.storage)
            .unwrap()
            .unwrap()
            .0;
        assert!(member.public == b.device.public);
        assert!(enrollment_owner(b.dir.path(), &b.storage, Some(owner)).is_none());
    } else {
        sync::run(&ga, &root, &la, ea, qa, None, |_| {}).unwrap();
        assert_eq!(before, la.active_session(ea).unwrap().sync_stamp().unwrap());
    }
    let gb = Gateway {
        device: &b.device,
        pins: &b.storage,
        scope,
        session: sb,
        send: RefCell::new(&mut initial),
        journal: RefCell::new(journal),
        challenge: None,
    };
    if !pairing {
        gb.client().remember(root.head).unwrap();
        let request = gb
            .client()
            .request("Deuxième ordinateur", Role::Member, now())
            .unwrap();
        gb.client().register(request, now()).unwrap();
        assert!(gb.client().current_key(now()).is_err());
        ga.refresh(now()).unwrap();
        let (challenge, verification) = ga.client().challenge(b.id(), now()).unwrap();
        let (answer, compared) = gb.client().answer(&challenge, now()).unwrap();
        ga.challenge = Some(challenge);
        ga.client()
            .approve(verification, answer, compared, Role::Member, now())
            .unwrap();
    }
    ga.challenge = None;
    let bb = gb.refresh(now()).unwrap();
    assert!(matches!(
        Queue::publish_local(&gb, &bb, &lb, eb),
        Err(Error::Denied)
    ));
    let qb = Queue::activate(&gb, &bb, &lb, eb).unwrap();
    if pairing {
        assert_eq!(
            sync_status(b.dir.path(), &b.storage, &bootstrap::uuid(account)),
            crate::cloud::Status::Actif
        );
        assert_eq!(
            sync_status(b.dir.path(), &b.storage, sa),
            crate::cloud::Status::Indisponible
        );
    }
    sync::run(&gb, &bb, &lb, eb, qb, None, |_| {}).unwrap();
    assert_eq!(
        lb.active_session(eb).unwrap().load().unwrap()["A"][0].mdp,
        entry().mdp
    );
    if pairing {
        assert!(la.active_session(ea).is_err());
        la.store
            .lock()
            .unwrap()
            .unlock("mot de passe synthétique 35".into())
            .unwrap();
    }
    let ea = la.epoch().unwrap();
    let aa = ga.refresh(now()).unwrap();
    // Rattrapage à révision identique. Le serveur ne renvoie pas CLS6 et
    // le moteur ne doit ni écraser le fichier ni republier.
    let before = lb.active_session(eb).unwrap().sync_stamp().unwrap();
    let (_, revision) = sync::run(
        &gb,
        &bb,
        &lb,
        eb,
        Queue::load(&gb).unwrap().unwrap(),
        None,
        |_| panic!("Aucun changement attendu"),
    )
    .unwrap();
    assert_eq!(revision, if pairing { 2 } else { 1 });
    assert_eq!(before, lb.active_session(eb).unwrap().sync_stamp().unwrap());
    if measure {
        latency::run(&gb, &lb, &ga, &la, None, |message| {
            exchange.borrow_mut()(0, message).unwrap()
        });
        writeln!(input, "fin").unwrap();
        assert!(child.wait().unwrap().success());
        return;
    }
    // Une vraie copie du document CLS6, ouverte plus bas après les deux éditions.
    assert_eq!(exchange.borrow_mut()(0, b"archive".to_vec()).unwrap().as_slice(), b"ok\n");
    drop(gb);
    let mut send_b = |raw: Vec<u8>| {
        if offline.get() {
            return Err(Error::Network);
        }
        let publishing = raw.starts_with(br#"{"op":"publish","#);
        if publishing && race.replace(false) {
            sync::run(&ga, &aa, &la, ea, Queue::load(&ga)?.unwrap(), None, |_| {})?;
        }
        let reply = exchange.borrow_mut()(1, raw)?;
        if publishing && lost.replace(false) {
            return Err(Error::Network);
        }
        Ok(reply)
    };
    let gb = Gateway {
        device: &b.device,
        pins: &b.storage,
        scope,
        session: sb,
        send: RefCell::new(&mut send_b),
        journal: Default::default(),
        challenge: None,
    };
    let bb = gb.refresh(now()).unwrap();
    edit(&la, |e| e.notes = "édition A".into());
    {
        let store = la.active_session(ea).unwrap();
        let mut row = store.load().unwrap()["R"][0].clone();
        row.notes = "édition R".into();
        store.update_password("R".into(), 0, row).unwrap();
    }
    edit(&lb, |e| e.email = "b@example.invalid".into());
    let conflict = Cell::new(false);
    let resume = |epoch| {
        sync::run(
            &gb,
            &bb,
            &lb,
            epoch,
            Queue::load(&gb).unwrap().unwrap(),
            None,
            |s| {
                if s == "conflit" {
                    conflict.set(true)
                }
            },
        )
    };
    offline.set(true);
    assert_eq!(resume(eb), Err(Error::Network));
    lb.store.lock().unwrap().lock();
    let mut reboot = b.vault();
    reboot.unlock("mot de passe synthétique 35".into()).unwrap();
    *lb.store.lock().unwrap() = reboot;
    offline.set(false);
    race.set(true);
    lost.set(true);
    assert_eq!(resume(lb.epoch().unwrap()), Err(Error::Uncertain));
    assert!(conflict.get() && !lost.get());
    resume(lb.epoch().unwrap()).unwrap();
    let frame = exchange.borrow_mut()(0, b"signal".to_vec()).unwrap();
    crate::cloud::realtime::tests::receive_sql(&frame, revision + 2, || {
        let latest = ga.refresh(now()).unwrap();
        sync::run(
            &ga,
            &latest,
            &la,
            ea,
            Queue::load(&ga).unwrap().unwrap(),
            None,
            |_| {},
        )
        .unwrap()
        .1
    });
    for l in [&la, &lb] {
        let map = l.store.lock().unwrap().load().unwrap();
        if pairing {
            assert_eq!(map["B"].len(), 1);
            assert_eq!(map["B"][0].mdp, entry().mdp);
        }
        assert_eq!(map["A"][0].notes, "édition A");
        assert_eq!(map["A"][0].email, "b@example.invalid");
        assert_eq!(map["A"][0].totp_secret, entry().totp_secret);
    }
    // R est compatible. Le changement d’adresse sur l’autre ordinateur exclut
    // toute restauration de secrets pour A, même avec une filiation identique.
    let current = ga.refresh(now()).unwrap();
    let queue = Queue::load(&ga).unwrap().unwrap();
    let mut points = sync::points(&ga, &current, &queue).unwrap();
    assert_eq!(points.len(), 1);
    assert!(sync::points(&gb, &current, &Queue::load(&gb).unwrap().unwrap()).is_err());
    assert!(sync::restore(&ga, &current, &queue, &la, ea, points.remove(0)).unwrap());
    let restored = sync::run(&ga, &current, &la, ea, queue, None, |_| {}).unwrap();
    assert_eq!(restored.1, revision + 3);
    let map = la.store.lock().unwrap().load().unwrap();
    assert_eq!(map["R"][0].notes, entry().notes);
    assert_eq!(map["A"][0].notes, "édition A");
    assert_eq!(map["A"][0].email, "b@example.invalid");
    let activity: serde_json::Value = ga.signed("activity", current.head, (), None).unwrap();
    assert!(activity["activity"].as_array().unwrap().iter().any(|row| {
        row[0] == serde_json::json!(b.id()) && row[1].as_u64().unwrap_or_default() > 0
    }));
    ga.client().change_role(b.id(), Role::Admin, now()).unwrap();
    assert!(gb.refresh(now()).unwrap().admin(&b.id()).is_ok());
    ga.client().change_role(b.id(), Role::Member, now()).unwrap();
    assert!(gb.refresh(now()).unwrap().admin(&b.id()).is_err());
    // Le membre a l’ancienne tête en mémoire. Un renommage impose une
    // relecture complète avec les mêmes droits, puis la révocation les retire.
    let resume_cached = || {
        let epoch = lb.epoch().unwrap();
        let q = Queue::load(&gb)?.unwrap();
        let cache = CachedRegistry::take(&gb);
        sync::prepare(&gb, &lb, epoch, Some(&q), Some(cache), now())
    };
    let renamed = ga.client().rename("Premier renommé", now()).unwrap();
    let (fresh, first) = resume_cached().unwrap();
    assert!(fresh.head == renamed && first.is_none());
    ga.client().revoke(b.id(), now()).unwrap();
    assert!(matches!(resume_cached(), Err(Error::Signature)));
    assert!(gb.journal.borrow().entries.is_empty());
    drop(gb);
    let rotated = ga.refresh(now()).unwrap();
    assert_eq!(rotated.epoch, 2);
    assert!(sync::points(&ga, &rotated, &Queue::load(&ga).unwrap().unwrap()).unwrap().is_empty());
    assert!(rotated.active(&b.id()).is_err());
    sync::run(
        &ga,
        &rotated,
        &la,
        ea,
        Queue::load(&ga).unwrap().unwrap(),
        None,
        |_| {},
    )
    .unwrap();
    if pairing {
        // Après consommation, une ouverture normale renouvelle l'accès.
        // Un changement de maître révoque uniquement la place encore libre.
        let mut ra = |raw| exchange.borrow_mut()(0, raw);
        let owner = bootstrap::uuid(account);
        let mut report = desktop::Report::default();
        report.origine = true;
        let mut resume = |g: &mut Gateway<'_>, password: &str| {
            let epoch = la.epoch().unwrap();
            la.active_session(epoch)
                .unwrap()
                .cache_enrollment_key(Some(owner.clone()), password);
            let q = Queue::load(g).unwrap().unwrap();
            let state = g.refresh(now()).unwrap();
            desktop::synchronize(g, &mut ra, &state, &la, epoch, q, None, |_| {}, &mut report)
                .unwrap();
            assert_eq!(report.etat, "termine");
            g.refresh(now()).unwrap()
        };
        let previous = "mot de passe synthétique 35";
        let next = "autre mot de passe synthétique 36";
        let ready = resume(&mut ga, previous);
        let reserved = ready
            .members
            .keys()
            .find(|id| ready.active(id).is_ok() && **id != a.id())
            .unwrap();
        assert_eq!(ready.epoch, 2);
        {
            let mut store = la.store.lock().unwrap();
            store
                .change_master_password(previous.into(), next.into(), &kit)
                .unwrap();
            store.unlock(next.into()).unwrap();
        }
        let renewed = resume(&mut ga, next);
        assert_eq!(renewed.epoch, 3);
        assert!(renewed.active(reserved).is_err());
        assert!(renewed.active(&b.id()).is_err());
        assert_eq!(
            renewed
                .members
                .keys()
                .filter(|id| renewed.active(id).is_ok())
                .count(),
            2
        );
    }
    writeln!(input, "fin").unwrap();
    assert!(child.wait().unwrap().success());
}

fn edit(local: &AppState, change: impl FnOnce(&mut PasswordEntry)) {
    let store = local.store.lock().unwrap();
    let mut row = store.load().unwrap()["A"][0].clone();
    change(&mut row);
    store.update_password("A".into(), 0, row).unwrap();
}

fn local_replicas() {
    let (a, b) = (Machine::new(), Machine::new());
    let (la, lb) = (local(&a), local(&b));
    let registry = LocalRegistry(a.dir.path().join("journal"));
    a.client(&registry).create("Premier", T).unwrap();
    enroll(&a, &b, &registry, Role::Member);
    let ka = a.client(&registry).current_key(T).unwrap();
    let kb = b.client(&registry).current_key(T).unwrap();
    let ctx = |revision| crate::store::SyncContext {
        project: SCOPE.project,
        owner: SCOPE.account,
        vault: SCOPE.vault,
        epoch: 1,
        revision,
    };
    let sa = la.store.lock().unwrap();
    let sb = lb.store.lock().unwrap();
    sa.add_password("A".into(), entry()).unwrap();
    let (space, _, doc, _) = sa
        .reconcile(
            ctx(0),
            ka.as_ref(),
            None,
            &sa.sync_identity().unwrap().0,
            false,
        )
        .unwrap();
    let (_, changed, reply, _) = sb
        .reconcile(
            ctx(1),
            kb.as_ref(),
            doc.as_deref(),
            &sb.sync_identity().unwrap().0,
            true,
        )
        .unwrap();
    assert!(changed && reply.is_none());
    sb.delete_password("A".into(), 0).unwrap();
    let (_, _, deleted, _) = sb
        .reconcile(ctx(1), kb.as_ref(), doc.as_deref(), &space, false)
        .unwrap();
    let (_, changed, reply, _) = sa
        .reconcile(ctx(2), ka.as_ref(), deleted.as_deref(), &space, false)
        .unwrap();
    assert!(changed && reply.is_none() && sa.load().unwrap()["A"].is_empty());
    assert!(sa
        .reconcile(ctx(1), ka.as_ref(), doc.as_deref(), &space, false)
        .unwrap()
        .2
        .is_some());
    assert!(sa.load().unwrap()["A"].is_empty());
}
