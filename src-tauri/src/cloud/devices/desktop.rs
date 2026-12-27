//! Adaptation du protocole au bureau. Les fichiers publics passent directement
//! d’un ordinateur à l’autre par le sélecteur natif, jamais par la WebView.
use super::{
    bootstrap::{original_vault, parse_id, uuid, PROJECT},
    gateway::Gateway,
    protocol::{Challenge, Verification},
    registry::*,
    sync::Queue,
    *,
};
use crate::cloud::{transport::Error as Http, Endpoint, Tokens, Transport};
use data_encoding::HEXLOWER;
use std::{
    cell::RefCell,
    io::{Read, Write},
    time::UNIX_EPOCH,
};
use tauri::{Emitter, Manager};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Operation {
    Actualiser,
    Activer,
    Reprendre,
    #[serde(skip)]
    Automatique {
        session: String,
        cible: Option<u64>,
    },
    #[serde(skip)]
    Reabonner(String),
    Inviter,
    Demander,
    Repondre,
    Verifier(String),
    Refuser(String),
    Accepter,
}

pub(crate) struct Task {
    pub app: tauri::AppHandle,
    pub operation: Operation,
    pub lock: u64,
}

pub(in crate::cloud) struct Pending {
    check: Verification,
    challenge: Challenge,
    scope: Scope,
    session: String,
    lock: u64,
}

#[derive(Clone, Default, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Report {
    pub(in crate::cloud) etat: &'static str,
    #[serde(skip)]
    pub(in crate::cloud) revision: Option<u64>,
    derniere: u64,
    pub(in crate::cloud) actif: bool,
    attente: bool,
    essai: bool,
    admin: bool,
    demandes: Vec<(String, String)>,
    verification: bool,
}

