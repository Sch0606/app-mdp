//! Session Auth indépendante du magasin local. Identité d’installation distincte.
mod config;
pub(crate) mod devices;
pub(crate) mod extension;
mod mfa;
mod photo;
pub(crate) mod portal;
mod realtime;
pub(crate) use realtime::Control;
mod storage;
mod transport;

pub(crate) use devices::desktop::{enabled as sync_enabled, Operation, Task};
pub(crate) use mfa::{Proof, Security};
use serde::{Deserialize, Serialize};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender};
use std::time::{Duration, Instant, SystemTime};
use storage::{Native, Record, Storage};
use tauri::{async_runtime, Emitter};
use transport::{post, Body, Endpoint, Error, Supabase, Transport};
use zeroize::{Zeroize, Zeroizing};

pub(crate) enum Action {
    Vault(Task),
    Status,
    Profile,
    DesktopProfile,
    Photo {
        reference: String,
        photo: String,
        restaurer: bool,
    },
    SyncStatus,
    SignUp(String, Zeroizing<String>),
    SignIn(String, Zeroizing<String>),
    Verify(String, Zeroizing<String>),
    Resend(String),
    Delete(String, Zeroizing<String>),
    SignOut,
    Security(Security),
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Status {
    Inscription {
        session: Box<Status>,
        acces: &'static str,
    },
    Profil {
        email: String,
        // null tant que le profil n’est pas chargé, "" pour une photo retirée.
        photo: Option<String>,
    },
    ProfilLocal {
        email: String,
        reference: String,
    },
    Coffre(devices::desktop::Report),
    Ordinateurs {
        etat: &'static str,
        liste: Vec<devices::desktop::Computer>,
    },
    Pret,
    Actif,
    Suspendu,
    Indisponible,
    CodeEnvoye,
    FacteurRequis,
    ReconnexionRequise,
    NonConfigure,
    Deconnecte,
    Confirmation,
    Connecte,
    ConnecteARenforcer,
    ConnectePersistant,
    ConnecteTemporaire,
    ConnecteNettoyageEnAttente,
    DeconnecteNettoyageEnAttente,
    RepriseBloquee,
    EffacementIncomplet,
    EnAttente,
    Expire,
    DeconnecteLocalement,
    CodeRecuperation,
    CodeAdresseActuelle,
    CodeNouvelleAdresse,
    AdresseModifiee {
        email: String,
    },
    TotpRecuperation(Vec<mfa::Device>),
    TotpConnexion(Vec<mfa::Device>),
    NouveauMotDePasse,
    MotDePasseModifie,
    RevocationIncertaine,
    ModificationIncertaine,
    SansFacteur,
    Appareils(Vec<mfa::Device>),
    Association(mfa::DisplaySecret),
    Uri(mfa::DisplaySecret),
}

pub(crate) type Reply = Result<Status, String>;
type Job = (Action, Option<Zeroizing<String>>, async_runtime::Sender<Reply>);

pub(crate) struct Cloud(Option<SyncSender<Job>>);

impl Cloud {
    pub(crate) fn unconfigured() -> Self {
        Self(None)
    }

    fn client(dir: Option<std::path::PathBuf>) -> Option<Supabase> {
        let mut client = Supabase::configured(
            std::env::var_os("CLAVE_SUPABASE_PUBLISHABLE_KEY"),
            env!("CLAVE_COMPILED_PUBLISHABLE_KEY"),
        )?;
        client.dir = dir;
        Some(client)
    }

    pub fn from_environment(dir: Option<std::path::PathBuf>, app: &tauri::AppHandle) -> Self {
        let Some(client) = Self::client(dir.clone()) else {
            return Self::unconfigured();
        };
        let live = sync_enabled().then(|| Control::start(app, client.key.clone()));
        let app = app.clone();
        Self::worker(
            client,
            dir.map(|path| Storage::new(path, Native)),
            live,
            move |status| {
                let _ = app.emit_to("main", "compte-cloud", status);
            },
        )
    }

