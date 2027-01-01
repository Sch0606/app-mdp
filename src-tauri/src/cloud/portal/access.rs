//! Les mises à jour de la fiche du compte sont locales. Le portail ne reçoit
//! ni son contenu ni la clé d’une application d’authentification existante.
use super::{computers, Action, Cloud, Demand, Portal, Security, Status};
use crate::{cloud::Reply, store::ClaveChange};
use std::collections::VecDeque;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant, SystemTime};
use tauri::{async_runtime, AppHandle, Emitter, Manager};

const CLOSED: &str = "Ouvrez votre coffre dans Clave, puis réessayez.";
const EXPIRED: &str = "Lien expiré. Rouvrez le portail depuis Clave.";

pub(super) struct Local<'a> {
    pub captcha: Option<&'a str>,
    pub app: &'a AppHandle,
    pub preview: Option<&'a Cloud>,
    pub epoch: u64,
    pub id: u64,
}

impl Local<'_> {
    pub(super) fn current(&self) -> bool {
        self.app
            .state::<Portal>()
            .counter(self.preview.is_some())
            .load(Ordering::SeqCst)
            == self.id
    }
}

// Le portail ne choisit pas la fiche à modifier. L’adresse est celle de la session.
trait Account {
    fn submit(&self, action: Action) -> Reply;
    fn unlocked(&self) -> bool;
    fn save(&self, email: &str, change: &ClaveChange) -> Result<bool, String>;

    fn email(&self) -> Result<String, String> {
        match self.submit(Action::DesktopProfile)? {
            Status::ProfilLocal { email, .. } if crate::cloud::address(&email).is_ok() => Ok(email),
            _ => Err(EXPIRED.into()),
        }
    }
}

impl Account for Local<'_> {
    fn submit(&self, action: Action) -> Reply {
        if !self.current() || self.app.state::<crate::AppState>().epoch()? != self.epoch {
            return Err(EXPIRED.into());
        }
        let cloud = self
            .preview
            .unwrap_or_else(|| self.app.state::<Cloud>().inner());
        let captcha = self.captcha.filter(|_| !matches!(action, Action::DesktopProfile))
            .map(|token| zeroize::Zeroizing::new(token.to_owned()));
        async_runtime::block_on(cloud.submit_with_captcha(action, captcha))
    }

    fn unlocked(&self) -> bool {
        self.current()
            && self
                .app
                .state::<crate::AppState>()
                .active_session(self.epoch)
                .is_ok()
    }

    fn save(&self, email: &str, change: &ClaveChange) -> Result<bool, String> {
        let state = self.app.state::<crate::AppState>();
        let store = state.active_session(self.epoch).map_err(|_| CLOSED)?;
        if !self.current() {
            return Err(EXPIRED.into());
        }
        let result = store.save_clave_access(email, change);
        drop(store);
        let event = match &result {
            Ok(false) => return result,
            Ok(true) if matches!(change, ClaveChange::Create(_)) => "inscription",
            Ok(true) => "acces-clave",
            Err(_) => "acces-clave-indisponible",
        };
        let _ = self.app.emit_to("main", "vault-changed", event);
        result
    }
}

struct Pending {
    email: String,
    change: ClaveChange,
    start: Instant,
    wall: SystemTime,
}

impl Pending {
    fn new(email: String, change: ClaveChange) -> Self {
        Self {
            email,
            change,
            start: Instant::now(),
            wall: SystemTime::now(),
        }
    }

    fn expired(&self) -> bool {
        let limit = Duration::from_secs(600);
        self.start.elapsed() >= limit || self.wall.elapsed().map_or(true, |age| age >= limit)
    }
}

#[derive(Default)]
pub(super) struct Transfer {
    signup: Option<Pending>,
    recovery: Option<String>,
    deferred: VecDeque<Pending>,
}

impl Transfer {
    pub(super) fn run(&mut self, local: &Local<'_>, demand: Demand) -> Reply {
        if let Demand::Computers(change) = demand {
            // La liste du bureau peut appartenir à un autre compte.
            if local.preview.is_some() {
                return Ok(Status::Ordinateurs {
                    etat: "indisponible",
                    liste: vec![],
                });
            }
            return computers(local.app, local.epoch, change);
        }
        self.handle(local, demand)
    }

