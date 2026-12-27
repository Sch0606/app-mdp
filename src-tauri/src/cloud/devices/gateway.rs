//! Les octets signés suivent l’ordre des structures serde du protocole v1.
use super::{
    bootstrap::{parse_id, uuid},
    protocol::{Challenge, Client},
    registry::*,
    *,
};
use serde::de::DeserializeOwned;
use std::cell::RefCell;

pub(super) type SendPacket<'a> = dyn FnMut(Vec<u8>) -> Result<Secret> + 'a;

pub(super) struct Gateway<'a> {
    pub device: &'a Device,
    pub scope: Scope,
    pub pins: &'a dyn Backend,
    pub session: &'a str,
    pub send: RefCell<&'a mut SendPacket<'a>>,
    pub journal: RefCell<Journal>,
    pub challenge: Option<Challenge>,
}

#[derive(Serialize)]
struct Request<'a, T> {
    op: &'a str,
    vault: String,
    actor: String,
    nonce: String,
    head: Head,
    data: T,
    signature: Vec<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    document: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Ticket {
    nonce: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct History {
    entries: Vec<Entry>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Distribution {
    envelopes: Batch,
}

impl Gateway<'_> {
    pub fn client(&self) -> Client<'_> {
        Client {
            device: self.device,
            scope: self.scope,
            pins: self.pins,
            registry: self,
        }
    }

    fn exchange<T: DeserializeOwned>(&self, packet: &impl Serialize) -> Result<T> {
        let raw = serde_json::to_vec(packet).map_err(|_| Error::Invalid)?;
        let reply = (self.send.borrow_mut())(raw)?;
        serde_json::from_slice(&reply).map_err(|_| Error::Invalid)
    }

    pub fn signed<T: DeserializeOwned>(
        &self,
        op: &str,
        head: Head,
        data: impl Serialize,
        document: Option<String>,
    ) -> Result<T> {
        let vault = uuid(self.scope.vault);
        let Ticket { nonce } =
            self.exchange(&serde_json::json!({"op":"challenge","vault":vault}))?;
        parse_id(&nonce)?;
        let actor = uuid(self.device.public.id);
        let signature = self.device.keys.sign(
            "transport",
            &(
                "POST",
                "/clave-gateway",
                self.scope,
                self.session,
                &actor,
                &nonce,
                head,
                op,
                &data,
            ),
        )?;
        self.exchange(&Request {
            op,
            vault,
            actor,
            nonce,
            head,
            data,
            signature,
            document,
        })
    }

    pub fn refresh(&self, now: u64) -> Result<State> {
        let client = self.client();
        let pin = client.pin()?.ok_or(Error::Denied)?;
        let history: History = self.signed("history", pin, (), None)?;
        let mut journal = Journal {
            entries: history.entries,
            envelopes: Vec::new(),
        };
        let state = journal.verify_history(self.scope, pin, now)?;
        if state.active(&self.device.public.id)?.identity != self.device.public {
            return Err(Error::Denied);
        }
        let batch: Distribution = self.signed("batch", state.head, (), None)?;
        journal.envelopes = batch.envelopes;
        journal.verify(self.scope, pin, now)?;
        client.remember(state.head)?;
        self.journal.replace(journal);
        Ok(state)
    }
}

impl Registry for Gateway<'_> {
    fn read(&self) -> Result<Option<Journal>> {
        Ok(Some(self.journal.borrow().clone()))
    }

    fn append(
        &self,
        scope: Scope,
        entry: Entry,
        distribution: Option<Batch>,
        now: u64,
    ) -> Result<Head> {
        #[derive(Serialize)]
        struct Append<'a> {
            entry: &'a Entry,
            distribution: &'a Option<Batch>,
            challenge: &'a Option<Challenge>,
            #[serde(skip_serializing_if = "Option::is_none")]
            replacement: Option<sync::Publish>,
        }
        if scope != self.scope {
            return Err(Error::Denied);
        }
        let checked = remote::Proposal {
            entry: entry.clone(),
            distribution: distribution.clone(),
            challenge: self.challenge.clone(),
        }
        .verify(scope, self.device.public.id, &self.journal.borrow(), now)?;
        let (replacement, document) = if matches!(entry.change.action, Action::Revoke(_)) {
            let mut next = self.journal.borrow().clone();
            let state = next.verify(scope, entry.change.parent, now)?;
            next.entries.push(entry.clone());
            next.envelopes = distribution.clone().ok_or(Error::Invalid)?;
            let new_state = next.verify(scope, checked.next, now)?;
            let new = self.client().open_current(&next, &new_state)?;
            sync::replacement(self, &state, &new)?.unzip()
        } else {
            (None, None)
        };
        let head: Head = self.signed(
            "append",
            entry.change.parent,
            Append {
                entry: &entry,
                distribution: &distribution,
                challenge: &self.challenge,
                replacement,
            },
            document,
        )?;
        if head != checked.next {
            return Err(Error::Stale);
        }
        let mut journal = self.journal.borrow_mut();
        journal.entries.push(entry);
        if let Some(batch) = distribution {
            journal.envelopes = batch;
        }
        Ok(head)
    }
}