    #[cfg(test)]
    fn start(client: impl Transport + Send + 'static, storage: Option<Storage>) -> Self {
        Self::worker(client, storage, None, |_| {})
    }

    fn worker(
        mut client: impl Transport + Send + 'static,
        storage: Option<Storage>,
        live: Option<Control>,
        notify: impl Fn(&Status) + Send + 'static,
    ) -> Self {
        let (sender, receiver) = mpsc::sync_channel::<Job>(1);
        // Une seule file pour éviter les renouvellements concurrents et
        // empêcher une reprise après déconnexion.
        async_runtime::spawn_blocking(move || {
            let mut auth = Auth::restore(storage);
            auth.refresh_if_due(&mut client);
            let mut last = auth.status();
            let mut factors_changed = false;
            loop {
                if let Some(live) = &live {
                    live.authenticate(auth.session.as_ref());
                }
                // Même une expiration sans navigateur doit mettre l’écran à jour.
                // Seul le statut public circule, jamais le contenu d’une réponse.
                let status = auth.status();
                if last != status || factors_changed {
                    notify(&status);
                    last = status;
                    factors_changed = false;
                }
                // La session Auth et la confiance du registre restent indépendantes.
                // Jamais de preuve avec la session transitoire de récupération.
                auth.bootstrap(&mut client);
                let job = if auth.session.is_some()
                    || auth.restoring.is_some()
                    || auth.flow.is_some()
                    || !auth.resend.is_empty()
                {
                    receiver.recv_timeout(Duration::from_secs(15))
                } else {
                    receiver.recv().map_err(|_| RecvTimeoutError::Disconnected)
                };
                match job {
                    Ok((action, captcha, reply)) => {
                        let lock = match &action {
                            Action::Vault(task) => Some(task.lock),
                            Action::SignOut => {
                                if let Some(live) = &live {
                                    live.authenticate(None);
                                }
                                None
                            }
                            _ => None,
                        };
                        let factor = matches!(
                            action,
                            Action::Security(
                                Security::Activate(_)
                                    | Security::Remove { .. }
                                    | Security::Disable(_)
                                    | Security::ConfirmAddress(_)
                                    | Security::ChangePassword { .. }
                            )
                        );
                        client.replace_captcha(captcha);
                        let result = auth.handle(&mut client, action).map_err(Error::message);
                        // Même un refus local ou une étape sans requête consomme la preuve.
                        client.replace_captcha(None);
                        factors_changed = factor && result.is_ok();
                        if let Some(live) = &live {
                            live.authenticate(auth.session.as_ref());
                            if let (Some(lock), Ok(Status::Coffre(report))) = (lock, &result) {
                                live.observe(lock, report);
                            }
                        }
                        let _ = reply.try_send(result);
                        client.dispatch_recovery();
                    }
                    Err(RecvTimeoutError::Timeout) => (),
                    Err(RecvTimeoutError::Disconnected) => {
                        auth.cancel_flow(&mut client);
                        break;
                    }
                }
                auth.refresh_if_due(&mut client);
            }
        });
        Self(Some(sender))
    }

    pub async fn execute(&self, label: &str, action: Action) -> Reply {
        crate::vault_view::main_only(label)?;
        if self.0.is_some() && portal::turnstile::enabled()
            && matches!(&action, Action::Delete(..) | Action::Vault(Task { operation: Operation::CodeEmail, .. }))
        {
            // La WebView du coffre n’exécute aucun script tiers.
            let token = async_runtime::spawn_blocking(portal::turnstile::desktop)
                .await.map_err(|_| Error::Captcha.message())??;
            return self.submit_with_captcha(action, Some(token)).await;
        }
        self.submit(action).await
    }

    async fn submit(&self, action: Action) -> Reply {
        self.submit_with_captcha(action, None).await
    }

