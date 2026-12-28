//! L’abonnement ne détient aucune clé d’appareil. Les réveils rejoignent
//! la même file Auth que la synchronisation manuelle.
mod socket;
#[cfg(test)]
pub(super) mod tests;

use super::{
    devices::{desktop::Report, CachedRegistry},
    Action, Cloud, Operation, Session, Status, Task, Tokens,
};
use rand::Rng;
use std::{sync::Arc, time::Duration};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;
use zeroize::Zeroizing;

struct Login {
    owner: String,
    session: String,
    jwt: Zeroizing<String>,
}

async fn submit(app: &AppHandle, lock: u64, operation: Operation) -> super::Reply {
    let task = Task {
        app: app.clone(),
        operation,
        lock,
    };
    app.state::<Cloud>()
        .execute("main", Action::Vault(task))
        .await
}

// Un seul consommateur. Les signaux arrivés pendant la lecture constituent
// au plus un autre lot. Seul un accusé durable peut faire avancer applied.
#[derive(Default)]
struct Reconcile {
    applied: Option<u64>,
    wanted: u64,
    probe: bool,
    local: bool,
}

impl Reconcile {
    fn hint(&mut self, revision: u64) -> bool {
        if self.applied.is_none_or(|n| revision <= n) || revision <= self.wanted {
            return false;
        }
        self.wanted = revision;
        true
    }

    fn pending(&self) -> bool {
        self.probe || self.local || self.wanted > 0
    }

    // None impose une lecture (abonnement ou reprise après erreur).
    // La cible 0 vérifie seulement s’il reste une mutation locale.
    fn take(&mut self) -> Option<u64> {
        self.local = false;
        let wanted = std::mem::take(&mut self.wanted);
        (!std::mem::take(&mut self.probe)).then_some(wanted)
    }

    fn confirm(&mut self, durable: u64) {
        self.applied = Some(durable);
        if self.wanted <= durable {
            self.wanted = 0;
        }
    }
}

#[derive(Default)]
struct State {
    login: Option<Arc<Login>>,
    lock: Option<u64>,
    queue: Reconcile,
    registry: Option<CachedRegistry>,
    // Un succès, une pause ou un refus rendent les reprises planifiées obsolètes.
    retry_epoch: u64,
    shutdown: bool,
}

impl State {
    fn ready(&self) -> bool {
        self.lock.is_some() && self.login.is_some() && self.queue.applied.is_some()
    }

    fn matches(&self, lock: u64, login: &Arc<Login>) -> bool {
        self.lock == Some(lock) && self.login.as_ref().is_some_and(|l| Arc::ptr_eq(l, login))
    }

    fn reset(&mut self) {
        self.registry = None;
        self.queue = Reconcile {
            probe: self.lock.is_some() && self.login.is_some(),
            ..Default::default()
        };
    }
}

#[derive(Clone)]
pub(crate) struct Control(watch::Sender<State>);

