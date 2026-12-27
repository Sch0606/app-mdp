//! Phoenix JSON v1. Un seul canal par connexion, sans Presence ni Postgres Changes.
use super::{backoff, Control, Login, Operation, State, Status};
use crate::{
    cloud::transport::{valid_id, AUTH},
    safe_fetch,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::{future::Future, sync::Arc, time::Duration};
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
    time::{sleep, sleep_until, timeout, Instant},
};
use tokio_tungstenite::{
    client_async_tls_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};
use url::Url;

const TIMEOUT: Duration = Duration::from_secs(10);
const HEARTBEAT: Duration = Duration::from_secs(15);
const MAX_FRAME: usize = 8192;

pub(super) async fn connect(key: &str) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>, ()> {
    let mut url = Url::parse(AUTH)
        .and_then(|u| u.join("/realtime/v1/websocket"))
        .map_err(|_| ())?;
    let tcp = safe_fetch::realtime_socket(url.clone()).await?;
    url.set_scheme("wss").map_err(|_| ())?;
    url.query_pairs_mut()
        .append_pair("apikey", key)
        .append_pair("vsn", "1.0.0");
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME))
        .max_frame_size(Some(MAX_FRAME));
    client_async_tls_with_config(url.as_str(), tcp, Some(config), None)
        .await
        .map(|(ws, _)| ws)
        .map_err(|_| ())
}

#[derive(PartialEq, Debug)]
pub(super) enum Signal {
    Joined,
    Pair,
    Revision(u64),
    Probe,
}

pub(super) fn notification(data: &Value) -> Option<Signal> {
    if data["type"] != "broadcast" {
        return None;
    }
    let obj = data["payload"].as_object()?;
    if obj.keys().any(|k| k != "revision" && k != "id")
        || obj
            .get("id")
            .is_some_and(|id| !id.as_str().is_some_and(valid_id))
    {
        return None;
    }
    if data["event"] == "device_pair_requested" {
        return (!obj.contains_key("revision")).then_some(Signal::Pair);
    }
    if data["event"] != "vault_changed" {
        return None;
    }
    // Compatibilité avec la première migration, qui envoyait un objet vide.
    let Some(value) = obj.get("revision") else {
        return Some(Signal::Probe);
    };
    let raw = value.as_str()?;
    let n = raw.parse::<u64>().ok()?;
    (n > 0 && n <= i64::MAX as u64 && n.to_string() == raw).then_some(Signal::Revision(n))
}

async fn send<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    value: Value,
) -> Result<(), ()> {
    timeout(TIMEOUT, ws.send(Message::Text(value.to_string().into())))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())
}

async fn receive<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    login: &Login,
    mut signal: impl FnMut(Signal),
) -> Result<(), ()> {
    let topic = format!("realtime:clave:{}", login.owner);
    send(
        ws,
        json!({
            "topic":topic, "event":"phx_join", "ref":"1", "join_ref":"1",
            "payload":{"access_token":login.jwt.as_str(),"config":{
                "private":true,"broadcast":{"ack":false,"self":false},
                "presence":{"enabled":false},"postgres_changes":[]
            }}
        }),
    )
    .await?;
    let mut joined = false;
    let mut reference = 1u64;
    let mut outstanding = None;
    let mut deadline = Instant::now() + TIMEOUT;
    loop {
        tokio::select! {
            biased;
            _ = sleep_until(deadline) => {
                if !joined || outstanding.is_some() { return Err(()); }
                reference += 1;
                let id = reference.to_string();
                send(ws, json!({"topic":"phoenix","event":"heartbeat","ref":id,"payload":{}})).await?;
                outstanding = Some(id);
                deadline = Instant::now() + TIMEOUT;
            }
            msg = ws.next() => {
                let text = match msg {
                    Some(Ok(Message::Text(t))) if t.len() <= MAX_FRAME => t,
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => return Err(()),
                };
                let Ok(m) = serde_json::from_str::<Value>(&text) else { continue };
                let payload = &m["payload"];
                let event = m["event"].as_str();
                if m["topic"] == "phoenix" && event == Some("phx_reply") {
                    if outstanding.is_some() && m["ref"].as_str() == outstanding.as_deref() {
                        if payload["status"] != "ok" { return Err(()); }
                        outstanding = None;
                        deadline = Instant::now() + HEARTBEAT;
                    }
                    continue;
                }
                if m["topic"] != topic || (!m["join_ref"].is_null() && m["join_ref"] != "1") {
                    continue;
                }
                match event {
                    Some("phx_reply") if !joined && m["ref"] == "1" => {
                        if payload["status"] != "ok" { return Err(()); }
                        joined = true;
                        deadline = Instant::now() + HEARTBEAT;
                        signal(Signal::Joined);
                    }
                    Some("phx_error" | "phx_close") => return Err(()),
                    Some("system") if payload["status"] == "error" => return Err(()),
                    Some("broadcast") if joined => {
                        if let Some(hint) = notification(payload) { signal(hint); }
                    }
                    _ => (),
                }
            }
        }
    }
}