    async fn submit_with_captcha(&self, action: Action, captcha: Option<Zeroizing<String>>) -> Reply {
        let Some(queue) = &self.0 else {
            return Ok(Status::NonConfigure);
        };
        let (reply, mut receiver) = async_runtime::channel(1);
        queue
            .try_send((action, captcha, reply))
            .map_err(|_| "Compte occupé. Réessayez dans un instant.")?;
        receiver.recv().await.ok_or("Session Cloud interrompue.")?
    }
}

#[derive(Deserialize)]
struct Identity {
    id: String,
    email: Option<String>,
    new_email: Option<String>,
    factors: Option<Vec<mfa::Factor>>,
    email_confirmed_at: Option<String>,
    is_anonymous: bool,
}

// Aucun de ces types ne peut être sérialisé vers l’interface.
#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
    user: Identity,
    // Supabase peut accepter un ancien mot de passe et conseiller de le changer.
    // Ne jamais transmettre son message brut à l’interface.
    weak_password: Option<serde::de::IgnoredAny>,
}

impl Drop for Tokens {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
    }
}

struct Session {
    tokens: Tokens,
    next: Instant,
    wall: SystemTime,
    email_verified: bool,
    pending: bool,
}

impl Session {
    fn account_request(&self, client: &mut impl Transport, action: &str, value: &str) -> Result<(), Error> {
        #[derive(Serialize)]
        struct Request<'a> {
            action: &'a str,
            value: &'a str,
            #[serde(rename = "captchaToken", skip_serializing_if = "Option::is_none")]
            captcha: Option<&'a str>,
        }
        let proof = matches!(action, "send" | "delete").then(|| client.replace_captcha(None)).flatten();
        let captcha = proof.as_ref().map(|token| token.as_str());
        let bytes = client.request(
            Endpoint::Account,
            serde_json::to_vec(&Request { action, value, captcha }).map_err(|_| Error::InvalidResponse)?,
            Some(&self.tokens.access_token),
        )?;
        if bytes.as_slice() != b"true" {
            return Err(Error::InvalidResponse);
        }
        Ok(())
    }

    fn refresh_due(&self) -> bool {
        // L’horloge murale couvre aussi la sortie de veille.
        Instant::now() >= self.next || SystemTime::now() >= self.wall
    }

    fn parse(bytes: &[u8]) -> Result<Self, Error> {
        let tokens: Tokens = serde_json::from_slice(bytes).map_err(|_| Error::InvalidResponse)?;
        if tokens.user.is_anonymous
            || tokens.user.id.is_empty()
            || tokens
                .user
                .email_confirmed_at
                .as_deref()
                .is_none_or(str::is_empty)
            || tokens.access_token.is_empty()
            || tokens.refresh_token.is_empty()
            || !(60..=604800).contains(&tokens.expires_in)
        {
            return Err(Error::InvalidResponse);
        }
        let delay = Duration::from_secs(tokens.expires_in - 60.min(tokens.expires_in / 3));
        Ok(Self {
            tokens,
            next: Instant::now() + delay,
            wall: SystemTime::now() + delay,
            email_verified: false,
            pending: false,
        })
    }

    fn logout(&self, client: &mut impl Transport) -> Result<(), Error> {
        client.request(
            Endpoint::SignOut,
            b"{}".to_vec(),
            Some(&self.tokens.access_token),
        )?;
        Ok(())
    }
}

#[derive(Default)]
struct Auth {
    photo: Option<photo::Cache>,
    approval: Option<devices::desktop::Pending>,
    pairing: Option<devices::desktop::Pairing>,
    session: Option<Session>,
    // Jamais consulté par remember() ou par la rotation des jetons.
    flow: Option<mfa::Flow>,
    resend: std::collections::HashMap<String, Instant>,
    expired: bool,
    storage: Option<Storage>,
    persistence: Persistence,
    restoring: Option<(Record, Instant)>,
    // Rotation reçue, mais facteurs encore inconnus. Jamais utilisée pour la synchronisation.
    pending_profile: Option<Session>,
}

