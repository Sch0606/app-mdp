//! L’association en ligne relaie les mêmes preuves publiques que les fichiers.
//! L’administrateur valide le défi signé par une vérification TOTP dédiée.
//! Seul le registre signé peut ensuite accorder la clé au candidat.
use super::*;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Step {
    Offrir,
    Chercher,
    Suivre,
    #[serde(skip)]
    Autoriser(mfa::PairingApproval),
    Annuler,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub(in crate::cloud) enum View {
    Suivi,
    Validation {
        demande: String,
        plateforme: String,
        appareils: Vec<mfa::Device>,
    },
}

enum Stage {
    Offer,
    Invitation(Transfer),
    Requested(Head),
    Challenge(Challenge, Verification),
    Validation {
        request: String,
        platform: String,
        challenge: Challenge,
        check: Verification,
        receipt: Receipt,
    },
    Waiting(Hash),
}

pub(in crate::cloud) struct Pairing {
    id: String,
    scope: Scope,
    session: String,
    lock: u64,
    created: u64,
    stage: Stage,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    id: Option<String>,
    etape: String,
    paquet: Option<Value>,
}

pub(super) type Relay<'a> = dyn FnMut(Vec<u8>) -> Result<Secret> + 'a;

fn call(relay: &mut Relay<'_>, op: &str, id: Option<&str>, packet: Value) -> Result<Reply> {
    let request = json!({"p_action":op, "p_id":id, "p_packet":packet});
    let raw = serde_json::to_vec(&request).map_err(|_| Error::Invalid)?;
    if raw.len() > 1024 * 1024 {
        return Err(Error::Size);
    }
    let reply: Reply = serde_json::from_slice(&relay(raw)?).map_err(|_| Error::Invalid)?;
    if reply.etape == "absent" {
        return Err(Error::Expired);
    }
    Ok(reply)
}

fn send(relay: &mut Relay<'_>, op: &str, id: &str, packet: Value) -> Result<()> {
    let reply = call(relay, op, Some(id), packet)?;
    if reply.etape != (if op == "annuler" { "annule" } else { op }) {
        return Err(Error::Invalid);
    }
    Ok(())
}

fn transfer(g: &Gateway<'_>, head: Head, challenge: Option<Challenge>) -> Result<Value> {
    serde_json::to_value(Transfer {
        scope: g.scope,
        head,
        entries: g.journal.borrow().entries.clone(),
        challenge,
    })
    .map_err(|_| Error::Invalid)
}

impl Pairing {
    fn new(
        reply: Reply,
        scope: Scope,
        session: &str,
        lock: u64,
        now: u64,
        stage: Stage,
    ) -> Result<Self> {
        let id = reply.id.ok_or(Error::Invalid)?;
        parse_id(&id)?;
        if reply.etape != "offre" {
            return Err(Error::Invalid);
        }
        Ok(Self {
            id,
            scope,
            session: session.into(),
            lock,
            created: now,
            stage,
        })
    }

    pub(in crate::cloud::devices) fn find(
        relay: &mut Relay<'_>,
        account: Id,
        session: &str,
        lock: u64,
        now: u64,
    ) -> Result<Self> {
        let mut reply = call(relay, "chercher", None, json!({}))?;
        let t: Transfer = serde_json::from_value(reply.paquet.take().ok_or(Error::Invalid)?)
            .map_err(|_| Error::Invalid)?;
        if t.scope.project != parse_id(PROJECT)?
            || t.scope.account != account
            || t.challenge.is_some()
            || t.head.number == 0
        {
            return Err(Error::Denied);
        }
        let journal = Journal {
            entries: t.entries.clone(),
            envelopes: vec![],
        };
        if journal.verify_history(t.scope, t.head, now)?.head != t.head {
            return Err(Error::Stale);
        }
        Self::new(reply, t.scope, session, lock, now, Stage::Invitation(t))
    }

    pub(super) fn vault(&self) -> Id {
        self.scope.vault
    }

    pub(in crate::cloud) fn view(&self, user: &crate::cloud::Identity) -> View {
        match &self.stage {
            Stage::Validation {
                request, platform, ..
            } => View::Validation {
                demande: request.clone(),
                plateforme: platform.clone(),
                appareils: user.devices(),
            },
            _ => View::Suivi,
        }
    }

    fn valid(&self, session: &str, lock: u64, now: u64) -> bool {
        self.lock == lock
            && self.session == session
            && now >= self.created
            && now - self.created < LIFETIME
    }

    pub(in crate::cloud) fn target(
        &self,
        id: &str,
        session: &str,
        lock: u64,
        now: u64,
    ) -> Option<Hash> {
        match &self.stage {
            Stage::Validation { request, check, .. }
                if request == id && self.valid(session, lock, now) =>
            {
                Some(check.fingerprint())
            }
            _ => None,
        }
    }
}

pub(in crate::cloud::devices) enum Outcome {
    Progress,
    Requested,
    Approved,
    Receive,
    Cancelled,
}

// La chaîne relayée ne constitue pas un ancrage de confiance. Restreindre
// le client provisoire au seul témoin public, en mémoire, pendant la demande.
#[derive(Default)]
struct Temporary(RefCell<Option<Secret>>);

impl Backend for Temporary {
    fn read(&self, _: &str) -> std::result::Result<Option<Secret>, ()> {
        Ok(self.0.borrow().clone())
    }
    fn write(&self, _: &str, data: &[u8]) -> std::result::Result<(), ()> {
        self.0.replace(Some(Secret::new(data.to_vec())));
        Ok(())
    }
    fn delete(&self, _: &str) -> std::result::Result<(), ()> {
        Err(())
    }
}

fn provisional<'a>(
    g: &'a Gateway<'_>,
    pins: &'a Temporary,
    t: Transfer,
    base: Head,
    now: u64,
) -> Result<(protocol::Client<'a>, State)> {
    if g.scope != t.scope {
        return Err(Error::Denied);
    }
    let journal = Journal {
        entries: t.entries,
        envelopes: vec![],
    };
    let state = journal.verify_history(g.scope, base, now)?;
    if state.head != t.head {
        return Err(Error::Stale);
    }
    if let Some(pin) = g.client().pin()? {
        journal.verify_history(g.scope, pin, now)?;
    }
    g.journal.replace(journal);
    let client = protocol::Client { pins, ..g.client() };
    client.remember(state.head)?;
    Ok((client, state))
}

