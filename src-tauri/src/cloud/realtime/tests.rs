use super::{
    socket::{notification, supervise, Signal},
    *,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use futures_util::{FutureExt, SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::{
    io::{duplex, DuplexStream},
    sync::mpsc,
    time::timeout,
};
use tokio_tungstenite::{
    tungstenite::{protocol::Role, Message},
    WebSocketStream,
};

const OWNER: &str = "11111111-1111-4111-8111-111111111111";
const SID: &str = "33333333-3333-4333-8333-333333333333";

pub(in crate::cloud) mod hosted;

fn session(version: u32) -> Session {
    let claims = json!({"sub":OWNER, "iss":crate::cloud::transport::AUTH, "session_id":SID,
        "role":"authenticated","aud":"authenticated","aal":"aal2","exp":4102444800u64,
        "is_anonymous":false,"amr":[{"method":"password"},{"method":"totp"}]});
    let token = URL_SAFE_NO_PAD.encode(claims.to_string());
    let body = json!({"user":{"id":OWNER,"email_confirmed_at":"2026-01-01","is_anonymous":false,
        "factors":[{"id":SID,"factor_type":"totp","status":"verified"}]},
        "access_token":format!("test.{token}.{version}"),"refresh_token":"fictif","expires_in":3600});
    Session::parse(body.to_string().as_bytes()).unwrap()
}

fn report(status: &'static str, revision: Option<u64>) -> Report {
    let mut r = Report::default();
    r.actif = true;
    r.etat = status;
    r.revision = revision;
    r
}

#[test]
fn metadata_only_canonical_bigint_and_legacy_signal() {
    let request = |body: Value| {
        notification(&json!({"event":"device_pair_requested","type":"broadcast","payload":body}))
    };
    assert_eq!(request(json!({})), Some(Signal::Pair));
    assert_eq!(request(json!({"id":SID})), Some(Signal::Pair));
    assert_eq!(request(json!({"revision":"1"})), None);
    assert_eq!(request(json!({"code":"interdit"})), None);
    let hint = |body: Value| {
        notification(&json!({"event":"vault_changed","type":"broadcast","payload":body}))
    };
    assert_eq!(
        hint(json!({"id":SID,"revision":"9007199254740993"})),
        Some(Signal::Revision(9007199254740993))
    );
    assert_eq!(
        hint(json!({"revision":"9223372036854775807"})),
        Some(Signal::Revision(i64::MAX as u64))
    );
    assert_eq!(hint(json!({})), Some(Signal::Probe));
    assert_eq!(hint(json!({"id":SID})), Some(Signal::Probe));
    for raw in [
        "0",
        "-1",
        "+1",
        "01",
        "9223372036854775808",
        "1.2",
        "NaN",
        "",
    ] {
        assert_eq!(hint(json!({"revision":raw})), None);
    }
    for body in [
        json!({"revision":2}),
        json!({"revision":"2","ciphertext":"interdit"}),
        json!({"revision":"2","id":"autre"}),
        json!(null),
    ] {
        assert_eq!(hint(body), None);
    }
    assert!(notification(&json!({"type":"broadcast","event":"autre","payload":{}})).is_none());
    assert!(
        serde_json::from_value::<Operation>(json!({"automatique":{"session":SID,"cible":1}}))
            .is_err()
    );
    let ipc = serde_json::to_string(&report("termine", Some(9007199254740993))).unwrap();
    assert!(!ipc.contains("revision") && !ipc.contains("9007199254740993"));
}

#[test]
fn burst_echo_and_false_high_watermark_cannot_create_a_loop() {
    let mut q = Reconcile::default();
    q.confirm(4);
    for n in [1, 4, 4] {
        assert!(!q.hint(n));
    }
    assert!(q.hint(8));
    assert!(!q.hint(7));
    assert!(!q.hint(8));
    assert!(q.hint(9));
    assert_eq!(q.take(), Some(9));
    assert_eq!(q.applied, Some(4));
    assert!(q.hint(10));
    q.confirm(9);
    assert_eq!(q.take(), Some(10));
    assert!(q.hint(11)); // écho reçu avant la réponse de publication
    q.confirm(11);
    assert!(!q.pending());
    assert!(q.hint(i64::MAX as u64));
    assert_eq!(q.take(), Some(i64::MAX as u64));
    q.confirm(11);
    assert!(!q.pending());
    assert!(q.hint(12));
    q.probe = true;
    assert_eq!(q.take(), None);
    q.confirm(15);
    assert!(!q.pending());
    for i in 0..50 {
        assert!((Duration::from_secs(1)..=Duration::from_secs(60)).contains(&backoff(i)));
    }
}

#[test]
fn registry_is_bound_to_login_and_unlock() {
    use crate::cloud::devices::tests::cached_registry;
    let c = Control(watch::channel(State::default()).0);
    let auth = session(1);
    let newer = session(2);
    c.open(1);
    c.authenticate(Some(&auth));
    let restore = || c.replace_registry(1, SID, &auth.tokens, Some(cached_registry()));
    assert!(restore().is_none());
    assert!(c.replace_registry(2, SID, &auth.tokens, None).is_none());
    assert!(c.replace_registry(1, "autre", &auth.tokens, None).is_none());
    assert!(c.replace_registry(1, SID, &newer.tokens, None).is_none());
    assert!(c.replace_registry(1, SID, &auth.tokens, None).is_some());
    for status in ["acces", "suspendu"] {
        restore();
        c.observe(1, &report(status, None));
        assert!(c.0.borrow().registry.is_none());
    }
    restore();
    c.authenticate(Some(&newer));
    restore();
    assert!(c.0.borrow().registry.is_none());
    c.replace_registry(1, SID, &newer.tokens, Some(cached_registry()));
    c.close();
    assert!(c.0.borrow().registry.is_none());
}

#[test]
fn lock_expiry_revocation_or_logout_invalidates_authorization() {
    let c = Control(watch::channel(State::default()).0);
    c.open(1);
    let mut auth = session(1);
    c.authenticate(Some(&auth));
    assert!(!c.0.borrow().ready());
    c.observe(1, &report("termine", Some(3)));
    assert!(c.0.borrow().ready());
    c.observe(1, &report("suspendu", None));
    assert!(!c.0.borrow().ready() && !c.0.borrow().queue.pending());
    c.observe(1, &report("termine", Some(3)));
    assert!(c.0.borrow().ready());
    c.close();
    c.observe(1, &report("termine", Some(4)));
    assert!(!c.0.borrow().ready());
    c.open(2);
    c.observe(1, &report("termine", Some(4)));
    assert!(!c.0.borrow().ready());
    c.observe(2, &report("termine", Some(5)));
    c.observe(2, &report("acces", None));
    assert!(!c.0.borrow().ready());
    auth.pending = true;
    c.authenticate(Some(&auth));
    assert!(c.0.borrow().login.is_none());
    c.authenticate(Some(&session(2)));
    c.observe(2, &report("termine", Some(5)));
    c.authenticate(None);
    assert!(c.0.borrow().login.is_none());
    assert!(!c.0.borrow().queue.pending());
}

type Socket = WebSocketStream<DuplexStream>;

#[tokio::test(start_paused = true)]
async fn serial_dispatch_preserves_inflight_edits_and_skips_covered_hints() {
    let c = Control(watch::channel(State::default()).0);
    let (tx, mut calls) = mpsc::unbounded_channel();
    let driver = c.clone();
    let task = tokio::spawn(async move {
        driver
            .dispatch(
                |lock, operation| {
                    let Operation::Automatique { session, cible } = operation else {
                        panic!()
                    };
                    assert_eq!(lock, 3);
                    assert_eq!(session, SID);
                    let (done, reply) = tokio::sync::oneshot::channel();
                    tx.send((cible, done)).unwrap();
                    async move { reply.await.unwrap() }
                },
                |_| {},
            )
            .await;
    });
    c.open(3);
    c.authenticate(Some(&session(1)));
    async fn next_call<T>(calls: &mut mpsc::UnboundedReceiver<T>) -> T {
        timeout(Duration::from_millis(100), calls.recv())
            .await
            .unwrap()
            .unwrap()
    }
    let (target, done) = next_call(&mut calls).await;
    assert_eq!(target, None);
    let finish = |n, done: tokio::sync::oneshot::Sender<super::super::Reply>| {
        let r = report("termine", Some(n));
        c.observe(3, &r);
        done.send(Ok(Status::Coffre(r))).unwrap();
    };
    finish(4, done);
    c.0.send_modify(|s| {
        for n in [5, 7, 5, 6, 7] {
            s.queue.hint(n);
        }
    });
    let (target, done) = next_call(&mut calls).await;
    assert_eq!(target, Some(7));
    c.changed();
    for _ in 0..10 {
        c.changed();
    }
    c.0.send_modify(|s| {
        s.queue.hint(8);
    });
    assert!(timeout(Duration::from_secs(2), calls.recv()).await.is_err());
    finish(7, done);
    let (target, done) = next_call(&mut calls).await;
    assert_eq!(target, Some(8));
    c.0.send_modify(|s| {
        s.queue.hint(9);
    });
    finish(9, done);
    assert!(timeout(Duration::from_secs(120), calls.recv())
        .await
        .is_err());
    c.changed();
    let (target, done) = next_call(&mut calls).await;
    assert_eq!(target, Some(0));
    finish(10, done);
    // Un succès manuel ou une pause pendant la coupure annule le réveil différé.
    for action in [report("termine", Some(11)), report("suspendu", None)] {
        c.changed();
        let (_, done) = next_call(&mut calls).await;
        done.send(Ok(Status::Coffre(report("hors_ligne", None))))
            .unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        c.observe(3, &action);
        assert!(timeout(Duration::from_secs(65), calls.recv())
            .await
            .is_err());
    }
    c.shutdown();
    task.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn prolonged_http_outage_retries_without_another_edit_or_socket_event() {
    let c = Control(watch::channel(State::default()).0);
    c.open(1);
    c.authenticate(Some(&session(1)));
    c.observe(1, &report("termine", Some(3)));
    let calls = std::cell::Cell::new(0);
    let work = c.dispatch(
        |_, _| {
            calls.set(calls.get() + 1);
            let r = match calls.get() {
                1 => report("incertain", None),
                2..=5 => report("hors_ligne", None),
                _ => report("termine", Some(4)),
            };
            c.observe(1, &r);
            std::future::ready(Ok(Status::Coffre(r)))
        },
        |r| {
            if r.etat == "termine" {
                c.shutdown();
            }
        },
    );
    timeout(Duration::from_secs(90), work).await.unwrap();
    assert_eq!(calls.get(), 6);
}

async fn read(ws: &mut Socket) -> Value {
    let m = ws.next().await.unwrap().unwrap();
    serde_json::from_str(m.to_text().unwrap()).unwrap()
}

async fn write(ws: &mut Socket, v: Value) {
    ws.send(Message::Text(v.to_string().into())).await.unwrap();
}

async fn join(ws: &mut Socket, version: u32) {
    let v = read(ws).await;
    assert_eq!(v["topic"], format!("realtime:clave:{OWNER}"));
    assert_eq!(v["event"], "phx_join");
    assert_eq!(v["payload"]["config"]["private"], true);
    assert_eq!(v["payload"]["config"]["postgres_changes"], json!([]));
    assert!(v["payload"]["access_token"] == session(version).tokens.access_token);
    write(
        ws,
        json!({"topic":v["topic"],"event":"phx_reply","ref":v["ref"],"payload":{"status":"ok"}}),
    )
    .await;
}

// Banc desktop. Une écriture durable doit réveiller le pilote local sans intervention.
pub(in crate::cloud) fn publish_sql(
    revision: u64,
    sender: Option<&Session>,
    edit: impl FnOnce(Control),
    sync: impl Fn() -> u64,
) {
    let c = Control(watch::channel(State::default()).0);
    c.open(1);
    match sender {
        Some(login) => c.authenticate(Some(login)),
        None => c.authenticate(Some(&session(1))),
    }
    c.observe(1, &report("termine", Some(revision - 1)));
    c.0.send_modify(|s| {
        s.queue.take();
    });
    edit(c.clone());
    assert!(c.0.borrow().queue.local);
    // La file est déjà prête. Garder le client HTTPS bloquant hors de Tokio.
    c.dispatch(
        |_, op| {
            assert!(matches!(op, Operation::Automatique { cible: Some(0), .. }));
            let r = report("termine", Some(sync()));
            c.observe(1, &r);
            std::future::ready(Ok(Status::Coffre(r)))
        },
        |r| {
            assert_eq!(r.revision, Some(revision));
            c.shutdown();
        },
    )
    .now_or_never()
    .expect("Écriture locale non traitée");
}

// Banc desktop. La dernière révision provient du déclencheur SQL, sous RLS.
// Seul le serveur Phoenix est remplacé par un pair WebSocket en mémoire.
pub(in crate::cloud) fn receive_sql(frame: &[u8], revision: u64, sync: impl Fn() -> u64) {
    let frame: Value = serde_json::from_slice(frame).unwrap();
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap()
        .block_on(async {
            let c = Control(watch::channel(State::default()).0);
            c.open(1);
            c.authenticate(Some(&session(1)));
            c.observe(1, &report("termine", Some(revision - 1)));
            let (tx, mut sockets) = mpsc::unbounded_channel();
            let (events, mut statuses) = mpsc::unbounded_channel();
            let driver = c.clone();
            let socket = tokio::spawn(async move {
                supervise(
                    &driver,
                    || async {
                        let (a, b) = duplex(8192);
                        tx.send(Socket::from_raw_socket(b, Role::Server, None).await)
                            .unwrap();
                        Ok(Socket::from_raw_socket(a, Role::Client, None).await)
                    },
                    |_, _| std::future::ready(false),
                    |e| {
                        events.send(e).unwrap();
                    },
                    backoff,
                )
                .await;
            });
            let mut ws = sockets.recv().await.unwrap();
            join(&mut ws, 1).await;
            for expected in ["connexion", "connecte", "abonne"] {
                assert_eq!(statuses.recv().await, Some(expected));
            }
            // Livrer deux fois le même événement validé de B.
            c.0.send_modify(|s| {
                s.queue.take();
            });
            write(&mut ws, frame.clone()).await;
            write(&mut ws, frame).await;
            assert_eq!(
                timeout(Duration::from_secs(3), statuses.recv())
                    .await
                    .unwrap(),
                Some("distant")
            );
            let calls = std::cell::Cell::new(0);
            c.dispatch(
                |_, op| {
                    assert!(
                        matches!(op, Operation::Automatique { cible: Some(n), .. } if n == revision)
                    );
                    calls.set(calls.get() + 1);
                    let r = report("termine", Some(sync()));
                    c.observe(1, &r);
                    std::future::ready(Ok(Status::Coffre(r)))
                },
                |r| {
                    assert_eq!(r.revision, Some(revision));
                    assert!(!c.0.borrow().queue.pending());
                    c.shutdown();
                },
            )
            .await;
            assert_eq!(calls.get(), 1);
            socket.await.unwrap();
        });
}

#[tokio::test(start_paused = true)]
async fn websocket_heartbeat_reconnect_catch_up_and_reauthorize() {
    let c = Control(watch::channel(State::default()).0);
    let (tx, mut sockets) = mpsc::unbounded_channel();
    let (events, mut statuses) = mpsc::unbounded_channel();
    let (verified, mut checks) = mpsc::unbounded_channel();
    let driver = c.clone();
    let task = tokio::spawn(async move {
        supervise(
            &driver,
            || async {
                let (a, b) = duplex(8192);
                let server = Socket::from_raw_socket(b, Role::Server, None).await;
                tx.send(server).unwrap();
                Ok(Socket::from_raw_socket(a, Role::Client, None).await)
            },
            |lock, sid| {
                verified.send((lock, sid)).unwrap();
                std::future::ready(true)
            },
            |e| {
                events.send(e).unwrap();
            },
            |_| Duration::from_secs(60),
        )
        .await;
    });
    c.open(1);
    c.authenticate(Some(&session(1)));
    assert!(timeout(Duration::from_secs(2), sockets.recv())
        .await
        .is_err());
    c.observe(1, &report("termine", Some(4)));
    let mut ws = sockets.recv().await.unwrap();
    let broadcast = |owner: &str| {
        json!({"topic":format!("realtime:clave:{owner}"),"event":"broadcast",
        "payload":{"type":"broadcast","event":"vault_changed","payload":{"revision":"7","id":SID}}})
    };
    write(&mut ws, broadcast(OWNER)).await; // avant approbation
    join(&mut ws, 1).await;
    for status in ["connexion", "connecte", "abonne"] {
        assert_eq!(statuses.recv().await, Some(status));
    }
    c.0.send_modify(|s| {
        assert!(s.queue.probe);
        assert_eq!(s.queue.wanted, 0);
        s.queue.take();
    });
    write(&mut ws, broadcast(SID)).await;
    write(&mut ws, broadcast(OWNER)).await;
    write(&mut ws, broadcast(OWNER)).await;
    assert_eq!(statuses.recv().await, Some("distant"));
    let beat = read(&mut ws).await;
    assert_eq!(beat["event"], "heartbeat");
    assert_eq!(c.0.borrow().queue.wanted, 7);
    write(
        &mut ws,
        json!({"topic":"phoenix","event":"phx_reply","ref":beat["ref"],"payload":{"status":"ok"}}),
    )
    .await;
    assert_eq!(read(&mut ws).await["event"], "heartbeat");
    // Pas d’accusé du deuxième heartbeat. La connexion suivante doit sonder
    // même si aucun événement ne parvient au client après la coupure.
    assert_eq!(statuses.recv().await, Some("reconnexion"));
    drop(ws);
    assert!(timeout(Duration::from_secs(1), sockets.recv())
        .await
        .is_err());
    // L’échange HTTPS après retour du réseau interrompt les 60 s de reprise.
    c.observe(1, &report("termine", Some(7)));
    let mut next = timeout(Duration::from_millis(100), sockets.recv())
        .await
        .unwrap()
        .unwrap();
    join(&mut next, 1).await;
    assert_eq!(checks.recv().await, Some((1, SID.to_string())));
    assert_eq!(statuses.recv().await, Some("connecte"));
    assert_eq!(statuses.recv().await, Some("abonne"));
    assert!(c.0.borrow().queue.probe);
    c.authenticate(Some(&session(2)));
    assert!(next.next().await.unwrap().unwrap().is_close());
    assert!(!c.0.borrow().ready());
    c.observe(1, &report("termine", Some(9)));
    let mut renewed = sockets.recv().await.unwrap();
    join(&mut renewed, 2).await;
    c.authenticate(None);
    assert!(renewed.next().await.unwrap().unwrap().is_close());
    assert!(timeout(Duration::from_secs(90), sockets.recv())
        .await
        .is_err());
    c.shutdown();
    task.await.unwrap();
}
