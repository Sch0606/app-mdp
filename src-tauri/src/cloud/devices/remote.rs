//! Contrat de raccordement, sans transport ni identifiant de session.
//! L’appelant serveur déduit le périmètre et le signataire de preuves vérifiées.
//! Aucune construction de compte, de premier administrateur ou de récupération.
use super::protocol::Challenge;
use super::registry::*;
use super::*;

/// Le contrat de preuve fraîche est défini dans clave-gateway/protocol.js.
/// Le transport natif reste à raccorder après revue des deux extrémités.
#[allow(dead_code)] // Aucun transport avant validation du protocole de session.
pub(super) trait RemoteRegistry {
    fn history(&self, scope: Scope, since: Head) -> Result<Vec<Entry>>;
    fn distribution(&self, scope: Scope, at: Head) -> Result<Batch>;
    fn submit(&self, scope: Scope, proposal: Proposal) -> Result<Head>;
}

/// Grant transporte aussi le défi signé. Revoke impose une rotation indivisible.
/// Le rôle appartient au profil signé de Request, jamais à un paramètre de Grant.
#[derive(Clone)]
pub(super) struct Proposal {
    pub entry: Entry,
    pub distribution: Option<Batch>,
    pub challenge: Option<Challenge>,
}

/// Objet interne non désérialisable. La transaction doit encore comparer le
/// parent, l’heure, les droits et l’ensemble des destinataires sous verrou.
pub(super) struct Verified {
    pub scope: Scope,
    pub proposal: Proposal,
    pub next: Head,
}

impl Proposal {
    /// Réutilise les vérifications v1 sur une copie de la tête connue du service.
    /// Aucune clé privée nécessaire. Le secret du défi reste chez les deux pairs.
    pub fn verify(self, scope: Scope, signer: Id, current: &Journal, now: u64) -> Result<Verified> {
        let c = &self.entry.change;
        if c.actor != signer || matches!(c.action, Action::Create(_)) {
            return Err(Error::Denied);
        }
        if c.at > now || now - c.at >= LIFETIME {
            return Err(Error::Expired);
        }
        let state = current.verify_history(scope, c.parent, now)?;
        if state.head != c.parent {
            return Err(Error::Stale);
        }
        match (&c.action, &self.challenge) {
            (Action::Grant(proof), Some(challenge)) => {
                state.pending(&proof.candidate, now)?;
                if challenge.head != c.parent
                    || challenge.admin != signer
                    || challenge.candidate != proof.candidate
                    || challenge.envelope.kem.len() != 1088
                    || challenge.envelope.ciphertext.len() != 48
                {
                    return Err(Error::Invalid);
                }
                let context = (scope, c.parent, signer, proof.candidate);
                let fingerprint = digest("comparison", &(context, &challenge.envelope))?;
                if proof.challenge != fingerprint {
                    return Err(Error::Invalid);
                }
                state
                    .admin(&signer)?
                    .verify("challenge", &fingerprint, &challenge.signature)?;
            }
            (Action::Grant(_), None) | (_, Some(_)) => return Err(Error::Invalid),
            (Action::Refuse(target), None) => {
                state.pending(target, now)?;
            }
            (Action::Request { nonce, .. }, None)
                if current.entries.iter().any(|e| {
                    matches!(&e.change.action, Action::Request { nonce: old, .. } if old == nonce)
                }) =>
            {
                return Err(Error::Stale);
            }
            _ => {}
        }
        if self.entry.batch.is_some() != self.distribution.is_some() {
            return Err(Error::Invalid);
        }
        let mut candidate = Journal {
            entries: current.entries.clone(),
            envelopes: Vec::new(),
        };
        candidate.entries.push(self.entry.clone());
        if let Some(batch) = &self.distribution {
            if batch
                .iter()
                .any(|(_, e)| e.kem.len() != 1088 || e.ciphertext.len() != 48)
            {
                return Err(Error::Invalid);
            }
            candidate.envelopes = batch.clone();
        }
        let next = if self.distribution.is_some() {
            candidate.verify(scope, c.parent, now)?
        } else {
            candidate.verify_history(scope, c.parent, now)?
        }
        .head;
        Ok(Verified {
            scope,
            proposal: self,
            next,
        })
    }
}
