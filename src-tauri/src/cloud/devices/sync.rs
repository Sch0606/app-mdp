//! File compacte. Les mutations durables sont déjà dans le fichier v6.
//! Le trousseau ne contient que la liaison, le dernier accusé et l’intention.
use super::{gateway::Gateway, registry::*, *};
use crate::{
    store::{StoreError, SyncContext},
    AppState,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use data_encoding::HEXLOWER;
use sha2::{Digest, Sha256};
mod backups;
pub(crate) use backups::Point;
pub(super) use backups::{points, restore};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Queue {
    scope: Scope,
    space: String,
    joining: bool,
    pub(super) revision: u64,
    digest: Option<String>,
    stamp: Option<Hash>,
    pending: Option<String>,
    pub last: u64,
    #[serde(default)]
    pub(super) paused: bool,
    #[serde(default)]
    pub(super) administrator: bool,
}

fn slot(device: &Identity) -> String {
    // Un essai en développement ne vaut jamais consentement pour la version installée.
    let prefix = if cfg!(debug_assertions) {
        "device.sync.v1"
    } else {
        "device.sync.desktop.v1"
    };
    format!("{prefix}.{}", HEXLOWER.encode(&device.id))
}

impl Queue {
    pub(super) fn read(device: &Identity, backend: &dyn Backend) -> Result<Option<Self>> {
        let Some(raw) = backend.read(&slot(device)).map_err(|_| Error::Keychain)? else {
            return Ok(None);
        };
        serde_json::from_slice(&raw)
            .map(Some)
            .map_err(|_| Error::Storage)
    }

    pub fn load(g: &Gateway<'_>) -> Result<Option<Self>> {
        let queue = Self::read(&g.device.public, g.pins)?;
        if queue.as_ref().is_some_and(|q| q.scope != g.scope) {
            return Err(Error::Denied);
        }
        Ok(queue)
    }

    pub(super) fn account(&self) -> String {
        bootstrap::uuid(self.scope.account)
    }

    pub(super) fn status(&self, account: &str) -> Result<crate::cloud::Status> {
        if self.scope.account != bootstrap::parse_id(account)?
            || self.scope.project != bootstrap::parse_id(bootstrap::PROJECT)?
        {
            return Err(Error::Denied);
        }
        Ok(if self.paused {
            crate::cloud::Status::Suspendu
        } else {
            crate::cloud::Status::Actif
        })
    }

    pub fn dirty(&self, local: &AppState, lock: u64) -> Result<bool> {
        let stamp = local
            .active_session(lock)
            .map_err(|_| Error::Denied)?
            .sync_stamp()
            .map_err(|_| Error::Storage)?;
        Ok(self.pending.is_some() || self.stamp != Some(stamp))
    }

    fn save(&self, g: &Gateway<'_>) -> Result<()> {
        let raw = serde_json::to_vec(self).map_err(|_| Error::Storage)?;
        let name = slot(&g.device.public);
        g.pins.write(&name, &raw).map_err(|_| Error::Keychain)?;
        if g.pins.read(&name).map_err(|_| Error::Keychain)?.as_deref() != Some(&raw) {
            return Err(Error::Keychain);
        }
        Ok(())
    }

    pub fn activate(g: &Gateway<'_>, state: &State, local: &AppState, lock: u64) -> Result<Self> {
        Self::bind(g, state, local, lock, false)
    }

    // Seul le premier ordinateur peut publier avant toute copie distante.
    pub fn publish_local(
        g: &Gateway<'_>,
        state: &State,
        local: &AppState,
        lock: u64,
    ) -> Result<Self> {
        if state.admin(&g.device.public.id)? != &g.device.public {
            return Err(Error::Denied);
        }
        Self::bind(g, state, local, lock, true)
    }

    fn bind(
        g: &Gateway<'_>,
        state: &State,
        local: &AppState,
        lock: u64,
        publish: bool,
    ) -> Result<Self> {
        if Self::load(g)?.is_some() {
            return Err(Error::Denied);
        }
        let (space, empty) = local
            .active_session(lock)
            .map_err(|_| Error::Denied)?
            .sync_identity()
            .map_err(|_| Error::Storage)?;
        let joining = state.active(&g.device.public.id)?.role == Role::Member;
        if !empty && !publish && !joining {
            return Err(Error::Format);
        }
        let q = Self {
            scope: g.scope,
            space,
            joining,
            revision: 0,
            digest: None,
            stamp: None,
            pending: None,
            last: 0,
            paused: false,
            administrator: !joining,
        };
        // Le premier ordinateur ne doit jamais écraser une publication existante.
        if publish {
            let reply: Reply = g.signed(
                "pull",
                state.head,
                Pull {
                    epoch: state.epoch,
                    known: None,
                },
                None,
            )?;
            if reply.verify(&q)?.0 != 0 {
                return Err(Error::Format);
            }
            if local
                .active_session(lock)
                .map_err(|_| Error::Denied)?
                .sync_identity()
                .map_err(|_| Error::Storage)?
                .0
                != q.space
            {
                return Err(Error::Format);
            }
        }
        q.save(g)?;
        Ok(q)
    }

    pub fn pause(&mut self, g: &Gateway<'_>, paused: bool) -> Result<()> {
        self.paused = paused;
        self.save(g)
    }
}

#[derive(Serialize)]
struct Pull {
    epoch: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    known: Option<Known>,
}

#[derive(Serialize)]
struct Known {
    revision: String,
    digest: String,
}
#[derive(Serialize)]
pub(super) struct Publish {
    epoch: u64,
    base: String,
    revision: String,
    digest: String,
}

pub(super) fn replacement(
    g: &Gateway<'_>,
    state: &State,
    new: &Key,
) -> Result<Option<(Publish, String)>> {
    let q = Queue::load(g)?.ok_or(Error::Denied)?;
    let epoch = state.epoch;
    let reply: Reply = g.signed("pull", state.head, Pull { epoch, known: None }, None)?;
    let (revision, remote) = reply.verify(&q)?;
    let Some(doc) = remote else { return Ok(None) };
    let old = g.client().open_current(&g.journal.borrow(), state)?;
    let context = SyncContext {
        project: g.scope.project,
        owner: g.scope.account,
        vault: g.scope.vault,
        epoch,
        revision,
    };
    let rotated = context
        .rotate(old.as_ref(), new.as_ref(), &doc)
        .map_err(|_| Error::Corrupt)?;
    Ok(Some((
        Publish {
            epoch: epoch + 1,
            base: revision.to_string(),
            revision: (revision + 1).to_string(),
            digest: HEXLOWER.encode(&Sha256::digest(&rotated)),
        },
        STANDARD.encode(rotated),
    )))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    revision: String,
    digest: Option<String>,
    document: Option<String>,
}

impl Reply {
    fn verify(&self, q: &Queue) -> Result<(u64, Option<Vec<u8>>)> {
        let n = self.revision.parse::<u64>().map_err(|_| Error::Format)?;
        if n > i64::MAX as u64 || n.to_string() != self.revision {
            return Err(Error::Format);
        }
        if n < q.revision || (n == q.revision && self.digest != q.digest) {
            return Err(Error::Stale);
        }
        match (&self.document, &self.digest) {
            (None, None) if n == 0 => Ok((0, None)),
            (Some(doc), Some(hash)) if n > 0 && doc.len() <= 5592408 => {
                let bytes = STANDARD.decode(doc).map_err(|_| Error::Corrupt)?;
                if HEXLOWER.encode(&Sha256::digest(&bytes)) != *hash {
                    return Err(Error::Corrupt);
                }
                Ok((n, Some(bytes)))
            }
            _ => Err(Error::Corrupt),
        }
    }
}

// Uniquement le registre public signé et les enveloppes encore chiffrées.
// La clé d’époque est rouverte pour chaque synchronisation.
pub(in crate::cloud) struct CachedRegistry {
    scope: Scope,
    device: Id,
    journal: Journal,
}

impl CachedRegistry {
    pub(super) fn take(g: &Gateway<'_>) -> Self {
        Self {
            scope: g.scope,
            device: g.device.public.id,
            journal: g.journal.take(),
        }
    }

    fn verify(&self, g: &Gateway<'_>, now: u64) -> Result<State> {
        if self.scope != g.scope || self.device != g.device.public.id {
            return Err(Error::Denied);
        }
        let pin = g.client().pin()?.ok_or(Error::Denied)?;
        let state = self.journal.verify(g.scope, pin, now)?;
        if state.head != pin || state.active(&self.device)?.identity != g.device.public {
            return Err(Error::Stale);
        }
        Ok(state)
    }
}

pub(super) struct InitialPull {
    reply: Reply,
    conditional: bool,
}

fn pull(
    g: &Gateway<'_>,
    state: &State,
    local: &AppState,
    lock: u64,
    q: &Queue,
) -> Result<InitialPull> {
    let known = if q.revision > 0 && !q.joining && !q.dirty(local, lock)? {
        Some(Known {
            revision: q.revision.to_string(),
            digest: q.digest.clone().ok_or(Error::Storage)?,
        })
    } else {
        None
    };
    let conditional = known.is_some();
    let epoch = state.epoch;
    let reply = g.signed("pull", state.head, Pull { epoch, known }, None)?;
    Ok(InitialPull { reply, conditional })
}

pub(super) fn prepare(
    g: &Gateway<'_>,
    local: &AppState,
    lock: u64,
    queue: Option<&Queue>,
    cached: Option<CachedRegistry>,
    now: u64,
) -> Result<(State, Option<InitialPull>)> {
    let active = queue.filter(|q| !q.paused && !q.joining && q.revision > 0);
    if let (Some(q), Some(cache)) = (active, cached) {
        if let Ok(state) = cache.verify(g, now) {
            // La passerelle vérifie dans la transaction l’appareil, la tête
            // exacte et l’époque du pull signé avant de livrer le document.
            match pull(g, &state, local, lock, q) {
                Ok(first) => {
                    g.journal.replace(cache.journal);
                    return Ok((state, Some(first)));
                }
                // Tête modifiée ou accès refusé. Relire le registre entier
                // une seule fois, sans jamais rejouer une publication.
                Err(Error::Signature) => (),
                Err(e) => return Err(e),
            }
        }
    }
    g.refresh(now).map(|state| (state, None))
}

pub(super) fn run(
    g: &Gateway<'_>,
    state: &State,
    local: &AppState,
    lock: u64,
    mut q: Queue,
    mut first: Option<InitialPull>,
    notify: impl Fn(&str),
) -> Result<(u64, u64)> {
    if q.paused {
        return Err(Error::Denied);
    }
    q.administrator = state.active(&g.device.public.id)?.role == Role::Admin;
    let epoch = state.epoch;
    let key = g.client().open_current(&g.journal.borrow(), state)?;
    for _ in 0..3 {
        // Toujours relire, y compris si la publication précédente a perdu son accusé.
        let InitialPull { reply, conditional } = match first.take() {
            Some(initial) => initial,
            None => pull(g, state, local, lock, &q)?,
        };
        if conditional
            && reply.document.is_none()
            && reply.revision == q.revision.to_string()
            && reply.digest == q.digest
        {
            // Une édition pendant la requête impose une nouvelle lecture complète.
            if q.dirty(local, lock)? {
                continue;
            }
            q.last = std::time::UNIX_EPOCH
                .elapsed()
                .map_err(|_| Error::Invalid)?
                .as_secs();
            q.save(g)?;
            return Ok((q.last, q.revision));
        }
        let (revision, remote) = reply.verify(&q)?;
        if !q.joining && q.revision == 0 && revision != 0 && q.pending.is_none() {
            return Err(Error::Format);
        }
        if q.pending.is_some() && revision > q.revision && q.pending != reply.digest {
            notify("conflit");
        }
        if q.joining && revision == 0 {
            return Err(Error::Pending);
        }
        let context = SyncContext {
            project: g.scope.project,
            owner: g.scope.account,
            vault: g.scope.vault,
            epoch,
            revision,
        };
        let (space, changed, outgoing, stamp) = local
            .active_session(lock)
            .map_err(|_| Error::Denied)?
            .reconcile(
                context,
                key.as_ref(),
                remote.as_deref(),
                &q.space,
                q.joining,
            )
            .map_err(|e| match e {
                StoreError::Crypto => Error::Corrupt,
                StoreError::TooLarge => Error::Size,
                StoreError::InvalidVersion | StoreError::UnsupportedFormat => Error::Format,
                _ => Error::Storage,
            })?;
        if changed {
            notify("actualise")
        }
        q.space = space;
        q.joining = false;
        q.revision = revision;
        q.digest = reply.digest;
        if let Some(doc) = outgoing {
            let hash = HEXLOWER.encode(&Sha256::digest(&doc));
            q.pending = Some(hash.clone());
            q.save(g)?;
            let proposal = Publish {
                epoch,
                base: revision.to_string(),
                revision: (revision + 1).to_string(),
                digest: hash,
            };
            let result: Result<Reply> =
                g.signed("publish", state.head, proposal, Some(STANDARD.encode(doc)));
            match result {
                Err(Error::Conflict) => {
                    notify("conflit");
                    continue;
                }
                Err(Error::Network) => return Err(Error::Uncertain),
                Err(e) => return Err(e),
                Ok(ack)
                    if ack.revision == (revision + 1).to_string()
                        && ack.digest == q.pending
                        && ack.document.is_none() =>
                {
                    q.revision += 1;
                    q.digest = ack.digest;
                }
                Ok(_) => return Err(Error::Uncertain),
            }
        }
        q.pending = None;
        q.stamp = Some(stamp);
        q.last = std::time::UNIX_EPOCH
            .elapsed()
            .map_err(|_| Error::Invalid)?
            .as_secs();
        q.save(g)?;
        if local
            .active_session(lock)
            .map_err(|_| Error::Denied)?
            .sync_stamp()
            .map_err(|_| Error::Storage)?
            == stamp
        {
            return Ok((q.last, q.revision));
        }
        notify("attente");
    }
    Err(Error::Pending)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rollback_absence_substitution_et_empreinte_incorrecte() {
        let q = Queue {
            administrator: false,
            scope: Scope {
                project: [0; 16],
                account: [1; 16],
                vault: [2; 16],
            },
            space: "test".into(),
            joining: false,
            revision: 3,
            digest: Some("a".repeat(64)),
            stamp: None,
            pending: None,
            last: 0,
            paused: false,
        };
        let mut r = Reply {
            revision: "0".into(),
            digest: None,
            document: None,
        };
        assert_eq!(r.verify(&q), Err(Error::Stale));
        r.revision = "3".into();
        r.digest = Some("b".repeat(64));
        r.document = Some(STANDARD.encode([1, 2, 3]));
        assert_eq!(r.verify(&q), Err(Error::Stale));
        r.revision = "4".into();
        assert_eq!(r.verify(&q), Err(Error::Corrupt));
        r.revision = "04".into();
        assert_eq!(r.verify(&q), Err(Error::Format));
    }
}
