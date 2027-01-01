//! La synchronisation publie aussi l'accès chiffré du prochain ordinateur.
//! Les preuves publiques peuvent toujours passer par le sélecteur natif.
//! Les empreintes et les preuves signées restent dans le processus natif.
mod computers;
mod model;
pub(in crate::cloud::devices) mod pairing;
use super::{
    bootstrap::{original_vault, parse_id, uuid, PROJECT},
    gateway::Gateway,
    protocol::{Challenge, Verification},
    registry::*,
    sync::Queue,
    *,
};
use crate::cloud::{mfa, transport::Error as Http, Endpoint, Tokens, Transport};
#[cfg(test)]
pub(in crate::cloud::devices) use computers::list as list_computers;
pub(crate) use computers::Computer;
pub(in crate::cloud) use computers::Decision;
use data_encoding::HEXLOWER;
pub(in crate::cloud) use pairing::{Pairing, Step};
use std::{
    cell::RefCell,
    io::{Read, Write},
    time::UNIX_EPOCH,
};
use tauri::{Emitter, Manager};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Operation {
    Sauvegardes,
    RestaurerPoint(sync::Point),
    Actualiser,
    CodeEmail,
    Connecter,
    #[cfg(target_os = "macos")]
    ConnecterAvecTrousseau,
    Activer,
    PublierCoffre,
    Suspendre,
    Reactiver,
    Association(Step),
    ValiderAssociation(mfa::PairingCode),
    Reprendre,
    #[serde(skip)]
    Automatique {
        session: String,
        cible: Option<u64>,
    },
    #[serde(skip)]
    Reabonner(String),
    // Demandé par le portail du compte seulement.
    #[serde(skip)]
    Recenser,
    #[serde(skip)]
    Administrer(String, Decision),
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
    #[serde(skip_serializing_if = "Option::is_none")]
    points: Option<Vec<sync::Point>>,
    pub(in crate::cloud) etat: &'static str,
    #[serde(skip)]
    pub(in crate::cloud) ordinateurs: Vec<Computer>,
    #[serde(skip)]
    pub(in crate::cloud) revision: Option<u64>,
    derniere: u64,
    pub(in crate::cloud) actif: bool,
    attente: bool,
    disponible: bool,
    suspendu: bool,
    pub(in crate::cloud::devices) origine: bool,
    liaison: Option<pairing::View>,
    admin: bool,
    pub(in crate::cloud) validation_requise: bool,
    demandes: Vec<(String, String)>,
    verification: bool,
}

