//! Le registre public vérifie les demandes et les autorisations signées.
//! Une identité de membre peut être préparée avant son retrait par le destinataire.
use super::registry::*;
use super::*;
use sha2::{Digest, Sha256};

pub(super) struct Client<'a> {
    pub device: &'a Device,
    pub scope: Scope,
    pub pins: &'a dyn Backend,
    pub registry: &'a dyn Registry,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Challenge {
    pub head: Head,
    pub admin: Id,
    pub candidate: Id,
    pub envelope: Envelope,
    pub signature: Vec<u8>,
}

// Reste sur l’administrateur. Une interruption impose un nouveau défi.
pub(super) struct Verification {
    head: Head,
    candidate: Id,
    challenge: Hash,
    expected: Hash,
}

impl Verification {
    pub(super) fn verify_receipt<'a>(
        &self,
        proof: &Receipt,
        state: &'a State,
        admin: Id,
        now: u64,
    ) -> Result<&'a Profile> {
        if self.head != state.head
            || self.candidate != proof.candidate
            || self.challenge != proof.challenge
            || !bool::from(subtle::ConstantTimeEq::ct_eq(
                self.expected.as_slice(),
                proof.response.as_slice(),
            ))
        {
            return Err(Error::Denied);
        }
        let profile = state.pending(&proof.candidate, now)?;
        proof.verify(&profile.identity, &state.head, admin)?;
        Ok(profile)
    }
}