pub(super) async fn listen(control: &Control, app: &AppHandle, key: &str) {
    supervise(
        control,
        || connect(key),
        |lock, sid| async move {
            // Une révocation a pu être publiée pendant la coupure. Vérifier
            // le registre et l’enveloppe avant de réutiliser le canal.
            let result = super::submit(app, lock, Operation::Reabonner(sid)).await;
            if let Ok(Status::Coffre(report)) = result {
                if report.actif && report.etat == "autorise" {
                    return true;
                }
                if control.0.borrow().lock == Some(lock) {
                    let _ = app.emit_to("main", "rapport-cloud", report);
                }
            }
            false
        },
        |status| {
            if status == "association" {
                let _ = app.emit_to("main", "demande-association", ());
            } else {
                let _ = app.emit_to("main", "realtime-cloud", status);
            }
        },
        backoff,
    )
    .await;
}

pub(super) async fn supervise<S, F, V>(
    control: &Control,
    dial: impl Fn() -> F,
    verify: impl Fn(u64, String) -> V,
    emit: impl Fn(&'static str),
    delay: impl Fn(u32) -> Duration,
) where
    S: AsyncRead + AsyncWrite + Unpin,
    F: Future<Output = Result<WebSocketStream<S>, ()>>,
    V: Future<Output = bool>,
{
    let mut rx = control.0.subscribe();
    loop {
        let (lock, login) = {
            let Ok(s) = rx.wait_for(|s| s.ready() || s.shutdown).await else {
                return;
            };
            if s.shutdown {
                return;
            }
            (s.lock.unwrap(), s.login.clone().unwrap())
        };
        let invalid = |s: &State| !s.ready() || !s.matches(lock, &login);
        let mut attempt = 0u32;
        emit("connexion");
        loop {
            let result = tokio::select! {
                biased;
                _ = rx.wait_for(invalid) => break,
                result = timeout(TIMEOUT, dial()) => result,
            };
            if let Ok(Ok(mut ws)) = result {
                emit("connecte");
                let started = Instant::now();
                let cancelled = tokio::select! {
                    biased;
                    _ = rx.wait_for(invalid) => true,
                    _ = async {
                        if attempt > 0 && !verify(lock, login.session.clone()).await { return; }
                        if invalid(&control.0.borrow()) { return; }
                        let _ = receive(&mut ws, &login, |signal| {
                            if let Some(status) = record(control, lock, &login, signal) { emit(status); }
                        }).await;
                    } => false,
                };
                let _ = timeout(Duration::from_millis(500), ws.close(None)).await;
                if cancelled {
                    break;
                }
                if started.elapsed() > HEARTBEAT * 2 {
                    attempt = 0;
                }
            }
            let epoch = rx.borrow().retry_epoch;
            emit(if attempt >= 4 {
                "indisponible"
            } else {
                "reconnexion"
            });
            tokio::select! {
                // Un échange HTTPS vient de réussir. Retenter le canal sans
                // attendre la fin du délai, avec la même vérification des droits.
                _ = rx.wait_for(|s| invalid(s) || s.retry_epoch != epoch) => {
                    if invalid(&control.0.borrow()) { break; }
                },
                _ = sleep(delay(attempt)) => (),
            }
            attempt = attempt.saturating_add(1);
        }
        emit("deconnecte");
    }
}

fn record(
    control: &Control,
    lock: u64,
    login: &Arc<Login>,
    signal: Signal,
) -> Option<&'static str> {
    let changed = control.0.send_if_modified(|s| {
        if !s.ready() || !s.matches(lock, login) {
            return false;
        }
        match signal {
            Signal::Joined | Signal::Probe => {
                s.queue.probe = true;
                true
            }
            Signal::Revision(n) => s.queue.hint(n),
            Signal::Pair => true,
        }
    });
    changed.then_some(if signal == Signal::Pair {
        "association"
    } else if signal == Signal::Joined {
        "abonne"
    } else {
        "distant"
    })
}

// Sonde explicite, sans profil, sans JWT et sans écriture sur le coffre.
#[cfg(test)]
#[tokio::test]
#[ignore = "Accès réseau au projet hébergé avec sa seule clé publiable"]
async fn hosted_private_denial() {
    let key = std::env::var("CLAVE_TEST_REALTIME_PUBLIC").unwrap();
    assert!(crate::cloud::config::is_publishable(&key));
    let mut ws = timeout(Duration::from_secs(20), connect(&key))
        .await
        .unwrap()
        .unwrap();
    let topic = format!("realtime:clave:sonde-{:032x}", rand::random::<u128>());
    send(
        &mut ws,
        json!({
            "topic":topic, "event":"phx_join", "ref":"1", "join_ref":"1",
            "payload":{"config":{"private":true,"broadcast":{"ack":false,"self":false},
                "presence":{"enabled":false},"postgres_changes":[]}}
        }),
    )
    .await
    .unwrap();
    let message = timeout(TIMEOUT, ws.next()).await.unwrap().unwrap().unwrap();
    let response: Value = serde_json::from_str(message.to_text().unwrap()).unwrap();
    assert!(
        response["topic"] == topic
            && response["event"] == "phx_reply"
            && response["payload"]["status"] == "error"
            && response["payload"]["response"]["reason"]
                .as_str()
                .is_some_and(|s| s.contains("Unauthorized"))
    );
    let _ = ws.close(None).await;
}
