//! Portail dans le navigateur système. L’API ne connaît que les actions du compte.
//! Le ticket d’ouverture est remplacé au premier échange, sans cookie ni jeton Auth.
use super::{sync_enabled, Action, Cloud, Operation, Proof, Security, Status, Task};
use data_encoding::HEXLOWER;
use rand::{rngs::OsRng, RngCore};
use serde::Deserialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime};
use subtle::ConstantTimeEq;
use tauri::{async_runtime, AppHandle, Manager};
use tiny_http::{Header, Method, Request, Response, Server};
use zeroize::Zeroizing;

const PUBLIC: &str = "https://portail.clave.fr";
const FAILED: &str = "Impossible d’ouvrir le portail Clave dans le navigateur.";
const TIMEOUT: Duration = Duration::from_secs(15 * 60);

mod access;
pub(super) mod turnstile;
#[cfg(test)]
mod tests;

#[derive(Default)]
pub(crate) struct Portal {
    main: AtomicU64,
    preview: AtomicU64,
}

impl Portal {
    fn counter(&self, preview: bool) -> &AtomicU64 {
        if preview {
            &self.preview
        } else {
            &self.main
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "command",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Command {
    StatutCloud {
        synchronisation: Option<bool>,
    },
    ProfilCloud {},
    ConnecterCloud {
        email: String,
        mot_de_passe_cloud: String,
    },
    CreerCompteCloud {
        email: String,
        mot_de_passe_cloud: String,
        #[serde(default)]
        enregistrer: bool,
    },
    ConfirmerEmailCloud {
        email: String,
        code: String,
    },
    RenvoyerCodeCloud {
        email: String,
    },
    DemanderRecuperationCloud {
        email: String,
    },
    VerifierRecuperationCloud {
        code: String,
    },
    VerifierTotpCloud {
        facteur: String,
        code: String,
    },
    ReinitialiserMotDePasseCloud {
        mot_de_passe_cloud: String,
    },
    ListerAppareilsCloud {},
    ModifierAdresseCloud {
        email: String,
    },
    ConfirmerAdresseCloud {
        code: String,
    },
    ModifierMotDePasseCloud {
        mot_de_passe_cloud: String,
        nouveau_mot_de_passe: String,
        facteur: Option<String>,
        code: Option<String>,
    },
    DesactiverValidationCloud {
        mot_de_passe_cloud: String,
        facteur: String,
        code: String,
    },
    ListerOrdinateursCloud {},
    ModifierOrdinateurCloud {
        cible: String,
        decision: super::devices::desktop::Decision,
    },
    AssocierAppareilCloud {
        mot_de_passe_cloud: String,
    },
    AfficherUriCloud {},
    ActiverAppareilCloud {
        code: String,
    },
    RetirerAppareilCloud {
        appareil: String,
        mot_de_passe_cloud: String,
        facteur: Option<String>,
        code: Option<String>,
    },
    AnnulerVerificationCloud {},
    SupprimerCompteCloud { mot_de_passe_cloud: String, email: String },
    DeconnecterCloud {},
}

/// Aucune commande générique du coffre. Seul le compte Cloud vérifié peut
/// donner lieu à un enregistrement, sans transmettre de fiche au navigateur.
pub(super) enum Demand {
    Account(Action),
    Register(String, Zeroizing<String>),
    Computers(Option<(String, super::devices::desktop::Decision)>),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Protected {
    captcha_token: String,
    requete: Command,
}

fn parse_request(body: &[u8], enabled: bool) -> Option<(Demand, Option<Zeroizing<String>>)> {
    let (command, captcha) = match serde_json::from_slice::<Protected>(body) {
        Ok(protected) => {
            let token = Zeroizing::new(protected.captcha_token);
            if !turnstile::valid(&token) {
                return None;
            }
            (protected.requete, Some(token))
        }
        Err(_) => (serde_json::from_slice::<Command>(body).ok()?, None),
    };
    let required = enabled && matches!(command,
        Command::ConnecterCloud { .. } | Command::CreerCompteCloud { .. }
        | Command::DemanderRecuperationCloud { .. } | Command::RenvoyerCodeCloud { .. }
        | Command::ModifierMotDePasseCloud { .. } | Command::DesactiverValidationCloud { .. }
        | Command::AssocierAppareilCloud { .. } | Command::RetirerAppareilCloud { .. }
        | Command::SupprimerCompteCloud { .. });
    (required == captcha.is_some()).then(|| (command.demand(), captcha))
}

impl Command {
    fn demand(self) -> Demand {
        match self {
            Self::ListerOrdinateursCloud {} => Demand::Computers(None),
            Self::ModifierOrdinateurCloud { cible, decision } => Demand::Computers(Some((cible, decision))),
            Self::CreerCompteCloud {
                email,
                mot_de_passe_cloud,
                enregistrer: true,
            } => Demand::Register(email, mot_de_passe_cloud.into()),
            other => Demand::Account(other.action()),
        }
    }

    fn action(self) -> Action {
        use Command::*;
        let proof = |password: String, factor, code: Option<String>| Proof {
            password: password.into(),
            factor,
            code: code.map(Into::into),
        };
        let security = match self {
            StatutCloud {
                synchronisation: Some(true),
            } => return Action::SyncStatus,
            StatutCloud { .. } => return Action::Status,
            ProfilCloud {} => return Action::Profile,
            ConnecterCloud {
                email,
                mot_de_passe_cloud,
            } => return Action::SignIn(email, mot_de_passe_cloud.into()),
            CreerCompteCloud {
                email,
                mot_de_passe_cloud,
                ..
            } => return Action::SignUp(email, mot_de_passe_cloud.into()),
            ConfirmerEmailCloud { email, code } => return Action::Verify(email, code.into()),
            RenvoyerCodeCloud { email } => return Action::Resend(email),
            DemanderRecuperationCloud { email } => Security::Recover(email),
            VerifierRecuperationCloud { code } => Security::Email(code.into()),
            VerifierTotpCloud { facteur, code } => Security::Totp(facteur, code.into()),
            ReinitialiserMotDePasseCloud { mot_de_passe_cloud } => {
                Security::Password(mot_de_passe_cloud.into())
            }
            ListerAppareilsCloud {} => Security::List,
            ModifierAdresseCloud { email } => Security::ChangeAddress(email),
            ConfirmerAdresseCloud { code } => Security::ConfirmAddress(code.into()),
            ModifierMotDePasseCloud {
                mot_de_passe_cloud,
                nouveau_mot_de_passe,
                facteur,
                code,
            } => Security::ChangePassword {
                proof: proof(mot_de_passe_cloud, facteur, code),
                next: nouveau_mot_de_passe.into(),
            },
            DesactiverValidationCloud {
                mot_de_passe_cloud,
                facteur,
                code,
            } => Security::Disable(proof(mot_de_passe_cloud, Some(facteur), Some(code))),
            ListerOrdinateursCloud {} | ModifierOrdinateurCloud { .. } => unreachable!("traité par demand"),
            AssocierAppareilCloud { mot_de_passe_cloud } => Security::Enroll {
                name: "Application d’authentification".into(),
                proof: proof(mot_de_passe_cloud, None, None),
            },
            AfficherUriCloud {} => Security::Uri,
            ActiverAppareilCloud { code } => Security::Activate(code.into()),
            RetirerAppareilCloud {
                appareil,
                mot_de_passe_cloud,
                facteur,
                code,
            } => Security::Remove {
                id: appareil,
                proof: proof(mot_de_passe_cloud, facteur, code),
            },
            AnnulerVerificationCloud {} => Security::Cancel,
            SupprimerCompteCloud { mot_de_passe_cloud, email } => return Action::Delete(email, mot_de_passe_cloud.into()),
            DeconnecterCloud {} => return Action::SignOut,
        };
        Action::Security(security)
    }
}

fn secret() -> Zeroizing<String> {
    let mut bytes = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(bytes.as_mut());
    Zeroizing::new(HEXLOWER.encode(bytes.as_ref()))
}

fn asset(path: &str) -> Option<(&'static str, &'static [u8])> {
    match path {
        "/clave.svg" => Some((
            "image/svg+xml",
            include_bytes!("../../../src/public/clave.svg"),
        )),
        #[cfg(portail_embarque)]
        "/" => Some((
            "text/html; charset=utf-8",
            include_bytes!("../../../dist/portail/index.html"),
        )),
        #[cfg(portail_embarque)]
        "/portail.js" => Some((
            "text/javascript; charset=utf-8",
            include_bytes!("../../../dist/portail/portail.js"),
        )),
        #[cfg(portail_embarque)]
        "/portail.css" => Some((
            "text/css; charset=utf-8",
            include_bytes!("../../../dist/portail/portail.css"),
        )),
        _ => None,
    }
}

pub(super) struct Connection {
    host: String,
    origin: String,
    pub(super) key: Zeroizing<String>,
    entered: bool,
    start: Instant,
    wall: SystemTime,
}

impl Connection {
    fn launch(public: bool, parameters: &str) -> Result<(Server, Self), String> {
        if !public && asset("/").is_none() {
            return Err(
                "Le portail manque à cette installation. Relancez la compilation de Clave.".into(),
            );
        }
        let server = Server::http(("127.0.0.1", 0)).map_err(|_| FAILED)?;
        let port = server.server_addr().to_ip().ok_or(FAILED)?.port();
        let connection = Self::new(port, public);
        let url = Zeroizing::new(format!(
            "{}/#port={port}&{parameters}&ticket={}",
            connection.origin,
            connection.key.as_str()
        ));
        tauri_plugin_opener::open_url(url.as_str(), None::<&str>).map_err(|_| FAILED)?;
        Ok((server, connection))
    }

    pub(super) fn new(port: u16, public: bool) -> Self {
        let host = format!("127.0.0.1:{port}");
        let origin = if public {
            PUBLIC.into()
        } else {
            format!("http://{host}")
        };
        Self {
            host,
            origin,
            key: secret(),
            entered: false,
            start: Instant::now(),
            wall: SystemTime::now(),
        }
    }

    fn expired(&self) -> bool {
        let ttl = if self.entered {
            TIMEOUT
        } else {
            Duration::from_secs(60)
        };
        self.start.elapsed() >= ttl || self.wall.elapsed().map_or(true, |elapsed| elapsed >= ttl)
    }

    fn send(&self, req: Request, status: u16, mime: &str, data: Vec<u8>) {
        let mut response = Response::from_data(data).with_status_code(status);
        for (name, value) in [
            ("Content-Type", mime),
            ("Cache-Control", "no-store"),
            ("Referrer-Policy", "no-referrer"),
            ("X-Content-Type-Options", "nosniff"),
            ("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src data:; connect-src 'self'; frame-src http://localhost:*; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"),
            ("Access-Control-Allow-Origin", self.origin.as_str()),
            ("Access-Control-Allow-Methods", "POST"),
            ("Access-Control-Allow-Headers", "Content-Type, X-Clave-Portail"),
        ] {
            response.add_header(Header::from_bytes(name, value).expect("en-tête fixe"));
        }
        let _ = req.respond(response);
    }

    pub(super) fn handle(
        &mut self,
        mut req: Request,
        run: impl FnOnce(Demand, Option<Zeroizing<String>>) -> super::Reply,
    ) -> bool {
        let deny = |req: Request| {
            // Le portail public doit distinguer un refus explicite d’une
            // liaison bloquée par le navigateur lors de l’ouverture.
            if header(&req, "Host") == Some(self.host.as_str())
                && header(&req, "Origin") == Some(self.origin.as_str())
            {
                self.send(req, 403, "text/plain", vec![]);
            } else {
                let _ = req.respond(Response::empty(403));
            }
            false
        };
        if self.expired() {
            return deny(req);
        }
        // localhost et 127.0.0.1 sont des origines distinctes. Seuls les deux
        // fichiers du widget sont servis sur localhost, jamais l’API du portail.
        if self.entered && turnstile::enabled() && req.method() == &Method::Get
            && header(&req, "Host") == Some(self.host.replace("127.0.0.1", "localhost").as_str())
        {
            turnstile::serve(req, Some(&self.origin));
            return false;
        }
        if header(&req, "Host") != Some(self.host.as_str()) {
            return deny(req);
        }
        if req.method() == &Method::Get && self.origin != PUBLIC {
            if let Some((mime, data)) = asset(req.url()) {
                self.send(req, 200, mime, data.to_vec());
                return false;
            }
        }
        if header(&req, "Origin") != Some(self.origin.as_str())
            || !matches!(req.url(), "/api/ouvrir" | "/api/compte" | "/api/retour")
        {
            return deny(req);
        }
        if req.method() == &Method::Options {
            self.send(req, 204, "text/plain", vec![]);
            return false;
        }
        let opening = req.url() == "/api/ouvrir";
        if req.method() != &Method::Post
            || self.entered == opening
            || header(&req, "Content-Type") != Some("application/json")
            || !header(&req, "X-Clave-Portail")
                .is_some_and(|s| bool::from(self.key.as_bytes().ct_eq(s.as_bytes())))
            || !matches!(req.body_length(), Some(1..=16384))
        {
            return deny(req);
        }
        let mut body = Zeroizing::new(vec![0u8; req.body_length().unwrap()]);
        if req.as_reader().read_exact(&mut body).is_err() || self.expired() {
            return deny(req);
        }
        let returning = req.url() == "/api/retour";
        let (action, captcha) = if opening || returning {
            // Abandonner l’éventuel défi de la page précédente, jamais la session.
            (Demand::Account(Action::Security(Security::Cancel)), None)
        } else {
            let Some(request) = parse_request(&body, turnstile::enabled()) else {
                return deny(req);
            };
            request
        };
        drop(body);
        let reply = run(action, captcha);
        let data = match reply {
            Ok(_) if opening => {
                self.entered = true;
                self.key = secret();
                self.start = Instant::now();
                self.wall = SystemTime::now();
                if turnstile::enabled() {
                    serde_json::to_vec(&serde_json::json!({ "ticket": &*self.key, "turnstile": true }))
                } else {
                    serde_json::to_vec(&*self.key)
                }
            }
            Ok(value) => serde_json::to_vec(&value),
            Err(error) => serde_json::to_vec(&serde_json::json!({ "error": error })),
        };
        self.send(req, 200, "application/json", data.unwrap_or_default());
        returning
    }
}

fn header<'a>(req: &'a Request, name: &'static str) -> Option<&'a str> {
    let mut values = req.headers().iter().filter(|h| h.field.equiv(name));
    let first = values.next()?;
    values.next().is_none().then(|| first.value.as_str())
}

fn use_public_portal(status: Status, locked: bool, public_enabled: bool) -> Result<bool, String> {
    // Pour se connecter ou créer un compte, le formulaire et l’API du coffre
    // doivent partager la même origine, même si le navigateur refuse l’accès
    // au réseau local depuis le site public.
    if matches!(
        status,
        Status::Deconnecte
            | Status::DeconnecteLocalement
            | Status::Expire
            | Status::DeconnecteNettoyageEnAttente
            | Status::NonConfigure
    ) {
        return Ok(false);
    }
    if locked {
        return Err("Déverrouillez le coffre pour gérer votre compte.".into());
    }
    Ok(public_enabled)
}

fn computers(app: &AppHandle, lock: u64, change: Option<(String, super::devices::desktop::Decision)>) -> super::Reply {
    if !sync_enabled() {
        return Ok(Status::Ordinateurs {
            etat: "indisponible",
            liste: vec![],
        });
    }
    if app.state::<crate::AppState>().active_session(lock).is_err() {
        return Ok(Status::Ordinateurs {
            etat: "verrouille",
            liste: vec![],
        });
    }
    let task = Task {
        app: app.clone(),
        lock,
        operation: match change {
            Some((target, decision)) => Operation::Administrer(target, decision),
            None => Operation::Recenser,
        },
    };
    let reply = async_runtime::block_on(app.state::<Cloud>().submit(Action::Vault(task)))?;
    Ok(only_computers(reply))
}

// Le rapport complet du coffre reste dans l’application.
fn only_computers(reply: Status) -> Status {
    match reply {
        Status::Coffre(report) => Status::Ordinateurs {
            etat: report.etat,
            liste: report.ordinateurs,
        },
        other => other,
    }
}

pub(crate) fn open(app: AppHandle, dark: bool, signup: bool) -> Result<(), String> {
    // L’essai utilise le coffre de cette instance mais jamais sa session Cloud.
    // Aucun jeton de l’essai n’est enregistré dans le trousseau.
    let preview = if cfg!(debug_assertions) && signup {
        let dir = app.path().app_local_data_dir().map_err(|_| FAILED)?;
        let client = Cloud::client(Some(dir)).ok_or("Clave Cloud n’est pas configuré.")?;
        Some(Cloud::worker(client, None, None, |_| {}))
    } else {
        None
    };
    let public_enabled = option_env!("CLAVE_PORTAIL_PUBLIC") == Some("1");
    let epoch = app.state::<crate::AppState>().epoch()?;
    // Un appel direct de la fenêtre principale doit respecter la même limite
    // que l’écran de verrouillage. Aucun verrou du coffre pendant l’attente.
    let locked = app
        .state::<crate::AppState>()
        .active_session(epoch)
        .is_err();
    let public = if preview.is_none() && (locked || public_enabled) {
        let status = async_runtime::block_on(app.state::<Cloud>().submit(Action::Status))?;
        use_public_portal(status, locked, public_enabled)?
    } else {
        false
    };
    let theme = if dark { "dark" } else { "light" };
    let mode = if preview.is_some() {
        "&inscription=1"
    } else {
        ""
    };
    let (server, mut connection) = Connection::launch(public, &format!("theme={theme}{mode}"))?;
    let id = app
        .state::<Portal>()
        .counter(preview.is_some())
        .fetch_add(1, Ordering::SeqCst)
        + 1;
    std::thread::Builder::new()
        .name("portail-clave".into())
        .spawn(move || {
            let local = access::Local {
                captcha: None,
                app: &app,
                preview: preview.as_ref(),
                epoch,
                id,
            };
            let mut transfer = access::Transfer::default();
            let current = || local.current() && app.state::<crate::AppState>().epoch() == Ok(epoch);
            while !connection.expired() && current() {
                transfer.waiting(&local);
                let Ok(request) = server.recv_timeout(Duration::from_secs(1)) else {
                    break;
                };
                let Some(request) = request else { continue };
                let returned = connection.handle(request, |demand, captcha| {
                    if !current() {
                        return Err("Lien expiré. Rouvrez le portail depuis Clave.".into());
                    }
                    let request = access::Local { captcha: captcha.as_ref().map(|t| t.as_str()), ..local };
                    let reply = transfer.run(&request, demand);
                    if !current() {
                        return Err("Lien expiré. Rouvrez le portail depuis Clave.".into());
                    }
                    reply
                });
                if returned {
                    crate::show_main_window(&app);
                    break;
                }
            }
            // Après « Revenir à Clave », fermer le serveur avant d’attendre
            // l’ouverture du coffre en cas d’inscription ou de récupération.
            drop(server);
            drop(connection);
            if let Some(cloud) = &preview {
                let _ = async_runtime::block_on(cloud.submit(Action::SignOut));
            }
            while current() && transfer.waiting(&local) {
                std::thread::sleep(Duration::from_secs(1));
            }
        })
        .map_err(|_| FAILED)?;
    Ok(())
}