pub(in crate::cloud::devices) fn advance(
    slot: &mut Option<Pairing>,
    step: Step,
    g: &mut Gateway<'_>,
    relay: &mut Relay<'_>,
    lock: u64,
    now: u64,
) -> Result<Outcome> {
    if matches!(step, Step::Offrir) {
        let state = g.refresh(now)?;
        state.admin(&g.device.public.id)?;
        let reply = call(relay, "offre", None, transfer(g, state.head, None)?)?;
        *slot = Some(Pairing::new(
            reply,
            g.scope,
            g.session,
            lock,
            now,
            Stage::Offer,
        )?);
        return Ok(Outcome::Progress);
    }
    let mut p = slot.take().ok_or(Error::Expired)?;
    if p.scope != g.scope || !p.valid(g.session, lock, now) {
        return Err(Error::Expired);
    }
    let id = &p.id;
    match step {
        Step::Annuler => {
            if !matches!(p.stage, Stage::Invitation(_)) {
                send(relay, "annuler", id, json!({}))?;
            }
            return Ok(Outcome::Cancelled);
        }
        Step::Chercher => {
            let Stage::Invitation(t) = p.stage else {
                return Err(Error::Denied);
            };
            let pins = Temporary::default();
            let base = t.head;
            let (client, state) = provisional(g, &pins, t, base, now)?;
            bootstrap::check_origin(g, &g.journal.borrow())?;
            let head = if state.status(&g.device.public.id, now) == Status::Pending {
                let profile = state.pending(&g.device.public.id, now)?;
                if profile.identity != g.device.public || profile.role != Role::Member {
                    return Err(Error::Denied);
                }
                state.head
            } else {
                let entry = client.request("Deuxième ordinateur", Role::Member, now)?;
                client.register(entry, now)?
            };
            send(
                relay,
                "demande",
                id,
                json!({"candidat":uuid(g.device.public.id)}),
            )?;
            p.stage = Stage::Requested(head);
        }
        Step::Suivre => {
            let response = match call(relay, "suivre", Some(id), json!({})) {
                Err(Error::Network) => {
                    *slot = Some(p);
                    return Err(Error::Network);
                }
                result => result?,
            };
            let packet = response.paquet.unwrap_or(Value::Null);
            p.stage = match (p.stage, response.etape.as_str()) {
                (stage, "attente") => stage,
                (Stage::Offer, "demande") => {
                    let candidate = parse_id(packet["candidat"].as_str().ok_or(Error::Invalid)?)?;
                    let state = g.refresh(now)?;
                    if state.pending(&candidate, now)?.role != Role::Member {
                        return Err(Error::Denied);
                    }
                    let (challenge, check) = g.client().challenge(candidate, now)?;
                    send(
                        relay,
                        "defi",
                        id,
                        transfer(g, state.head, Some(challenge.clone()))?,
                    )?;
                    Stage::Challenge(challenge, check)
                }
                (Stage::Requested(head), "defi") => {
                    let mut t: Transfer =
                        serde_json::from_value(packet).map_err(|_| Error::Invalid)?;
                    let challenge = t.challenge.take().ok_or(Error::Invalid)?;
                    let pins = Temporary::default();
                    let (client, state) = provisional(g, &pins, t, head, now)?;
                    let (receipt, fingerprint) = client.answer(&challenge, now)?;
                    // La racine a été contrôlée auprès de la passerelle. Mémoriser
                    // la demande pour pouvoir reprendre si l’accord se perd.
                    g.client().remember(state.head)?;
                    send(
                        relay,
                        "preuve",
                        id,
                        serde_json::to_value(receipt).map_err(|_| Error::Invalid)?,
                    )?;
                    p.stage = Stage::Waiting(fingerprint);
                    *slot = Some(p);
                    return Ok(Outcome::Requested);
                }
                (Stage::Challenge(challenge, check), "preuve") => {
                    let receipt: Receipt =
                        serde_json::from_value(packet).map_err(|_| Error::Invalid)?;
                    let state = g.refresh(now)?;
                    let candidate =
                        check.verify_receipt(&receipt, &state, g.device.public.id, now)?;
                    if candidate.role != Role::Member {
                        return Err(Error::Denied);
                    }
                    Stage::Validation {
                        request: uuid(random()?),
                        platform: candidate.platform.clone(),
                        challenge,
                        check,
                        receipt,
                    }
                }
                (Stage::Waiting(fingerprint), "accord") => {
                    // L’accusé seul ne vaut jamais autorisation.
                    let state = g.refresh(now)?;
                    if state.active(&g.device.public.id)?.role != Role::Member
                        || !g.journal.borrow().entries.iter().any(|e| matches!(
                            &e.change.action, Action::Grant(proof)
                                if proof.candidate == g.device.public.id && proof.challenge == fingerprint
                        )) {
                        return Err(Error::Denied);
                    }
                    drop(g.client().current_key(now)?);
                    return Ok(Outcome::Receive);
                }
                _ => return Err(Error::Denied),
            };
        }
        Step::Autoriser(approval) => {
            let Stage::Validation {
                challenge,
                check,
                receipt,
                ..
            } = p.stage
            else {
                return Err(Error::Denied);
            };
            // Une annulation ou un changement du reçu pendant la saisie
            // invalide l’autorisation. Ne jamais reporter l’accord sur un autre défi.
            let current = call(relay, "suivre", Some(id), json!({}))?;
            if current.etape != "preuve"
                || current.paquet
                    != Some(serde_json::to_value(&receipt).map_err(|_| Error::Invalid)?)
            {
                return Err(Error::Expired);
            }
            let state = g.refresh(now)?;
            state.admin(&g.device.public.id)?;
            g.challenge = Some(challenge);
            g.client().approve(
                check,
                receipt,
                approval.into_fingerprint(),
                Role::Member,
                now,
            )?;
            return Ok(Outcome::Approved);
        }
        _ => return Err(Error::Denied),
    }
    *slot = Some(p);
    Ok(Outcome::Progress)
}