impl Control {
    pub(super) fn start(app: &AppHandle, key: String) -> Self {
        let control = Self(watch::channel(State::default()).0);
        app.manage(control.clone());
        let driver = control.clone();
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let mut end = driver.0.subscribe();
            tokio::select! {
                _ = end.wait_for(|s| s.shutdown) => (),
                _ = socket::listen(&driver, &app, &key) => (),
                _ = driver.pump(&app) => (),
            }
        });
        control
    }

    // Consultation locale hors du verrou. Le poste d’origine publie aussi
    // l’accès lorsqu’il reprend la synchronisation après une mise à jour.
    pub(crate) fn enrollment_owner(app: &AppHandle) -> Option<String> {
        let control = app.try_state::<Self>()?;
        let owner = control.0.borrow().login.as_ref().map(|l| l.owner.clone());
        let dir = app.path().app_local_data_dir().ok()?;
        super::devices::enrollment_owner(&dir, &super::Native, owner)
    }

    pub(crate) fn open(&self, lock: u64) {
        self.0.send_modify(|s| {
            s.lock = Some(lock);
            s.reset();
        });
    }

    pub(crate) fn close(&self) {
        self.0.send_modify(|s| {
            s.lock = None;
            s.reset();
        });
    }

    pub(crate) fn shutdown(&self) {
        self.0.send_modify(|s| {
            s.shutdown = true;
            s.login = None;
            s.reset();
        });
    }

    pub(crate) fn changed(&self) {
        self.0.send_if_modified(|s| {
            if s.ready() && !s.queue.local {
                s.queue.local = true;
                return true;
            }
            false
        });
    }

    pub(super) fn authenticate(&self, auth: Option<&Session>) {
        let verified = auth
            .filter(|a| !a.pending)
            .and_then(|a| Some((&a.tokens, a.verified_session()?)));
        self.0.send_if_modified(|s| {
            if s.shutdown {
                return false;
            }
            let Some((tokens, sid)) = verified else {
                if s.login.take().is_none() {
                    return false;
                }
                s.reset();
                return true;
            };
            let same = s
                .login
                .as_ref()
                .is_some_and(|l| l.session == sid && l.owner == tokens.user.id);
            if same
                && s.login
                    .as_ref()
                    .is_some_and(|l| *l.jwt == tokens.access_token)
            {
                return false;
            }
            s.login = Some(Arc::new(Login {
                owner: tokens.user.id.clone(),
                session: sid,
                jwt: Zeroizing::new(tokens.access_token.clone()),
            }));
            // Nouveau JWT, nouvelle autorisation complète, même si le SID reste stable.
            s.reset();
            true
        });
    }

    // Un seul travail Auth à la fois. Retirer le registre pendant le travail
    // et ne le restituer qu’après succès, dans le même déverrouillage et JWT.
    pub(super) fn replace_registry(
        &self,
        lock: u64,
        session: &str,
        tokens: &Tokens,
        next: Option<CachedRegistry>,
    ) -> Option<CachedRegistry> {
        let mut previous = None;
        self.0.send_if_modified(|s| {
            if s.lock == Some(lock)
                && s.login.as_ref().is_some_and(|l| {
                    l.session == session
                        && l.owner == tokens.user.id
                        && *l.jwt == tokens.access_token
                })
            {
                previous = std::mem::replace(&mut s.registry, next);
            }
            false // Aucun réveil du moteur pour une modification du cache.
        });
        previous
    }

    pub(super) fn observe(&self, lock: u64, report: &Report) {
        self.0.send_if_modified(|s| {
            if s.lock != Some(lock) || s.login.is_none() {
                return false;
            }
            if report.actif {
                if let Some(revision) = report.revision {
                    if report.etat == "termine" {
                        s.retry_epoch = s.retry_epoch.wrapping_add(1);
                    }
                    s.queue.confirm(revision);
                    return true;
                }
            }
            if matches!(
                report.etat,
                "acces"
                    | "session"
                    | "preuve"
                    | "ancienne"
                    | "corrompu"
                    | "incompatible"
                    | "erreur"
                    | "inactif"
                    | "suspendu"
                    | "inconnu"
                    | "trousseau_mac"
                    | "trousseau"
                    | "identite"
                    | "stockage"
                    | "taille"
            ) {
                s.retry_epoch = s.retry_epoch.wrapping_add(1);
                s.queue = Reconcile::default();
                s.registry = None;
                return true;
            }
            false
        });
    }

    async fn pump(&self, app: &AppHandle) {
        self.dispatch(
            |lock, operation| async move {
                let _ = app.emit_to("main", "auto-cloud", true);
                let result = submit(app, lock, operation).await;
                let _ = app.emit_to("main", "auto-cloud", false);
                result
            },
            |report| {
                let _ = app.emit_to("main", "rapport-cloud", report);
            },
        )
        .await;
    }

    async fn dispatch<F: std::future::Future<Output = super::Reply>>(
        &self,
        run: impl Fn(u64, Operation) -> F,
        notify: impl Fn(&Report),
    ) {
        let mut rx = self.0.subscribe();
        let mut attempts = 0;
        loop {
            let (lock, login) = {
                let Ok(s) = rx
                    .wait_for(|s| {
                        s.shutdown || (s.lock.is_some() && s.login.is_some() && s.queue.pending())
                    })
                    .await
                else {
                    return;
                };
                if s.shutdown {
                    return;
                }
                (s.lock.unwrap(), s.login.clone().unwrap())
            };
            // Partir au premier signal. Pendant la requête, la file regroupe
            // les éditions locales et ne conserve que la révision la plus récente.
            let mut work = None;
            self.0.send_modify(|s| {
                if s.matches(lock, &login) && s.queue.pending() {
                    work = Some((s.queue.take(), s.retry_epoch));
                }
            });
            let Some((cible, epoch)) = work else { continue };
            let result = run(
                lock,
                Operation::Automatique {
                    session: login.session.clone(),
                    cible,
                },
            )
            .await;
            if !self.0.borrow().matches(lock, &login) {
                attempts = 0;
                continue;
            }
            let (retry, offline) = match result {
                Ok(Status::Coffre(report)) => {
                    if report.actif && report.etat != "ignore" {
                        notify(&report);
                    }
                    (
                        report.actif
                            && matches!(
                                report.etat,
                                "hors_ligne"
                                    | "incertain"
                                    | "expire"
                                    | "attente"
                                    | "association_indisponible"
                            ),
                        matches!(report.etat, "hors_ligne" | "incertain"),
                    )
                }
                Err(_) => (true, false), // File occupée par une commande interactive.
                _ => (false, false),
            };
            if !retry {
                attempts = 0;
                continue;
            }
            let delay = backoff(attempts);
            attempts = attempts.saturating_add(1);
            // Même avec un WebSocket ouvert, HTTPS peut rester indisponible.
            // Dans ce cas, aucune autre révision ne garantit un nouveau réveil.
            if attempts > 3 && !offline {
                attempts = 0;
                continue;
            }
            let obsolete = |s: &State| !s.matches(lock, &login) || s.retry_epoch != epoch;
            tokio::select! {
                _ = rx.wait_for(|s| obsolete(s) || s.queue.pending()) => {
                    if obsolete(&self.0.borrow()) { attempts = 0; }
                },
                _ = tokio::time::sleep(delay) => self.0.send_modify(|s| {
                    if !obsolete(s) { s.queue.probe = true; }
                }),
            }
        }
    }
}

fn backoff(attempt: u32) -> Duration {
    let ceiling = (2000_u64 << attempt.min(5)).min(60_000);
    Duration::from_millis(rand::thread_rng().gen_range(ceiling / 2..=ceiling))
}