pub(crate) fn enabled() -> bool {
    !cfg!(debug_assertions) || std::env::var("CLAVE_SYNC_TEST").as_deref() == Ok("synthetique")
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

// Le document doit avoir été publié avant la réservation. Une panne du
// relais ne remet pas en cause l'accusé durable de la synchronisation.
pub(in crate::cloud::devices) fn synchronize(
    g: &mut Gateway<'_>,
    relay: &mut pairing::Relay<'_>,
    state: &registry::State,
    local: &crate::AppState,
    lock: u64,
    queue: Queue,
    first: Option<sync::InitialPull>,
    notify: impl Fn(&str),
    report: &mut Report,
) -> Result<()> {
    let previous = queue.revision;
    let result = sync::run(g, state, local, lock, queue, first, notify);
    if matches!(result, Err(Error::Pending)) {
        report.revision = Some(previous);
    }
    let (last, revision) = result?;
    report.derniere = last;
    report.revision = Some(revision);
    report.etat = "termine";
    report.attente = false;
    if state.admin(&g.device.public.id).is_ok() {
        let now = UNIX_EPOCH.elapsed().map_err(|_| Error::Invalid)?.as_secs();
        report.etat = match pairing::ensure_enrollment(g, relay, local, lock, now) {
            Ok(()) => "termine",
            Err(Error::Expired) => "ouverture_requise",
            Err(_) => "association_indisponible",
        };
    }
    Ok(())
}

fn run(
    task: Task,
    tokens: &Tokens,
    session: &str,
    http: &mut impl Transport,
    pending: &mut Option<Pending>,
    pairing: &mut Option<Pairing>,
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
    let (operation, allow_login) = match operation {
        #[cfg(target_os = "macos")]
        ConnecterAvecTrousseau if report.disponible => (Connecter, true),
        #[cfg(target_os = "macos")]
        ConnecterAvecTrousseau => return Err(Error::Denied),
        other => (other, false),
    };
    let (installation, pins) = Device::open(&dir, &Native, open, allow_login)?;
    let account = parse_id(&tokens.user.id)?;
    let project = parse_id(PROJECT)?;
    let (mut device, linked) = match pairing::load(&installation.public, pins)? {
        Some((device, scope)) if scope.account == account && scope.project == project => {
            (device, Some(scope.vault))
        }
        Some(_) => return Err(Error::Denied),
        None => (installation, None),
    };
    let slot = format!(
        "device.join.v1.{}",
        HEXLOWER.encode(&digest("join", &(project, account, &device.public))?)
    );
    let original = original_vault(account, &device, pins)?;
    report.origine = original.is_some();
    let mut joined = pins
        .read(&slot)
        .map_err(|_| Error::Keychain)?
        .map(|r| Id::try_from(r.as_slice()).map_err(|_| Error::Storage))
        .transpose()?
        .or(linked);
    if linked.is_some() && (joined != linked || matches!(operation, Demander | Repondre)) {
        return Err(Error::Denied);
    }
    let transfer: Option<Transfer> = if matches!(operation, Demander | Repondre) {
        Some(read_file()?)
    } else {
        None
    };
    let http = RefCell::new(http);
    let request = |endpoint, raw: Vec<u8>| {
        if !open() {
            return Err(Error::Denied);
        }
        http.borrow_mut()
            .request(endpoint, raw, Some(&tokens.access_token))
            .map_err(|e| match e {
                Http::Conflict => Error::Conflict,
                Http::Unavailable | Http::Offline | Http::Limited => Error::Network,
                Http::GatewayExpired => Error::Expired,
                Http::GatewayUncertain => Error::Uncertain,
                Http::GatewayDenied => Error::Signature,
                Http::GatewayUnsupported => Error::ServerUpdate,
                Http::Revoked | Http::InsufficientAssurance => Error::Session,
                _ => Error::Invalid,
            })
    };
    let mut send = |raw| request(Endpoint::Gateway, raw);
    let mut relay = |raw| request(Endpoint::Pairing, raw);
    let now = || {
        UNIX_EPOCH
            .elapsed()
            .map(|d| d.as_secs())
            .map_err(|_| Error::Invalid)
    };
    if matches!(operation, Association(_) | Connecter) && !report.disponible {
        return Err(Error::Denied);
    }
    let connecting = matches!(operation, Connecter);
    if matches!(operation, Association(Step::Annuler)) {
        *pairing = None;
        local
            .active_session(lock)
            .map_err(|_| Error::Denied)?
            .finish_enrollment(None);
        report.etat = "annule";
        return Ok(());
    }
    let candidate = device.public.id;
    let previous = joined;
    let find = |report: &mut Report,
                pairing: &mut Option<Pairing>,
                relay: &mut pairing::Relay<'_>|
     -> Result<()> {
        *pairing = None;
        match Pairing::find(relay, account, candidate, session, lock, now()?) {
            Ok(link) if previous.is_none_or(|v| link.scope.vault == v) => {
                report.etat = "association";
                report.liaison = Some(link.view(&tokens.user));
                *pairing = Some(link);
            }
            Ok(_) => return Err(Error::Denied),
            Err(Error::Expired) => report.etat = "indisponible",
            Err(e) => return Err(e),
        }
        Ok(())
    };
    if connecting && original.is_none() && joined.is_none() {
        return find(report, pairing, &mut relay);
    }
    let operation = if let Association(step @ (Step::Autoriser(_) | Step::Ouvrir(_))) = operation {
        let mut link = pairing.take().ok_or(Error::Expired)?;
        if original.is_some()
            || linked.is_some()
            || link.scope.account != account
            || joined.is_some_and(|id| id != link.scope.vault)
            || Queue::read(&device.public, pins)?.is_some()
        {
            return Err(Error::Denied);
        }
        let manual = matches!(step, Step::Ouvrir(_));
        let Some(member) = link.receive(
            step,
            &mut relay,
            &device,
            pins,
            session,
            &local,
            lock,
            now()?,
            &mut send,
        )?
        else {
            report.liaison = Some(link.view(&tokens.user));
            report.etat = if manual {
                "mot_de_passe_incorrect"
            } else {
                "association"
            };
            *pairing = Some(link);
            return Ok(());
        };
        joined = Some(link.scope.vault);
        device = member;
        Activer
    } else {
        operation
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
    let mut g = Gateway {
        device: &device,
        scope,
        pins,
        session,
        send: RefCell::new(&mut send),
        journal: RefCell::new(Journal::default()),
        challenge: None,
    };
    report.verification = pending
        .as_ref()
        .is_some_and(|p| p.scope == scope && p.session == session && p.lock == lock);
    if !report.verification {
        *pending = None
    }
    let mut queue = Queue::load(&g)?;
    let live = app.try_state::<crate::cloud::Control>();
    let remember_registry = |gateway: &Gateway<'_>| {
        if let Some(control) = &live {
            control.replace_registry(lock, session, tokens, Some(CachedRegistry::take(gateway)));
        }
    };
    if let Some(q) = &queue {
        report.derniere = q.last;
        report.suspendu = q.paused;
        report.actif = report.disponible && !q.paused;
        report.attente = report.actif && q.dirty(&local, lock)?;
    }
    let operation = if matches!(operation, Connecter) {
        match queue.as_ref() {
            Some(q) if q.paused => {
                report.etat = "suspendu";
                return Ok(());
            }
            Some(_) => Reprendre,
            None if report.origine => PublierCoffre,
            None => Activer,
        }
    } else {
        operation
    };
    if matches!(operation, Suspendre) {
        if !open() {
            return Err(Error::Denied);
        }
        queue.as_mut().ok_or(Error::Denied)?.pause(&g, true)?;
        report.suspendu = true;
        report.actif = false;
        report.etat = "suspendu";
        return Ok(());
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
    if matches!(operation, Activer | PublierCoffre | Reactiver) && !report.disponible {
        return Err(Error::Denied);
    }
    if (matches!(operation, PublierCoffre) && !report.origine)
        || (matches!(operation, Activer) && report.origine && !cfg!(debug_assertions))
    {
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
            pins.write(&slot, &vault).map_err(|_| Error::Keychain)?;
            if pins
                .read(&slot)
                .map_err(|_| Error::Keychain)?
                .as_deref()
                .map(Vec::as_slice)
                != Some(&vault)
            {
                return Err(Error::Keychain);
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
    let cached = if matches!(operation, Automatique { .. }) {
        live.as_ref()
            .and_then(|control| control.replace_registry(lock, session, tokens, None))
    } else {
        None
    };
    let refreshed = sync::prepare(&g, &local, lock, queue.as_ref(), cached, now()?);
    // Reprendre une demande interrompue sur une ancienne version.
    if connecting
        && joined.is_some()
        && linked.is_none()
        && original.is_none()
        && queue.is_none()
        && matches!(refreshed, Err(Error::Signature))
    {
        return find(report, pairing, &mut relay);
    }
    let (state, first) = refreshed.map_err(|e| match e {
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
        Sauvegardes | RestaurerPoint(_) => {
            let q = queue.filter(|q| !q.paused).ok_or(Error::Denied)?;
            if let RestaurerPoint(chosen) = operation {
                if sync::restore(&g, &state, &q, &local, lock, chosen)? {
                    let _ = app.emit_to("main", "vault-changed", "cloud");
                    report.etat = "restaure_local";
                    report.attente = true;
                    if let Ok((last, revision)) = sync::run(&g, &state, &local, lock, q, None, |event| {
                        if event == "actualise" {
                            let _ = app.emit_to("main", "vault-changed", "cloud");
                        }
                    }) {
                        report.revision = Some(revision);
                        report.derniere = last;
                        report.attente = false;
                        report.etat = "restaure";
                    }
                } else {
                    report.etat = "identique";
                }
            } else {
                report.points = Some(sync::points(&g, &state, &q)?);
                report.etat = "sauvegardes";
            }
        }
        Actualiser | Reabonner(_) => {
            drop(g.client().current_key(now()?)?);
            if report.actif {
                remember_registry(&g);
            }
        }
        Recenser | Administrer(..) => {
            // Lire la place réservée après le registre : une place créée entre
            // les deux lectures n’y figure pas encore.
            let reserved = pairing::reserved(&mut relay)?;
            if let Administrer(target, decision) = operation {
                computers::apply(&g, &state, &mut relay, reserved, now()?, &target, decision)?;
                *pending = None;
                report.etat = "modifie";
            } else {
                let at = now()?;
                report.ordinateurs = match computers::visible(&g, &state, reserved, at) {
                    Ok(list) => list,
                    // Le registre a déjà été vérifié. Une passerelle sans activité
                    // ne reçoit aucune action et le portail ne reçoit aucune cible.
                    Err(Error::ServerUpdate) => {
                        report.etat = "serveur_ancien";
                        computers::list(&state, device.public.id, reserved, at)
                    }
                    Err(error) => return Err(error),
                };
            }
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
        Activer | PublierCoffre | Reactiver | Reprendre | Automatique { .. } => {
            if matches!(operation, Reactiver) {
                let q = queue.as_mut().filter(|q| q.paused).ok_or(Error::Denied)?;
                q.pause(&g, false)?;
                report.actif = true;
                report.suspendu = false;
            } else if matches!(operation, Activer | PublierCoffre) {
                queue = Some(if matches!(operation, PublierCoffre) {
                    Queue::publish_local(&g, &state, &local, lock)?
                } else {
                    Queue::activate(&g, &state, &local, lock)?
                });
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
            synchronize(
                &mut g, &mut relay, &state, &local, lock, queue, first, notify, report,
            )?;
            if report.etat == "termine" {
                // Chaque poste décrit uniquement sa propre place après une synchronisation
                // réussie. Un échec de cette mise à jour facultative ne l'annule pas.
                if !matches!(operation, Automatique { .. }) && open() {
                    if let Some(name) = computers::model_label(&state, device.public.id) {
                        if now().and_then(|at| g.client().rename(&name, at)).is_err() {
                            // Ne pas mettre en cache une tête de registre incertaine.
                            return Ok(());
                        }
                    }
                }
                remember_registry(&g);
            }
        }
        #[cfg(target_os = "macos")]
        ConnecterAvecTrousseau => return Err(Error::Denied),
        CodeEmail | Demander | Repondre | Suspendre | Association(_) | ValiderAssociation(_) | Connecter => {
            return Err(Error::Denied)
        }
    }
    Ok(())
}

pub(in crate::cloud) fn execute(
    task: Task,
    tokens: &Tokens,
    session: &str,
    http: &mut impl Transport,
    pending: &mut Option<Pending>,
    pairing: &mut Option<Pairing>,
) -> Report {
    let mut r = Report {
        etat: "inactif",
        disponible: enabled(),
        ..Report::default()
    };
    if let Err(e) = run(task, tokens, session, http, pending, pairing, &mut r) {
        r.etat = match e {
            Error::Network => "hors_ligne",
            Error::ServerUpdate => "serveur_ancien",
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
            Error::LoginKeychainRequired => "trousseau_mac",
            Error::Keychain => "trousseau",
            Error::LostIdentity => "identite",
            Error::Storage => "stockage",
            Error::Cancelled => "annule",
            _ => "erreur",
        };
        r.verification = pending.is_some();
    }
    r
}