#[derive(Default, PartialEq, Eq)]
enum Persistence {
    #[default]
    Memory,
    Saved,
    Failed,
    Blocked,
    // Marqueur de reprise désactivé, entrée du trousseau à effacer.
    Deferred,
    Cleanup,
}

fn validate_cloud_password(password: &str, signup: bool) -> Result<(), Error> {
    // Auth compte les points de code au minimum, mais borne la taille en octets UTF-8.
    // Conserver les espaces et la représentation exacte lors de l’envoi.
    if signup {
        if password.len() > 72 {
            return Err(Error::PasswordTooLong);
        }
        if password.chars().count() < 12
            || password.trim().is_empty()
            || password.contains(['\n', '\r'])
        {
            return Err(Error::InvalidNewPassword);
        }
        if crate::store::PasswordStore::common_password(password.trim()) {
            return Err(Error::WeakPassword);
        }
    } else if password.is_empty() || password.len() > 4096 {
        // Ne pas appliquer les nouvelles règles d’inscription aux comptes existants.
        return Err(Error::InvalidCredentials);
    }
    Ok(())
}

fn address(email: &str) -> Result<&str, Error> {
    let email = email.trim();
    if email.len() > 254
        || !email.contains('@')
        || email.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(Error::InvalidCredentials);
    }
    Ok(email)
}

impl Auth {
    fn bootstrap(&self, client: &mut impl Transport) {
        if let Some(session) = self.session.as_ref().filter(|s| !s.pending) {
            if let Some(id) = session.verified_session() {
                client.bootstrap(&session.tokens, &id);
            }
        }
    }

    fn restore(storage: Option<Storage>) -> Self {
        let mut auth = Self {
            storage,
            ..Self::default()
        };
        if let Some(store) = &mut auth.storage {
            match store.load() {
                Ok(Some(record)) => {
                    auth.restoring = Some((record, Instant::now()));
                    auth.persistence = Persistence::Saved;
                }
                Ok(None) if store.enabled() => auth.expire(),
                Ok(None) => (),
                Err(()) => auth.persistence = Persistence::Blocked,
            }
        }
        auth
    }

    fn forget(&mut self) {
        // Au redémarrage, une rotation interrompue a déjà un emplacement natif
        // alors qu’aucune session n’a été acceptée en mémoire.
        if let Some(store) = &mut self.storage {
            if (store.enabled()
                || matches!(
                    self.persistence,
                    Persistence::Blocked | Persistence::Cleanup
                ))
                && store.clear().is_err()
            {
                self.persistence = if store.cleanup_pending() {
                    Persistence::Deferred
                } else {
                    Persistence::Cleanup
                };
                return;
            }
        }
        self.persistence = Persistence::Memory;
    }

    fn expire(&mut self) {
        self.photo = None;
        self.pairing = None;
        self.approval = None;
        self.session = None;
        self.restoring = None;
        self.pending_profile = None;
        self.expired = true;
        self.forget();
    }

    // Uniquement après confirmation du compte et, s’il existe, du second facteur.
    // Les sessions intermédiaires de récupération restent dans flow.
    fn complete_login(&mut self, session: Session) -> Status {
        self.session = Some(session);
        if self.storage.is_some() {
            self.remember();
        }
        self.status()
    }

    fn remember(&mut self) {
        // Tant que l’ancien emplacement n’est pas nettoyé, toute nouvelle
        // session reste en mémoire. Ne jamais réactiver le marqueur en attente.
        if self.persistence == Persistence::Deferred {
            return;
        }
        let Some(current) = &self.session else { return };
        self.persistence = Persistence::Failed;
        if let Some(store) = &mut self.storage {
            let tokens = &current.tokens;
            if store.save(&tokens.user.id, &tokens.refresh_token).is_ok() {
                self.persistence = Persistence::Saved;
            } else if store.enabled() {
                self.forget();
                if self.persistence == Persistence::Memory {
                    self.persistence = Persistence::Failed;
                }
            }
        }
    }