impl Client<'_> {
    fn id(&self) -> Id {
        self.device.public.id
    }

    fn pin_slot(&self) -> Result<String> {
        let hash = digest("pin", &(self.scope, &self.device.public))?;
        Ok(format!(
            "device.pin.v1.{}",
            data_encoding::HEXLOWER.encode(&hash)
        ))
    }

    pub(super) fn pin(&self) -> Result<Option<Head>> {
        self.pins
            .read(&self.pin_slot()?)
            .map_err(|_| Error::Keychain)?
            .map(|raw| serde_json::from_slice(&raw).map_err(|_| Error::Storage))
            .transpose()
    }

    pub(super) fn remember(&self, head: Head) -> Result<()> {
        if head.number == 0 {
            return Err(Error::Denied);
        }
        if let Some(previous) = self.pin()? {
            if previous == head {
                return Ok(());
            }
            if previous.number >= head.number {
                return Err(Error::Stale);
            }
        }
        let bytes = serde_json::to_vec(&head).map_err(|_| Error::Invalid)?;
        self.pins
            .write(&self.pin_slot()?, &bytes)
            .map_err(|_| Error::Keychain)?;
        if self.pin()? != Some(head) {
            return Err(Error::Keychain);
        }
        Ok(())
    }

    pub fn trust(&self, compared: Head, now: u64) -> Result<()> {
        if self.pin()?.is_some() || compared.number == 0 {
            return Err(Error::Denied);
        }
        let journal = self.registry.read()?.ok_or(Error::Stale)?;
        let state = journal.verify(self.scope, compared, now)?;
        if state.head != compared {
            return Err(Error::Stale);
        }
        self.remember(compared)
    }

    pub fn observe(&self, now: u64) -> Result<(Journal, State)> {
        let pin = self.pin()?.filter(|h| h.number != 0).ok_or(Error::Denied)?;
        let journal = self.registry.read()?.ok_or(Error::Stale)?;
        let state = journal.verify(self.scope, pin, now)?;
        self.remember(state.head)?;
        Ok((journal, state))
    }

    // Un candidat ne reçoit jamais le lot courant. Vérifier la chaîne
    // publique depuis le témoin obtenu directement de l’administrateur.
    fn public_state(&self, now: u64) -> Result<State> {
        let pin = self.pin()?.filter(|h| h.number != 0).ok_or(Error::Denied)?;
        let journal = self.registry.read()?.ok_or(Error::Stale)?;
        let state = journal.verify_history(self.scope, pin, now)?;
        self.remember(state.head)?;
        Ok(state)
    }

    fn profile(&self, name: &str, role: Role) -> Profile {
        Profile {
            identity: self.device.public.clone(),
            name: name.into(),
            platform: std::env::consts::OS.into(),
            role,
        }
    }

    fn sign(&self, change: Change, batch: Option<&Batch>) -> Result<Entry> {
        let batch = batch.map(|b| digest("batch", b)).transpose()?;
        let signature = self
            .device
            .keys
            .sign("entry", &(self.scope, &change, batch))?;
        Ok(Entry {
            change,
            batch,
            signature,
        })
    }

    fn publish(&self, entry: Entry, batch: Option<Batch>, now: u64) -> Result<Head> {
        let expected = Head {
            number: entry
                .change
                .parent
                .number
                .checked_add(1)
                .ok_or(Error::Invalid)?,
            hash: digest("head", &(self.scope, &entry.change, entry.batch))?,
        };
        let head = self.registry.append(self.scope, entry, batch, now)?;
        if head != expected {
            return Err(Error::Stale);
        }
        self.remember(head)?;
        Ok(head)
    }

    fn distribute<'a>(
        &self,
        change: Change,
        key: &Key,
        recipients: impl Iterator<Item = &'a Identity>,
    ) -> Result<Head> {
        let mut batch = Vec::new();
        for recipient in recipients {
            let envelope = Envelope::seal(recipient, "epoch", &(self.scope, &change), key)?;
            batch.push((recipient.id, envelope));
        }
        batch.sort_by_key(|(id, _)| *id);
        let at = change.at;
        let entry = self.sign(change, Some(&batch))?;
        self.publish(entry, Some(batch), at)
    }

    pub(super) fn draft_root(&self, name: &str, now: u64) -> Result<(Entry, Batch)> {
        if self.pin()?.is_some() || self.registry.read()?.is_some() {
            return Err(Error::Denied);
        }
        let change = Change {
            actor: self.id(),
            parent: Head::default(),
            epoch: 1,
            at: now,
            action: Action::Create(self.profile(name, Role::Admin)),
        };
        let envelope = Envelope::seal(
            &self.device.public,
            "epoch",
            &(self.scope, &change),
            &crypto::new_key()?,
        )?;
        let batch = vec![(self.id(), envelope)];
        Ok((self.sign(change, Some(&batch))?, batch))
    }

    pub fn create(&self, name: &str, now: u64) -> Result<Head> {
        let (entry, batch) = self.draft_root(name, now)?;
        self.publish(entry, Some(batch), now)
    }

    pub fn request(&self, name: &str, role: Role, now: u64) -> Result<Entry> {
        let state = self.public_state(now)?;
        if state.status(&self.id(), now) != Status::Unregistered {
            return Err(Error::Denied);
        }
        self.sign(
            Change {
                actor: self.id(),
                parent: state.head,
                epoch: state.epoch,
                at: now,
                action: Action::Request {
                    profile: self.profile(name, role),
                    nonce: random()?,
                },
            },
            None,
        )
    }

    pub fn register(&self, entry: Entry, now: u64) -> Result<Head> {
        if !matches!(&entry.change.action, Action::Request { profile, .. } if profile.identity == self.device.public)
            || entry.change.parent != self.public_state(now)?.head
        {
            return Err(Error::Denied);
        }
        self.publish(entry, None, now)
    }

    pub fn rename(&self, name: &str, now: u64) -> Result<Head> {
        let (_, state) = self.observe(now)?;
        if state.active(&self.id())?.identity != self.device.public {
            return Err(Error::Denied);
        }
        let change = Change {
            parent: state.head,
            at: now,
            actor: self.id(),
            epoch: state.epoch,
            action: Action::Rename(name.into()),
        };
        self.publish(self.sign(change, None)?, None, now)
    }

    fn administer(&self, now: u64) -> Result<(Journal, State)> {
        let (journal, state) = self.observe(now)?;
        if state.admin(&self.id())? != &self.device.public {
            return Err(Error::Denied);
        }
        Ok((journal, state))
    }

    pub fn refuse(&self, candidate: Id, now: u64) -> Result<Head> {
        let (_, state) = self.administer(now)?;
        state.pending(&candidate, now)?;
        let change = Change {
            parent: state.head,
            at: now,
            actor: self.id(),
            epoch: state.epoch,
            action: Action::Refuse(candidate),
        };
        self.publish(self.sign(change, None)?, None, now)
    }

    pub fn challenge(&self, candidate: Id, now: u64) -> Result<(Challenge, Verification)> {
        let (_, state) = self.administer(now)?;
        let target = &state.pending(&candidate, now)?.identity;
        let context = (self.scope, state.head, self.id(), candidate);
        let secret = crypto::new_key()?;
        let envelope = Envelope::seal(target, "possession", &context, &secret)?;
        let challenge = digest("comparison", &(context, &envelope))?;
        let verification = Verification {
            head: state.head,
            candidate,
            challenge,
            expected: Sha256::digest(secret.as_ref()).into(),
        };
        let signature = self.device.keys.sign("challenge", &challenge)?;
        Ok((
            Challenge {
                head: state.head,
                admin: self.id(),
                candidate,
                envelope,
                signature,
            },
            verification,
        ))
    }

    pub fn answer(&self, challenge: &Challenge, now: u64) -> Result<(Receipt, Hash)> {
        let state = self.public_state(now)?;
        if challenge.head != state.head
            || challenge.candidate != self.id()
            || state.pending(&self.id(), now)?.identity != self.device.public
        {
            return Err(Error::Denied);
        }
        let context = (self.scope, state.head, challenge.admin, self.id());
        let fingerprint = digest("comparison", &(context, &challenge.envelope))?;
        state
            .admin(&challenge.admin)?
            .verify("challenge", &fingerprint, &challenge.signature)?;
        let secret = challenge
            .envelope
            .open(self.device, "possession", &context)?;
        let response: Hash = Sha256::digest(secret.as_ref()).into();
        let signature = self.device.keys.sign(
            "answer",
            &(state.head, challenge.admin, fingerprint, response),
        )?;
        Ok((
            Receipt {
                candidate: self.id(),
                challenge: fingerprint,
                response,
                signature,
            },
            fingerprint,
        ))
    }

    // L’empreinte autorisée ne provient jamais du reçu relayé par le registre.
    pub fn approve(
        &self,
        check: Verification,
        proof: Receipt,
        authorized: Hash,
        confirmed_role: Role,
        now: u64,
    ) -> Result<Head> {
        let (journal, state) = self.administer(now)?;
        if check.challenge != authorized {
            return Err(Error::Denied);
        }
        let profile = check.verify_receipt(&proof, &state, self.id(), now)?;
        if profile.role != confirmed_role {
            return Err(Error::Denied);
        }
        let target = &profile.identity;
        let key = self.open_current(&journal, &state)?;
        let change = Change {
            parent: state.head,
            at: now,
            actor: self.id(),
            epoch: state.epoch,
            action: Action::Grant(proof),
        };
        self.distribute(
            change,
            &key,
            state.recipients().chain(std::iter::once(target)),
        )
    }

    pub fn change_role(&self, id: Id, role: Role, now: u64) -> Result<Head> {
        let (_, state) = self.administer(now)?;
        if id == self.id() || state.active(&id)?.role == role {
            return Err(Error::Denied);
        }
        let change = Change {
            parent: state.head,
            at: now,
            actor: self.id(),
            epoch: state.epoch,
            action: match role {
                Role::Admin => Action::Promote(id),
                Role::Member => Action::Demote(id),
            },
        };
        self.publish(self.sign(change, None)?, None, now)
    }

    pub fn revoke(&self, id: Id, now: u64) -> Result<Head> {
        let (_, state) = self.administer(now)?;
        state.active(&id)?;
        if id == self.id() {
            return Err(Error::Denied);
        }
        let change = Change {
            parent: state.head,
            at: now,
            actor: self.id(),
            epoch: state.epoch.checked_add(1).ok_or(Error::Invalid)?,
            action: Action::Revoke(id),
        };
        self.distribute(
            change,
            &crypto::new_key()?,
            state.recipients().filter(|p| p.id != id),
        )
    }

    pub(super) fn open_current(&self, journal: &Journal, state: &State) -> Result<Key> {
        if state.active(&self.id())?.identity != self.device.public {
            return Err(Error::Denied);
        }
        let change = &journal.entries[state.last_distribution].change;
        let (_, envelope) = journal
            .envelopes
            .iter()
            .find(|(id, _)| *id == self.id())
            .ok_or(Error::Denied)?;
        envelope.open(self.device, "epoch", &(self.scope, change))
    }

    pub fn current_key(&self, now: u64) -> Result<Key> {
        let (journal, state) = self.observe(now)?;
        self.open_current(&journal, &state)
    }
}