    fn handle(&mut self, local: &impl Account, demand: Demand) -> Reply {
        match demand {
            Demand::Register(email, password) => {
                *self = Self::default();
                let reply = local.submit(Action::SignUp(email.clone(), password.clone()))?;
                if reply == Status::Confirmation {
                    self.signup = Some(Pending::new(
                        email.trim().into(),
                        ClaveChange::Create(password),
                    ));
                }
                Ok(reply)
            }
            Demand::Account(Action::Verify(email, code)) => {
                let status = local.submit(Action::Verify(email.clone(), code))?;
                let Some(item) = self.signup.take() else {
                    return Ok(status);
                };
                if !connected(&status) {
                    return Ok(status);
                }
                let saved = match local.email() {
                    Ok(confirmed)
                        if !item.expired()
                            && confirmed.eq_ignore_ascii_case(email.trim())
                            && confirmed.eq_ignore_ascii_case(&item.email) =>
                    {
                        self.apply(local, confirmed, item.change)
                    }
                    _ => "indisponible",
                };
                Ok(Status::Inscription {
                    session: Box::new(status),
                    acces: saved,
                })
            }
            Demand::Account(Action::Security(action)) => self.security(local, action),
            Demand::Account(action) => {
                if matches!(action, Action::SignUp(..) | Action::SignOut) {
                    *self = Self::default();
                } else if let Action::SignIn(email, _) = &action {
                    self.signup = None;
                    self.recovery = None;
                    self.deferred
                        .retain(|p| p.email.eq_ignore_ascii_case(email.trim()));
                }
                local.submit(action)
            }
            Demand::Computers(_) => unreachable!(),
        }
    }

    fn security(&mut self, local: &impl Account, action: Security) -> Reply {
        // Garder l’adresse d’origine : après la seconde confirmation, la
        // session contient déjà la nouvelle adresse. Aucun verrou pendant Auth.
        let submit = |action| local.submit(Action::Security(action));
        let (status, email, change) = match action {
            Security::ChangePassword { proof, next } => {
                let email = local.email()?;
                let status = submit(Security::ChangePassword {
                    proof,
                    next: next.clone(),
                })?;
                let update = connected(&status).then_some(ClaveChange::Password(next));
                (status, email, update)
            }
            Security::ConfirmAddress(code) => {
                let email = local.email()?;
                let status = submit(Security::ConfirmAddress(code))?;
                let update = match &status {
                    Status::AdresseModifiee { email } => Some(ClaveChange::Email(email.clone())),
                    _ => None,
                };
                (status, email, update)
            }
            Security::Disable(proof) => {
                let email = local.email()?;
                let status = submit(Security::Disable(proof))?;
                let update = connected(&status).then_some(ClaveChange::DisableTotp);
                (status, email, update)
            }
            Security::Recover(email) => {
                let status = submit(Security::Recover(email.clone()))?;
                if status == Status::CodeRecuperation {
                    self.recovery = Some(email.trim().to_lowercase());
                }
                return Ok(status);
            }
            Security::Password(next) => {
                // Auth vérifie l’adresse du défi de récupération avant la 2FA.
                // La session est fermée dès la réinitialisation.
                let status = submit(Security::Password(next.clone()))?;
                if matches!(
                    status,
                    Status::MotDePasseModifie | Status::RevocationIncertaine
                ) {
                    if let Some(email) = self.recovery.take() {
                        self.apply(local, email, ClaveChange::Password(next));
                    }
                }
                return Ok(status);
            }
            Security::Cancel => {
                self.signup = None;
                self.recovery = None;
                return submit(Security::Cancel);
            }
            other => return submit(other),
        };
        // Une erreur d’écriture locale ne doit pas faire rejouer une action
        // qui a déjà abouti sur le compte.
        if let Some(change) = change {
            self.apply(local, email, change);
        }
        Ok(status)
    }

    fn apply(&mut self, local: &impl Account, email: String, change: ClaveChange) -> &'static str {
        if !self.deferred.is_empty() || !local.unlocked() {
            self.deferred.push_back(Pending::new(email, change));
            return "en_attente";
        }
        match local.save(&email, &change) {
            Ok(true) => "enregistre",
            Ok(false) => "conserve",
            Err(_) => "indisponible",
        }
    }

    // Premier lancement ou récupération : ne conserver que les modifications
    // confirmées, dans l’ordre et pour la durée de vie de ce portail.
    fn finish(&mut self, local: &impl Account) -> bool {
        if self.signup.as_ref().is_some_and(Pending::expired) {
            self.signup = None;
        }
        while let Some(item) = self.deferred.front() {
            if item.expired() {
                self.deferred.clear();
                break;
            }
            if !local.unlocked() {
                return true;
            }
            if local.save(&item.email, &item.change).is_err() {
                self.deferred.clear();
                break;
            }
            self.deferred.pop_front();
        }
        false
    }

    pub(super) fn waiting(&mut self, local: &Local<'_>) -> bool {
        self.finish(local)
    }
}

fn connected(status: &Status) -> bool {
    matches!(
        status,
        Status::Connecte
            | Status::ConnectePersistant
            | Status::ConnecteARenforcer
            | Status::ConnecteTemporaire
            | Status::ConnecteNettoyageEnAttente
    )
}

#[cfg(test)]
mod tests;