    fn status(&self) -> Status {
        if self.persistence == Persistence::Cleanup {
            return Status::EffacementIncomplet;
        }
        if self.persistence == Persistence::Blocked {
            return Status::RepriseBloquee;
        }
        if self.restoring.is_some() {
            return Status::EnAttente;
        }
        match &self.session {
            Some(s) if s.pending => Status::EnAttente,
            Some(_) if self.persistence == Persistence::Deferred => {
                Status::ConnecteNettoyageEnAttente
            }
            Some(_) if self.persistence == Persistence::Failed => Status::ConnecteTemporaire,
            Some(s) if s.tokens.weak_password.is_some() => Status::ConnecteARenforcer,
            Some(_) if self.persistence == Persistence::Saved => Status::ConnectePersistant,
            Some(_) => Status::Connecte,
            None if self.persistence == Persistence::Deferred => {
                Status::DeconnecteNettoyageEnAttente
            }
            None if self.expired => Status::Expire,
            None => Status::Deconnecte,
        }
    }

    fn handle(&mut self, client: &mut impl Transport, action: Action) -> Result<Status, Error> {
        // Au réveil, une commande peut arriver avant le contrôle périodique.
        // L’annulation et la déconnexion restent possibles même pendant une panne.
        let closing = matches!(action, Action::SignOut | Action::Security(Security::Cancel));
        if self.session.is_some() && !closing {
            self.refresh_if_due(client);
        } else {
            self.expire_flow(client);
        }
        let signup = matches!(action, Action::SignUp(..));
        let result = match action {
            Action::Status => return Ok(self.status()),
            Action::Profile | Action::DesktopProfile | Action::Photo { .. } => {
                return self.profile(client, action);
            }
            _ if !closing
                && (self.restoring.is_some()
                    || self.session.as_ref().is_some_and(|s| s.pending)
                    || matches!(
                        self.persistence,
                        Persistence::Blocked | Persistence::Cleanup
                    )) =>
            {
                return Ok(self.status())
            }
            Action::SyncStatus => {
                let Some(session) = self.session.as_ref().filter(|s| !s.pending) else {
                    return Ok(self.status());
                };
                return Ok(if !sync_enabled() {
                    Status::NonConfigure
                } else if session.verified_session().is_some() {
                    self.storage.as_ref().map_or(Status::Pret, |store| {
                        store.sync_status(&session.tokens.user.id)
                    })
                } else if !session.tokens.user.protected() && session.sync_session(true).is_some() {
                    Status::FacteurRequis
                } else {
                    Status::ReconnexionRequise
                });
            }
            Action::Delete(email, password) => {
                let session = self.session.as_ref().filter(|s| !s.pending).ok_or(Error::Revoked)?;
                if password.is_empty() || session.tokens.user.email.as_ref() != Some(&email) {
                    return Err(Error::InvalidCredentials);
                }
                session.account_request(client, "delete", &password)?;
                self.expire();
                self.expired = false;
                return Ok(self.status());
            }
            Action::SignOut => {
                self.photo = None;
                self.approval = None;
                self.pairing = None;
                self.cancel_flow(client);
                self.expired = false;
                let unconfirmed = self.restoring.take().is_some()
                    || matches!(
                        self.persistence,
                        Persistence::Blocked | Persistence::Cleanup | Persistence::Deferred
                    );
                let session = self.pending_profile.take().or(self.session.take());
                self.forget();
                let revoked = session.map(|s| s.logout(client)).transpose();
                return Ok(
                    if matches!(
                        self.persistence,
                        Persistence::Cleanup | Persistence::Deferred
                    ) {
                        self.status()
                    } else if revoked.is_ok() && !unconfirmed {
                        Status::Deconnecte
                    } else {
                        Status::DeconnecteLocalement
                    },
                );
            }
            Action::Vault(_) if self.session.is_none() => return Ok(self.status()),
            Action::Vault(mut task) => {
                let session = self.session.as_mut().filter(|s| !s.pending).ok_or(Error::Revoked)?;
                if matches!(task.operation, Operation::CodeEmail) {
                    if session.tokens.user.protected() {
                        return Err(Error::InsufficientAssurance);
                    }
                    session.account_request(client, "send", "")?;
                    return Ok(Status::CodeEnvoye);
                }
                if matches!(&task.operation, Operation::ValiderAssociation(i) if i.demande == "email") {
                    let Operation::ValiderAssociation(input) = &task.operation else { unreachable!() };
                    if session.tokens.user.protected() {
                        return Err(Error::InsufficientAssurance);
                    }
                    mfa::check_code(&input.code)?;
                    session.account_request(client, "verify", &input.code)?;
                    session.email_verified = true;
                    task.operation = Operation::Connecter;
                }
                if let Operation::ValiderAssociation(input) = task.operation {
                    let approval = self.authorize_pairing(client, task.lock, input)?;
                    task.operation =
                        Operation::Association(devices::desktop::Step::Autoriser(approval));
                }
                let session = self
                    .session
                    .as_ref()
                    .filter(|s| !s.pending)
                    .ok_or(Error::Revoked)?;
                if matches!(task.operation, Operation::Administrer(..) | Operation::Sauvegardes | Operation::RestaurerPoint(_))
                    && !session.is_aal2()
                {
                    return Err(Error::InsufficientAssurance);
                }
                let sid = session
                    .verified_session()
                    .ok_or(Error::InsufficientAssurance)?;
                let mut report = devices::desktop::execute(
                    task,
                    &session.tokens,
                    &sid,
                    client,
                    &mut self.approval,
                    &mut self.pairing,
                );
                if !session.is_aal2() {
                    report.validation_requise = true;
                    if report.etat == "autorise" && !report.ordinateurs.is_empty() {
                        report.etat = "validation_requise";
                        for pc in &mut report.ordinateurs {
                            pc.cible = None;
                        }
                    }
                }
                return Ok(Status::Coffre(report));
            }
            Action::Security(action) => return self.security(client, action),
            _ if self.session.is_some() => return Ok(self.status()),
            _ if self.flow.is_some() => return Err(Error::StepExpired),
            Action::SignUp(email, password) | Action::SignIn(email, password) => {
                let email = address(&email)?;
                validate_cloud_password(&password, signup)?;
                let response = if signup {
                    let data = client.registration(email)?;
                    post(
                        client,
                        Endpoint::SignUp,
                        Body::Signup {
                            email,
                            password: &password,
                            data,
                        },
                    )
                } else {
                    post(
                        client,
                        Endpoint::SignIn,
                        Body::Credentials {
                            email,
                            password: &password,
                        },
                    )
                };
                if signup {
                    let bytes = response?;
                    // Avec confirmation obligatoire, GoTrue renvoie un utilisateur seul.
                    // Refuser une session automatique en cas de configuration différente.
                    #[derive(Deserialize)]
                    struct Registration {
                        id: String,
                    }
                    if serde_json::from_slice::<Registration>(&bytes)
                        .is_ok_and(|r| !r.id.is_empty())
                    {
                        return Ok(Status::Confirmation);
                    }
                    if let Ok(unexpected) = Session::parse(&bytes) {
                        let _ = unexpected.logout(client);
                    }
                    return Err(Error::Configuration);
                }
                response
            }
            Action::Verify(email, code) => {
                // L'OTP d'inscription reste une chaîne, y compris les zéros initiaux.
                mfa::check_code(&code)?;
                post(
                    client,
                    Endpoint::Verify,
                    Body::Verify {
                        email: address(&email)?,
                        token: code.as_str(),
                        r#type: "signup",
                    },
                )
            }
            Action::Resend(email) => {
                post(
                    client,
                    Endpoint::Resend,
                    Body::Resend {
                        email: address(&email)?,
                        r#type: "signup",
                    },
                )?;
                return Ok(Status::Confirmation);
            }
        };
        match result {
            Err(Error::NotConfirmed) => Ok(Status::Confirmation),
            bytes => {
                let session = Session::with_factors(client, &bytes?)?;
                self.expired = false;
                if session.tokens.user.protected() {
                    return self.begin_login(client, session);
                }
                Ok(self.complete_login(session))
            }
        }
    }

