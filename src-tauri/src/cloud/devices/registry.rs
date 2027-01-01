//! Journal public signé. Les anciennes enveloppes sont remplacées, seule
//! leur empreinte reste dans la chaîne. Le transport ne reçoit aucune privée.
use super::*;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Read, Write};

const MAX_LOG: u64 = 8 * 1024 * 1024;
const MAX_ENTRIES: usize = 1024;
const MAX_DEVICES: usize = 64;
pub(super) const LIFETIME: u64 = 300;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Scope {
    pub project: Id,
    pub account: Id,
    pub vault: Id,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Role {
    Admin,
    Member,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Profile {
    pub identity: Identity,
    pub role: Role,
    pub name: String,
    pub platform: String,
}

fn valid_name(name: &str) -> bool {
    !name.trim().is_empty() && name.len() <= 80 && !name.chars().any(char::is_control)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Status {
    Unregistered,
    Pending,
    Authorized,
    Revoked,
}

pub(super) struct Member {
    pub profile: Profile,
    pub registered: u64,
    pub authorized: Option<u64>,
    pub revoked: Option<u64>,
    pub first_epoch: Option<u64>,
}

impl Member {
    fn status(&self, now: u64) -> Status {
        if self.revoked.is_some() {
            Status::Revoked
        } else if self.authorized.is_some() {
            Status::Authorized
        } else if now >= self.registered && now - self.registered < LIFETIME {
            Status::Pending
        } else {
            Status::Unregistered
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Receipt {
    pub candidate: Id,
    pub challenge: Hash,
    pub response: Hash,
    pub signature: Vec<u8>,
}

impl Receipt {
    pub fn verify(&self, candidate: &Identity, head: &Head, admin: Id) -> Result<()> {
        candidate.verify(
            "answer",
            &(head, admin, self.challenge, self.response),
            &self.signature,
        )
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) enum Action {
    Create(Profile),
    Request { profile: Profile, nonce: Hash },
    Refuse(Id),
    Grant(Receipt),
    Rename(String),
    Promote(Id),
    Demote(Id),
    Revoke(Id),
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Head {
    pub number: u64,
    pub hash: Hash,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    pub parent: Head,
    pub at: u64,
    pub actor: Id,
    pub epoch: u64,
    pub action: Action,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Entry {
    pub change: Change,
    pub batch: Option<Hash>,
    pub signature: Vec<u8>,
}

pub(super) type Batch = Vec<(Id, Envelope)>;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Journal {
    pub entries: Vec<Entry>,
    pub envelopes: Batch,
}

pub(super) struct State {
    pub head: Head,
    pub members: BTreeMap<Id, Member>,
    pub epoch: u64,
    pub last_distribution: usize,
    last_time: u64,
}

impl State {
    pub fn status(&self, id: &Id, now: u64) -> Status {
        self.members
            .get(id)
            .map_or(Status::Unregistered, |m| m.status(now))
    }

    pub fn active(&self, id: &Id) -> Result<&Profile> {
        self.members
            .get(id)
            .filter(|m| m.status(self.last_time) == Status::Authorized)
            .map(|m| &m.profile)
            .ok_or(Error::Denied)
    }

    pub fn admin(&self, id: &Id) -> Result<&Identity> {
        let profile = self.active(id)?;
        if profile.role != Role::Admin {
            return Err(Error::Denied);
        }
        Ok(&profile.identity)
    }

    pub fn pending(&self, id: &Id, now: u64) -> Result<&Profile> {
        let m = self.members.get(id).ok_or(Error::Denied)?;
        if m.status(now) != Status::Pending {
            return Err(Error::Expired);
        }
        Ok(&m.profile)
    }

    pub fn recipients(&self) -> impl Iterator<Item = &Identity> {
        self.members
            .values()
            .filter(|m| m.status(self.last_time) == Status::Authorized)
            .map(|m| &m.profile.identity)
    }

    fn register(&mut self, profile: &Profile, c: &Change, initial: bool) -> Result<()> {
        let public = &profile.identity;
        if public.id != c.actor
            || self.members.len() >= MAX_DEVICES
            || !valid_name(&profile.name)
            || !matches!(profile.platform.as_str(), "windows" | "macos" | "linux")
            || self.members.values().any(|m| {
                let other = &m.profile.identity;
                other.id == public.id
                    || other.signing == public.signing
                    || other.receiving == public.receiving
            })
        {
            return Err(Error::Invalid);
        }
        self.members.insert(
            c.actor,
            Member {
                profile: profile.clone(),
                registered: c.at,
                revoked: None,
                authorized: initial.then_some(c.at),
                first_epoch: initial.then_some(c.epoch),
            },
        );
        Ok(())
    }

    fn apply(&mut self, scope: Scope, entry: &Entry, now: u64) -> Result<()> {
        let c = &entry.change;
        if c.parent != self.head || c.at < self.last_time || c.at > now {
            return Err(Error::Stale);
        }
        let issuer = match &c.action {
            Action::Create(p) if self.head.number == 0 && p.role == Role::Admin => &p.identity,
            Action::Create(_) => return Err(Error::Denied),
            _ if self.head.number == 0 => return Err(Error::Denied),
            Action::Request { profile, .. } => &profile.identity,
            Action::Rename(_) => &self.active(&c.actor)?.identity,
            _ => self.admin(&c.actor)?,
        };
        let body = (scope, c, entry.batch);
        issuer.verify("entry", &body, &entry.signature)?;
        let rotate = matches!(c.action, Action::Create(_) | Action::Revoke(_));
        let distribute = rotate || matches!(c.action, Action::Grant(_));
        if c.epoch
            != self
                .epoch
                .checked_add(u64::from(rotate))
                .ok_or(Error::Invalid)?
            || distribute != entry.batch.is_some()
        {
            return Err(Error::Invalid);
        }
        self.members
            .retain(|_, m| m.status(c.at) != Status::Unregistered);
        match &c.action {
            Action::Create(p) => self.register(p, c, true)?,
            Action::Request { profile, .. } => self.register(profile, c, false)?,
            Action::Rename(name) => {
                if !valid_name(name) {
                    return Err(Error::Invalid);
                }
                self.members
                    .get_mut(&c.actor)
                    .ok_or(Error::Denied)?
                    .profile
                    .name = name.clone();
            }
            Action::Refuse(id) => {
                self.pending(id, c.at)?;
                self.members.remove(id);
            }
            Action::Grant(receipt) => {
                let id = receipt.candidate;
                receipt.verify(&self.pending(&id, c.at)?.identity, &c.parent, c.actor)?;
                let m = self.members.get_mut(&id).ok_or(Error::Denied)?;
                m.authorized = Some(c.at);
                m.first_epoch = Some(c.epoch);
            }
            Action::Promote(id) | Action::Demote(id) => {
                let role = if matches!(c.action, Action::Promote(_)) { Role::Admin } else { Role::Member };
                // L’auteur reste administrateur, même quand il retire ce rôle à un autre poste.
                if c.actor == *id || self.active(id)?.role == role {
                    return Err(Error::Denied);
                }
                self.members.get_mut(id).ok_or(Error::Denied)?.profile.role = role;
            }
            Action::Revoke(id) => {
                if c.actor == *id {
                    return Err(Error::Denied);
                }
                self.active(id)?;
                self.members.get_mut(id).ok_or(Error::Denied)?.revoked = Some(c.at);
                self.members.retain(|_, m| m.authorized.is_some());
            }
        }
        if distribute {
            self.last_distribution = self.head.number as usize;
        }
        self.head = Head {
            number: self.head.number + 1,
            hash: digest("head", &body)?,
        };
        self.epoch = c.epoch;
        self.last_time = c.at;
        Ok(())
    }
}

impl Journal {
    // Vérification des décisions publiques, sans droit de lecture du lot.
    // Pour ouvrir une enveloppe, toujours passer par verify ci-dessous.
    pub fn verify_history(&self, scope: Scope, pin: Head, now: u64) -> Result<State> {
        if self.entries.is_empty()
            || self.entries.len() > MAX_ENTRIES
            || pin.number > self.entries.len() as u64
        {
            return Err(Error::Stale);
        }
        let mut state = State {
            head: Head::default(),
            members: BTreeMap::new(),
            epoch: 0,
            last_distribution: 0,
            last_time: 0,
        };
        for entry in &self.entries {
            state.apply(scope, entry, now)?;
            if state.head.number == pin.number && state.head != pin {
                return Err(Error::Stale);
            }
        }
        Ok(state)
    }

    pub fn verify(&self, scope: Scope, pin: Head, now: u64) -> Result<State> {
        let state = self.verify_history(scope, pin, now)?;
        let batch = self.entries[state.last_distribution].batch;
        if !self
            .envelopes
            .iter()
            .map(|(id, _)| *id)
            .eq(state.recipients().map(|i| i.id))
            || batch != Some(digest("batch", &self.envelopes)?)
        {
            return Err(Error::Invalid);
        }
        Ok(state)
    }
}

// La future implémentation distante devra faire valider les mêmes transitions
// et comparer la tête dans une transaction. Le temps est injecté par le banc.
pub(super) trait Registry {
    fn read(&self) -> Result<Option<Journal>>;
    fn append(&self, scope: Scope, entry: Entry, batch: Option<Batch>, now: u64) -> Result<Head>;
}

pub(super) struct LocalRegistry(pub std::path::PathBuf);

impl Registry for LocalRegistry {
    fn read(&self) -> Result<Option<Journal>> {
        if !self.0.try_exists()? {
            return Ok(None);
        }
        let mut bytes = Vec::new();
        File::open(&self.0)?
            .take(MAX_LOG + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_LOG {
            return Err(Error::Invalid);
        }
        serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| Error::Invalid)
    }

    fn append(&self, scope: Scope, entry: Entry, batch: Option<Batch>, now: u64) -> Result<Head> {
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.0.with_added_extension("lock"))?;
        lock.lock()?;
        let mut journal = self.read()?.unwrap_or_default();
        if entry.change.at > now || now - entry.change.at >= LIFETIME {
            return Err(Error::Expired);
        }
        if journal.entries.len() as u64 != entry.change.parent.number {
            return Err(Error::Stale);
        }
        if !journal.entries.is_empty() {
            let state = journal.verify(scope, entry.change.parent, now)?;
            if let Action::Grant(proof) = &entry.change.action {
                state.pending(&proof.candidate, now)?;
            }
        }
        if let Some(envelopes) = batch {
            journal.envelopes = envelopes;
        }
        journal.entries.push(entry);
        let head = journal.verify(scope, Head::default(), now)?.head;
        let bytes = serde_json::to_vec(&journal).map_err(|_| Error::Invalid)?;
        if bytes.len() as u64 > MAX_LOG {
            return Err(Error::Invalid);
        }
        let dir = self.0.parent().ok_or(Error::Storage)?;
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        tmp.write_all(&bytes)?;
        tmp.as_file().sync_all()?;
        tmp.persist(&self.0).map_err(|_| Error::Storage)?;
        #[cfg(unix)]
        File::open(dir)?.sync_all()?;
        Ok(head)
    }
}
