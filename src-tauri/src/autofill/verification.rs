//! Vérification d’identité exigée avant de servir un compte au navigateur.
//! Un accord vaut pour une seule session de remplissage : le verrouillage,
//! la désactivation ou le changement de code le révoquent.
use std::time::{Duration, Instant, SystemTime};

/// Couvre une connexion en plusieurs écrans sans redemander à chaque champ.
const GRANT_TTL: Duration = Duration::from_secs(300);
const PENDING_TTL: Duration = Duration::from_secs(120);

/// Les deux horloges : l’une peut s’arrêter en veille, l’autre être modifiée.
#[derive(Clone, Copy)]
struct Moment(Instant, SystemTime);

impl Moment {
    fn now() -> Self {
        Self(Instant::now(), SystemTime::now())
    }

    fn within(&self, limit: Duration) -> bool {
        self.0.elapsed() < limit && self.1.elapsed().is_ok_and(|age| age < limit)
    }
}

#[derive(Default)]
enum Phase {
    #[default]
    Refused,
    Pending(Moment),
    Granted(Moment),
}

#[derive(Default)]
pub(super) struct Verification {
    id: u32,
    session: String,
    phase: Phase,
}

impl Verification {
    pub(super) fn granted(&self, session: &str) -> bool {
        self.session == session
            && matches!(&self.phase, Phase::Granted(since) if since.within(GRANT_TTL))
    }

    fn pending(&self, session: &str) -> bool {
        self.session == session
            && matches!(&self.phase, Phase::Pending(since) if since.within(PENDING_TTL))
    }

    /// Numéro de la nouvelle demande, ou `None` si aucune invite n’est à ouvrir.
    pub(super) fn begin(&mut self, session: &str) -> Option<u32> {
        if self.granted(session) || self.pending(session) {
            return None;
        }
        self.id = self.id.wrapping_add(1);
        self.session = session.to_owned();
        self.phase = Phase::Pending(Moment::now());
        Some(self.id)
    }

    pub(super) fn awaiting(&self, id: u32, session: &str) -> bool {
        self.id == id && self.pending(session)
    }

    pub(super) fn finish(&mut self, id: u32, session: &str, confirmed: bool) -> bool {
        if !self.awaiting(id, session) {
            return false;
        }
        self.phase = if confirmed {
            Phase::Granted(Moment::now())
        } else {
            Phase::Refused
        };
        true
    }

    pub(super) fn refuse(&mut self, session: &str) -> bool {
        self.finish(self.id, session, false)
    }

    pub(super) fn state(&self, session: &str) -> &'static str {
        if self.granted(session) {
            "verified"
        } else if self.pending(session) {
            "pending"
        } else {
            "refused"
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_grant_belongs_to_one_request_one_session_and_expires() {
        let mut check = Verification::default();
        assert!(!check.granted(""));
        let id = check.begin("a").unwrap();
        // Une seule invite à la fois.
        assert!(check.begin("a").is_none());
        assert_eq!(check.state("a"), "pending");
        assert!(!check.finish(id + 1, "a", true));
        assert!(!check.finish(id, "b", true));
        assert!(check.finish(id, "a", true));
        assert!(check.granted("a") && !check.granted("b"));
        assert!(check.begin("a").is_none());

        check.phase = Phase::Granted(Moment(Instant::now(), SystemTime::now() - GRANT_TTL));
        assert!(!check.granted("a"));
        assert!(check.begin("a").is_some());
    }

    #[test]
    fn a_refused_or_expired_request_cannot_be_confirmed_later() {
        let mut check = Verification::default();
        let id = check.begin("a").unwrap();
        assert!(check.finish(id, "a", false));
        assert_eq!(check.state("a"), "refused");
        assert!(!check.finish(id, "a", true));

        let id = check.begin("a").unwrap();
        check.phase = Phase::Pending(Moment(Instant::now(), SystemTime::now() - PENDING_TTL));
        assert!(!check.finish(id, "a", true));
        assert!(!check.granted("a"));
    }
}