pub(crate) fn enabled() -> bool {
    cfg!(debug_assertions) && std::env::var("CLAVE_SYNC_TEST").as_deref() == Ok("synthetique")
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Transfer {
    scope: Scope,
    head: Head,
    entries: Vec<Entry>,
    challenge: Option<Challenge>,
}

fn read_file<T: serde::de::DeserializeOwned>() -> Result<T> {
    let path = rfd::FileDialog::new()
        .add_filter("Vérification Clave", &["clv-device"])
        .pick_file()
        .ok_or(Error::Cancelled)?;
    if path.extension().and_then(|e| e.to_str()) != Some("clv-device")
        || !std::fs::symlink_metadata(&path)?.is_file()
    {
        return Err(Error::Invalid);
    }
    let mut raw = Vec::new();
    std::fs::File::open(path)?
        .take(8 * 1024 * 1024 + 1)
        .read_to_end(&mut raw)?;
    if raw.len() > 8 * 1024 * 1024 {
        return Err(Error::Size);
    }
    serde_json::from_slice(&raw).map_err(|_| Error::Invalid)
}

fn export(name: &str, value: &impl Serialize) -> Result<()> {
    let path = rfd::FileDialog::new()
        .set_file_name(format!("{name}.clv-device"))
        .add_filter("Vérification Clave", &["clv-device"])
        .save_file()
        .ok_or(Error::Cancelled)?;
    if path.extension().and_then(|e| e.to_str()) != Some("clv-device") {
        return Err(Error::Invalid);
    }
    let raw = serde_json::to_vec(value).map_err(|_| Error::Invalid)?;
    let mut f = std::fs::File::create_new(path)?;
    f.write_all(&raw)?;
    f.sync_all()?;
    Ok(())
}

fn accepted(g: &Gateway<'_>, transfer: Transfer, now: u64) -> Result<()> {
    if transfer.scope != g.scope || transfer.head.number == 0 {
        return Err(Error::Denied);
    }
    let journal = Journal {
        entries: transfer.entries,
        envelopes: vec![],
    };
    let client = g.client();
    let state = journal.verify_history(g.scope, client.pin()?.unwrap_or(transfer.head), now)?;
    if state.head != transfer.head {
        return Err(Error::Stale);
    }
    client.remember(state.head)?;
    g.journal.replace(journal);
    Ok(())
}

fn run(
    task: Task,
    tokens: &Tokens,
    session: &str,
    http: &mut impl Transport,
    pending: &mut Option<Pending>,
    report: &mut Report,
) -> Result<()> {
    use Operation::*;
    let Task {
        app,
        operation,
        lock,
    } = task;
    let local = app.state::<crate::AppState>();
    let open = || local.active_session(lock).is_ok();
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| Error::Storage)?;
    let device = Device::load(&dir, &Native, open)?;
    let account = parse_id(&tokens.user.id)?;
    let project = parse_id(PROJECT)?;
    let slot = format!(
        "device.join.v1.{}",
        HEXLOWER.encode(&digest("join", &(project, account, &device.public))?)
    );
    let original = original_vault(account, &device, &Native)?;
    let joined = Native
        .read(&slot)
        .map_err(|_| Error::Storage)?
        .map(|r| Id::try_from(r.as_slice()).map_err(|_| Error::Storage))
        .transpose()?;
    let transfer: Option<Transfer> = if matches!(operation, Demander | Repondre) {
        Some(read_file()?)
    } else {
        None
    };
    let Some(vault) = original
        .or(joined)
        .or_else(|| transfer.as_ref().map(|t| t.scope.vault))
    else {
        report.etat = "inconnu";
        return Ok(());
    };
    let scope = Scope {
        project,
        account,
        vault,
    };
    let mut send = |raw: Vec<u8>| {
        if !open() {
            return Err(Error::Denied);
        }
        http.request(Endpoint::Gateway, raw, Some(&tokens.access_token))
            .map_err(|e| match e {
                Http::Conflict => Error::Conflict,
                Http::Unavailable | Http::Offline | Http::Limited => Error::Network,
                Http::GatewayExpired => Error::Expired,
                Http::GatewayUncertain => Error::Uncertain,
                Http::GatewayDenied => Error::Signature,
                Http::Revoked | Http::InsufficientAssurance => Error::Session,
                _ => Error::Invalid,
            })
    };
    let mut g = Gateway {
        device: &device,
        scope,
        pins: &Native,
        session,
        send: RefCell::new(&mut send),
        journal: RefCell::new(Journal::default()),
        challenge: None,
    };
    let now = || {
        UNIX_EPOCH
            .elapsed()
            .map(|d| d.as_secs())
            .map_err(|_| Error::Invalid)
    };
    report.verification = pending
        .as_ref()
        .is_some_and(|p| p.scope == scope && p.session == session && p.lock == lock);
    if !report.verification {
        *pending = None
    }
    let mut queue = Queue::load(&g)?;
    if let Some(q) = &queue {
        report.derniere = q.last;
        report.actif = report.essai;
        report.attente = report.actif && q.dirty(&local, lock)?;
    }
    if matches!(operation, Reprendre | Automatique { .. } | Reabonner(_)) && !report.actif {
        return Ok(());
    }
    if let Automatique {
        session: expected, ..
    }
    | Reabonner(expected) = &operation
    {
        if expected != session {
            return Err(Error::Session);
        }
    }
    if let Automatique { cible, .. } = &operation {
        // Une reprise manuelle ou une publication a pu finir pendant
        // l’attente dans la file Auth. Ne pas télécharger son propre écho.
        if let (Some(n), Some(q)) = (cible, &queue) {
            if *n <= q.revision && !report.attente {
                report.etat = "ignore";
                return Ok(());
            }
        }
    }
    if matches!(operation, Activer) && !report.essai {
        return Err(Error::Denied);
    }
    if let Some(mut t) = transfer {
        if original.is_some() || !open() {
            return Err(Error::Denied);
        }
        let challenge = t.challenge.take();
        if matches!(operation, Repondre) != challenge.is_some() {
            return Err(Error::Invalid);
        }
        accepted(&g, t, now()?)?;
        if let Some(challenge) = challenge {
            let answer = g.client().answer(&challenge, now()?)?;
            export("reponse", &answer)?;
            report.etat = "reponse";
        } else {
            Native.write(&slot, &vault).map_err(|_| Error::Storage)?;
            if Native
                .read(&slot)
                .map_err(|_| Error::Storage)?
                .as_deref()
                .map(Vec::as_slice)
                != Some(&vault)
            {
                return Err(Error::Storage);
            }
            let at = now()?;
            let entry = g
                .client()
                .request("Deuxième ordinateur", Role::Member, at)?;
            g.client().register(entry, at)?;
            report.etat = "demande";
        }
        return Ok(());
    }
    let state = g.refresh(now()?).map_err(|e| match e {
        Error::Signature if queue.is_some() || original.is_some() => Error::Revoked,
        Error::Signature => Error::Pending,
        _ => e,
    })?;
    if !open() {
        return Err(Error::Denied);
    }
    report.admin = state.active(&device.public.id)?.role == Role::Admin;
    report.etat = "autorise";
    if report.admin {
        for (id, m) in &state.members {
            if state.status(id, now()?) == Status::Pending && m.profile.role == Role::Member {
                report.demandes.push((
                    uuid(*id),
                    format!("{} · {}", m.profile.name, m.profile.platform),
                ));
            }
        }
    }
    match operation {
        Actualiser | Reabonner(_) => {
            drop(g.client().current_key(now()?)?);
        }
        Inviter | Verifier(_) => {
            state.admin(&device.public.id)?;
            let challenge = if let Verifier(id) = operation {
                let id = parse_id(&id)?;
                if state.pending(&id, now()?)?.role != Role::Member {
                    return Err(Error::Denied);
                }
                let (challenge, check) = g.client().challenge(id, now()?)?;
                *pending = Some(Pending {
                    check,
                    challenge: challenge.clone(),
                    scope,
                    session: session.into(),
                    lock,
                });
                Some(challenge)
            } else {
                None
            };
            let name = if challenge.is_some() {
                "verification"
            } else {
                "invitation"
            };
            export(
                name,
                &Transfer {
                    scope,
                    head: state.head,
                    entries: g.journal.borrow().entries.clone(),
                    challenge,
                },
            )?;
            report.etat = if name == "invitation" {
                "invitation"
            } else {
                "verification"
            };
            report.verification = pending.is_some();
        }
        Refuser(id) => {
            g.client().refuse(parse_id(&id)?, now()?)?;
            report.demandes.retain(|(candidate, _)| candidate != &id);
            *pending = None;
            report.verification = false;
            report.etat = "refus";
        }
        Accepter => {
            let (proof, compared): (Receipt, Hash) = read_file()?;
            if !open() {
                return Err(Error::Denied);
            }
            let p = pending.take().ok_or(Error::Expired)?;
            let id = uuid(proof.candidate);
            g.challenge = Some(p.challenge);
            g.client()
                .approve(p.check, proof, compared, Role::Member, now()?)?;
            report.demandes.retain(|(candidate, _)| candidate != &id);
            report.verification = false;
            report.etat = "accepte";
        }
        Activer | Reprendre | Automatique { .. } => {
            if matches!(operation, Activer) {
                queue = Some(Queue::activate(&g, &state, &local, lock)?);
                report.actif = true;
                report.attente = true;
            }
            let notify = |event: &str| {
                if event == "actualise" {
                    let _ = app.emit_to("main", "vault-changed", "cloud");
                } else {
                    let _ = app.emit_to("main", "etat-cloud", event);
                }
            };
            let queue = queue.ok_or(Error::Denied)?;
            let previous = queue.revision;
            let result = sync::run(&g, &state, &local, lock, queue, notify);
            // Un membre autorisé peut attendre la toute première publication.
            if matches!(result, Err(Error::Pending)) {
                report.revision = Some(previous);
            }
            let (last, revision) = result?;
            report.derniere = last;
            report.revision = Some(revision);
            report.etat = "termine";
            report.attente = false;
        }
        Demander | Repondre => return Err(Error::Denied),
    }
    Ok(())
}

pub(in crate::cloud) fn execute(
    task: Task,
    tokens: &Tokens,
    session: &str,
    http: &mut impl Transport,
    pending: &mut Option<Pending>,
) -> Report {
    let mut r = Report {
        etat: "inactif",
        essai: enabled(),
        ..Report::default()
    };
    if let Err(e) = run(task, tokens, session, http, pending, &mut r) {
        r.etat = match e {
            Error::Network => "hors_ligne",
            Error::Session => "session",
            Error::Revoked => "acces",
            Error::Signature => "preuve",
            Error::Expired => "expire",
            Error::Corrupt => "corrompu",
            Error::Format => "incompatible",
            Error::Pending | Error::Conflict => "attente",
            Error::Size => "taille",
            Error::Stale => "ancienne",
            Error::Uncertain => "incertain",
            Error::Storage | Error::LostIdentity => "stockage",
            Error::Cancelled => "annule",
            _ => "erreur",
        };
        r.verification = pending.is_some();
    }
    r
}