    fn defer_refresh(&mut self) {
        let delay = Duration::from_secs(60);
        if let Some((_, next)) = &mut self.restoring {
            *next = Instant::now() + delay;
        }
        if let Some(current) = &mut self.session {
            current.pending = true;
            current.next = Instant::now() + delay;
            current.wall = SystemTime::now() + delay;
        }
    }

    fn refresh_if_due(&mut self, client: &mut impl Transport) {
        self.expire_flow(client);
        if self.persistence == Persistence::Cleanup {
            return;
        }
        // Aucune session connectée n’est fabriquée à partir du trousseau.
        let (user, token) = match (&self.restoring, &self.session) {
            (Some((record, next)), _) if Instant::now() >= *next => (&record.user, &record.refresh),
            (_, Some(s)) if s.refresh_due() => (&s.tokens.user.id, &s.tokens.refresh_token),
            _ => return,
        };
        // Si la réponse se perd, Supabase accepte le parent direct du jeton actif.
        // Garder le marqueur de reprise pendant le réseau, même si Clave s’arrête.
        let result = match self.pending_profile.take_if(|s| !s.refresh_due()) {
            Some(next) => Ok(next),
            None => {
                let token = self
                    .pending_profile
                    .as_ref()
                    .map_or(token, |s| &s.tokens.refresh_token);
                post(
                    client,
                    Endpoint::Refresh,
                    Body::Refresh {
                        refresh_token: token,
                    },
                )
                .and_then(|bytes| Session::parse(&bytes))
            }
        };
        let mut next = match result {
            Ok(next) if &next.tokens.user.id == user => next,
            Err(Error::Unavailable | Error::Limited) => return self.defer_refresh(),
            _ => {
                self.expire();
                self.cancel_flow(client);
                return;
            }
        };
        self.pending_profile = None;
        if next.tokens.user.factors.is_none() {
            match next.user(client) {
                Ok(user) => next.tokens.user = user,
                Err(Error::Unavailable | Error::Limited) => {
                    // Retenter uniquement GET /user tant que le nouveau jeton est valable.
                    self.pending_profile = Some(next);
                    return self.defer_refresh();
                }
                Err(_) => {
                    self.expire();
                    self.cancel_flow(client);
                    let _ = next.logout(client);
                    return;
                }
            }
        }
        // Ne jamais réinstaller ni sauvegarder une session rétrogradée.
        if next.tokens.user.protected() && !next.is_aal2() {
            self.expire();
            self.cancel_flow(client);
            let _ = next.logout(client);
            return;
        }
        let saved = self.persistence == Persistence::Saved;
        if saved && self.storage.as_ref().is_none_or(|s| s.suspend().is_err()) {
            self.expire();
            self.cancel_flow(client);
            return;
        }
        if !next.tokens.user.protected() {
            if let Some(sid) = next.sync_session(true) {
                next.email_verified = self.session.as_ref().and_then(Session::verified_session)
                    == Some(sid)
                    || (self.restoring.is_some()
                        && next.account_request(client, "status", "").is_ok());
            }
        }
        self.restoring = None;
        self.session = Some(next);
        if saved {
            self.remember();
        }
    }
}

#[cfg(test)]
mod tests;
