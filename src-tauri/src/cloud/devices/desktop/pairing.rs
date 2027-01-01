//! La synchronisation du poste d’origine publie automatiquement une identité
//! distincte. Seul le nouvel ordinateur demande un code pour la récupérer.
//! Le registre signé reste obligatoire pour lire le coffre ou y écrire.
use super::*;
use aes_gcm::{aead::AeadInPlace, Aes256Gcm, KeyInit, Nonce};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use zeroize::{Zeroize, Zeroizing};

#[derive(Deserialize)]
#[serde(transparent)]
pub(crate) struct Password(String);

impl Drop for Password {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Step {
    Ouvrir(Password),
    #[serde(skip)]
    Autoriser(mfa::PairingApproval),
    Annuler,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub(in crate::cloud) enum View {
    Validation {
        demande: String,
        appareils: Vec<mfa::Device>,
    },
    MotDePasse,
}

// Le nom est signé avant de connaître l'ordinateur qui prendra la place.
pub(super) const RESERVED: &str = "Ordinateur associé";

struct Enrollment {
    id: Id,
    withdrawn: bool,
    claimed: bool,
}

type UnlockKey = Zeroizing<[u8; 32]>;

fn derive(account: Id, password: &str) -> Result<UnlockKey> {
    crate::store::PasswordStore::derive_enrollment_key(&uuid(account), password)
        .map_err(|_| Error::Storage)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Packet {
    identity: Identity,
    head: Head,
    nonce: [u8; 12],
    ciphertext: String,
}

impl Packet {
    fn aad(&self, scope: Scope) -> Result<Hash> {
        digest(
            "enrollment-v1",
            &(scope, &self.identity, self.head, self.nonce),
        )
    }

    fn seal(
        scope: Scope,
        identity: Identity,
        head: Head,
        key: &UnlockKey,
        bytes: &Secret,
    ) -> Result<Self> {
        let mut packet = Self {
            identity,
            head,
            nonce: random()?,
            ciphertext: String::new(),
        };
        let mut data = Secret::new(Vec::with_capacity(bytes.len() + 16));
        data.extend_from_slice(bytes);
        Aes256Gcm::new((&**key).into())
            .encrypt_in_place(
                Nonce::from_slice(&packet.nonce),
                &packet.aad(scope)?,
                &mut *data,
            )
            .map_err(|_| Error::Invalid)?;
        packet.ciphertext = STANDARD.encode(&*data);
        Ok(packet)
    }

    fn open(&self, scope: Scope, key: &UnlockKey) -> Result<Option<Secret>> {
        if self.ciphertext.len() > 4096 || self.head.number == 0 {
            return Err(Error::Invalid);
        }
        let mut bytes = Secret::new(
            STANDARD
                .decode(&self.ciphertext)
                .map_err(|_| Error::Invalid)?,
        );
        if Aes256Gcm::new((&**key).into())
            .decrypt_in_place(
                Nonce::from_slice(&self.nonce),
                &self.aad(scope)?,
                &mut *bytes,
            )
            .is_err()
        {
            return Ok(None);
        }
        Ok(Some(bytes))
    }
}

pub(in crate::cloud) struct Pairing {
    id: String,
    pub(super) scope: Scope,
    member: Id,
    installation: Id,
    session: String,
    lock: u64,
    created: u64,
    packet: Option<Packet>,
}

pub(super) type Relay<'a> = dyn FnMut(Vec<u8>) -> Result<Secret> + 'a;

fn call(relay: &mut Relay<'_>, action: &str, id: Option<&str>, packet: Value) -> Result<Value> {
    let request = json!({"p_action":action, "p_id":id, "p_packet":packet});
    let raw = serde_json::to_vec(&request).map_err(|_| Error::Invalid)?;
    if raw.len() > 32768 {
        return Err(Error::Size);
    }
    serde_json::from_slice(&relay(raw)?).map_err(|_| Error::Invalid)
}

fn status(relay: &mut Relay<'_>) -> Result<Option<Enrollment>> {
    let reply = call(relay, "statut", None, json!({}))?;
    if reply["etape"] == "absent" {
        return Ok(None);
    }
    if reply["etape"] == "attente" {
        return Err(Error::Pending);
    }
    if reply["etape"] != "prepare" {
        return Err(Error::Invalid);
    }
    let id = reply["id"].as_str().ok_or(Error::Invalid)?;
    Ok(Some(Enrollment {
        id: parse_id(id)?,
        withdrawn: reply["retire"].as_bool().ok_or(Error::Invalid)?,
        claimed: reply["utilise"].as_bool().ok_or(Error::Invalid)?,
    }))
}

// La place publiée d'avance reste au registre sans correspondre à un ordinateur.
pub(super) fn reserved(relay: &mut Relay<'_>) -> Result<Option<Id>> {
    match status(relay) {
        Ok(item) => Ok(item.filter(|item| !item.claimed).map(|item| item.id)),
        Err(Error::Pending) => Ok(None),
        Err(e) => Err(e),
    }
}

// Un administrateur a pu préparer une identité à usage unique. Retirer cette
// place avant son départ seulement si le registre confirme qu’il l’a créée
// et si le relais confirme, sous verrou, qu’elle n’a pas encore été prise.
pub(super) fn withdraw_before_revocation(
    g: &Gateway<'_>, state: &State, relay: &mut Relay<'_>, slot: Id, issuer: Id, now: u64,
) -> Result<()> {
    let granted = g.journal.borrow().entries.iter().any(|entry| {
        entry.change.actor == issuer
            && matches!(&entry.change.action, Action::Grant(proof) if proof.candidate == slot)
    });
    if !granted {
        return Ok(());
    }
    let profile = state.active(&slot)?;
    if profile.role != Role::Member || profile.name != RESERVED || slot == g.device.public.id {
        return Err(Error::Conflict);
    }
    withdraw(relay, slot)?;
    g.client().revoke(slot, now)?;
    Ok(())
}

fn withdraw(relay: &mut Relay<'_>, target: Id) -> Result<()> {
    if call(relay, "retirer", Some(&uuid(target)), json!({}))?["etape"] != "retire" {
        return Err(Error::Conflict);
    }
    Ok(())
}

// Le candidat provisoire n'a besoin que d'un témoin public, en mémoire.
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

fn publish(
    g: &mut Gateway<'_>,
    relay: &mut Relay<'_>,
    key: &UnlockKey,
    version: &str,
    now: u64,
) -> Result<()> {
    let state = g.refresh(now)?;
    state.admin(&g.device.public.id)?;
    let (public, bytes) = Keys::generate()?;
    let candidate = Device {
        keys: Keys::restore(&public, &bytes)?,
        public,
    };
    let id = candidate.public.id;
    let pins = Temporary::default();
    let mut transport = |raw| (g.send.borrow_mut())(raw);
    let guest = Gateway {
        device: &candidate,
        pins: &pins,
        scope: g.scope,
        session: g.session,
        send: RefCell::new(&mut transport),
        journal: RefCell::new(g.journal.borrow().clone()),
        challenge: None,
    };
    let client = guest.client();
    client.remember(state.head)?;
    let entry = client.request(RESERVED, Role::Member, now)?;
    let head = client.register(entry, now)?;
    let packet = Packet::seal(g.scope, candidate.public.clone(), head, key, &bytes)?;
    // L'identifiant à renouveler lors d'un changement de maître vient du
    // trousseau de l'administrateur, jamais du relais seul.
    let slot = enrollment_slot(g)?;
    let marker = serde_json::to_vec(&(id, version)).map_err(|_| Error::Storage)?;
    g.pins.write(&slot, &marker).map_err(|_| Error::Keychain)?;
    if g.pins.read(&slot).map_err(|_| Error::Keychain)?.as_deref() != Some(&marker) {
        return Err(Error::Keychain);
    }
    let reply = call(
        relay,
        "preparer",
        Some(&uuid(id)),
        serde_json::to_value(packet).map_err(|_| Error::Invalid)?,
    )?;
    if reply["etape"] != "prepare" {
        return Err(Error::Conflict);
    }
    // Ne jamais approuver une demande externe, même de nom ou rôle identique.
    let pending = g.refresh(now)?;
    if pending.head != head || pending.pending(&id, now)?.identity != candidate.public {
        return Err(Error::Denied);
    }
    let (challenge, check) = g.client().challenge(id, now)?;
    let (proof, fingerprint) = client.answer(&challenge, now)?;
    g.challenge = Some(challenge);
    let result = g
        .client()
        .approve(check, proof, fingerprint, Role::Member, now);
    g.challenge = None;
    result?;
    if status(relay)?.is_none_or(|item| item.id != id || item.withdrawn) {
        return Err(Error::Stale);
    }
    Ok(())
}

fn enrollment_slot(g: &Gateway<'_>) -> Result<String> {
    let hash = digest("enrollment-slot", &(g.scope, g.device.public.id))?;
    Ok(format!("device.enrollment.v1.{}", HEXLOWER.encode(&hash)))
}

// Une seule place à usage unique. Après une reprise, le témoin local permet
// de conserver l'accès existant sans créer un autre membre à chaque ouverture.
pub(super) fn ensure_enrollment(
    g: &mut Gateway<'_>,
    relay: &mut Relay<'_>,
    local: &crate::AppState,
    lock: u64,
    now: u64,
) -> Result<()> {
    let owner = uuid(g.scope.account);
    let (version, key) = {
        let store = local.active_session(lock).map_err(|_| Error::Denied)?;
        if store.enrollment_checked.as_ref() == Some(&owner) {
            return Ok(());
        }
        let version = store.enrollment_version().map_err(|_| Error::Storage)?;
        (version, store.enrollment_key(&owner))
    };
    let slot = enrollment_slot(g)?;
    let marker = g.pins.read(&slot).map_err(|_| Error::Keychain)?;
    let previous: Option<(Id, String)> = marker
        .as_ref()
        .map(|raw| serde_json::from_slice(raw).map_err(|_| Error::Storage))
        .transpose()?;
    if let Some(item) = status(relay)? {
        // Une autre machine administratrice peut avoir réservé cette place.
        // Seul le poste qui possède le témoin local peut la renouveler.
        let Some((target, old_version)) = previous.filter(|(target, _)| *target == item.id) else {
            return if item.withdrawn { Err(Error::Pending) } else { Ok(()) };
        };
        let state = g.client().observe(now)?.1;
        if state.active(&target)?.role != Role::Member {
            return Err(Error::Denied);
        }
        if item.claimed || (!item.withdrawn && old_version == version) {
            local
                .active_session(lock)
                .map_err(|_| Error::Denied)?
                .finish_enrollment(Some(owner));
            return Ok(());
        }
        // Un changement de maître rend l'ancien accès inutilisable. Le
        // retrait conditionnel échoue si un poste l'a déjà récupéré.
        withdraw(relay, target)?;
        g.client().revoke(target, now)?;
        g.pins.delete(&slot).map_err(|_| Error::Keychain)?;
    }
    let key = key.ok_or(Error::Expired)?;
    publish(g, relay, &key, &version, now)?;
    local
        .active_session(lock)
        .map_err(|_| Error::Denied)?
        .finish_enrollment(Some(owner));
    Ok(())
}

// La liaison est distincte de l'identité d'installation et de toute autre
// clé du trousseau. Encodage compact pour la limite de Windows.
fn slot(installation: &Identity) -> String {
    format!("device.member.v1.{}", HEXLOWER.encode(&installation.id))
}

pub(in crate::cloud::devices) fn member(
    installation: &Identity,
    pins: &dyn Backend,
) -> Result<Option<(Identity, Scope)>> {
    let Some(raw) = pins
        .read(&slot(installation))
        .map_err(|_| Error::Keychain)?
    else {
        return Ok(None);
    };
    let (scope, id, signing, receiving): (Scope, Id, String, String) =
        serde_json::from_slice(&raw).map_err(|_| Error::Storage)?;
    let decode = |key| STANDARD.decode(key).map_err(|_| Error::Storage);
    Ok(Some((
        Identity {
            id,
            signing: decode(signing)?,
            receiving: decode(receiving)?,
        },
        scope,
    )))
}

pub(in crate::cloud::devices) fn load(
    installation: &Identity,
    pins: &dyn Backend,
) -> Result<Option<(Device, Scope)>> {
    let Some((public, scope)) = member(installation, pins)? else {
        return Ok(None);
    };
    let bytes = pins
        .read(&public.slot())
        .map_err(|_| Error::Keychain)?
        .ok_or(Error::LostIdentity)?;
    Ok(Some((
        Device {
            keys: Keys::restore(&public, &bytes)?,
            public,
        },
        scope,
    )))
}

impl Pairing {
    pub(in crate::cloud::devices) fn find(
        relay: &mut Relay<'_>,
        account: Id,
        installation: Id,
        session: &str,
        lock: u64,
        now: u64,
    ) -> Result<Self> {
        let reply = call(relay, "chercher", Some(&uuid(installation)), json!({}))?;
        if reply["etape"] == "absent" {
            return Err(Error::Expired);
        }
        if reply["etape"] != "validation" {
            return Err(Error::Invalid);
        }
        let field = |name: &str| parse_id(reply[name].as_str().ok_or(Error::Invalid)?);
        Ok(Self {
            id: uuid(field("id")?),
            scope: Scope {
                project: parse_id(PROJECT)?,
                account,
                vault: field("coffre")?,
            },
            member: field("membre")?,
            installation,
            session: session.into(),
            lock,
            created: now,
            packet: None,
        })
    }

    pub(in crate::cloud) fn view(&self, user: &crate::cloud::Identity) -> View {
        if self.packet.is_some() {
            View::MotDePasse
        } else {
            View::Validation {
                demande: self.id.clone(),
                appareils: user.devices(),
            }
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
        if self.packet.is_some() || self.id != id || !self.valid(session, lock, now) {
            return None;
        }
        digest(
            "enrollment-approval",
            &(
                self.scope,
                self.member,
                self.installation,
                id,
                session,
                lock,
            ),
        )
        .ok()
    }

    pub(in crate::cloud::devices) fn receive(
        &mut self,
        step: Step,
        relay: &mut Relay<'_>,
        installation: &Device,
        pins: &dyn Backend,
        session: &str,
        local: &crate::AppState,
        lock: u64,
        now: u64,
        send: &mut gateway::SendPacket<'_>,
    ) -> Result<Option<Device>> {
        if self.installation != installation.public.id || !self.valid(session, lock, now) {
            return Err(Error::Expired);
        }
        let key = match step {
            Step::Autoriser(approval) => {
                if self.target(&self.id, session, lock, now) != Some(approval.into_fingerprint()) {
                    return Err(Error::Denied);
                }
                let mut reply = call(relay, "recevoir", Some(&self.id), json!({}))?;
                if reply["etape"] != "recu" {
                    return Err(Error::Expired);
                }
                let packet: Packet =
                    serde_json::from_value(reply["paquet"].take()).map_err(|_| Error::Invalid)?;
                if packet.identity.id != self.member || packet.identity.id == self.installation {
                    return Err(Error::Denied);
                }
                self.packet = Some(packet);
                let mut store = local.active_session(lock).map_err(|_| Error::Denied)?;
                let cached = store.enrollment_key(&uuid(self.scope.account));
                store.finish_enrollment(None);
                let Some(key) = cached else {
                    return Ok(None);
                };
                key
            }
            Step::Ouvrir(password) if self.packet.is_some() => {
                derive(self.scope.account, &password.0)?
            }
            _ => return Err(Error::Denied),
        };
        let packet = self.packet.as_ref().ok_or(Error::Expired)?;
        let Some(bytes) = packet.open(self.scope, &key)? else {
            return Ok(None);
        };
        let public = packet.identity.clone();
        let device = Device {
            keys: Keys::restore(&public, &bytes)?,
            public,
        };
        let g = Gateway {
            device: &device,
            pins,
            scope: self.scope,
            session,
            send: RefCell::new(send),
            journal: Default::default(),
            challenge: None,
        };
        // L'ancrage a été authentifié par le paquet. Le serveur doit encore
        // prouver Grant, l'origine du registre et l'accès à la clé courante.
        let client = g.client();
        if client.pin()?.is_none() {
            client.remember(packet.head)?;
        }
        let state = g.refresh(now)?;
        if state.active(&self.member)?.role != Role::Member {
            return Err(Error::Denied);
        }
        g.journal
            .borrow()
            .verify_history(self.scope, packet.head, now)?;
        bootstrap::check_origin(&g, &g.journal.borrow())?;
        drop(client.current_key(now)?);
        drop(local.active_session(lock).map_err(|_| Error::Denied)?);
        let public = &device.public;
        let name = public.slot();
        if pins.read(&name).map_err(|_| Error::Keychain)?.is_none() {
            pins.add_device(&name, &bytes)
                .map_err(|_| Error::Keychain)?;
        }
        let saved = pins
            .read(&name)
            .map_err(|_| Error::Keychain)?
            .ok_or(Error::Keychain)?;
        Keys::restore(public, &saved)?;
        if member(&installation.public, pins)?.is_some() {
            return Err(Error::Denied);
        }
        let marker = serde_json::to_vec(&(
            self.scope,
            public.id,
            STANDARD.encode(&public.signing),
            STANDARD.encode(&public.receiving),
        ))
        .map_err(|_| Error::Storage)?;
        pins.write(&slot(&installation.public), &marker)
            .map_err(|_| Error::Keychain)?;
        if member(&installation.public, pins)? != Some((public.clone(), self.scope)) {
            return Err(Error::Keychain);
        }
        // La liaison locale est durable. Une réponse perdue ne doit pas
        // redemander le facteur ni recréer un membre.
        let _ = call(relay, "confirmer", Some(&uuid(public.id)), json!({}));
        Ok(Some(device))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn withdrawal_refuses_a_place_already_claimed_by_another_computer() {
        let target = [5; 16];
        let mut relay = |raw: Vec<u8>| {
            let request: Value = serde_json::from_slice(&raw).unwrap();
            assert_eq!(request["p_id"], uuid(target));
            assert_eq!(request["p_action"], "retirer");
            Ok(Secret::new(br#"{"etape":"absent"}"#.to_vec()))
        };
        assert!(matches!(withdraw(&mut relay, target), Err(Error::Conflict)));
    }

    #[test]
    fn enrollment_is_bound_to_the_installation_account_and_registry() {
        let scope = Scope {
            project: [1; 16],
            account: [2; 16],
            vault: [3; 16],
        };
        let key = Zeroizing::new(random().unwrap());
        let (identity, bytes) = Keys::generate().unwrap();
        let head = Head {
            number: 2,
            hash: [4; 32],
        };
        let mut packet = Packet::seal(scope, identity, head, &key, &bytes).unwrap();
        let opened = packet.open(scope, &key).unwrap().unwrap();
        assert!(bytes.as_slice() == opened.as_slice());
        assert!(packet
            .open(scope, &Zeroizing::new([0; 32]))
            .unwrap()
            .is_none());
        assert!(packet
            .open(
                Scope {
                    account: [5; 16],
                    ..scope
                },
                &key
            )
            .unwrap()
            .is_none());
        assert!(packet
            .open(
                Scope {
                    vault: [6; 16],
                    ..scope
                },
                &key
            )
            .unwrap()
            .is_none());
        packet.head.hash[0] ^= 1;
        assert!(packet.open(scope, &key).unwrap().is_none());
        let pair = Pairing {
            id: uuid([7; 16]),
            scope,
            member: packet.identity.id,
            installation: [8; 16],
            session: "session".into(),
            lock: 10,
            created: 100,
            packet: None,
        };
        assert!(pair.target(&pair.id, "session", 10, 399).is_some());
        assert!(pair.target(&pair.id, "session", 10, 400).is_none());
        assert!(pair.target(&pair.id, "autre", 10, 101).is_none());
        assert!(pair.target(&pair.id, "session", 11, 101).is_none());
    }
}
